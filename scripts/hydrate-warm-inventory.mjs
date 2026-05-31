import {
  argValue,
  clean,
  detectAts,
  finishRun,
  hasArg,
  hash,
  makeClient,
  startRun
} from "./inventory-common.mjs";

const args = process.argv.slice(2);
const dryRun = hasArg(args, "--dry-run");
const limit = Number(argValue(args, "--limit", "500"));
const timeoutMs = Number(argValue(args, "--timeout-ms", "12000"));

function candidateUrl(row) {
  return row.canonical_url || row.apply_url;
}

function htmlTitle(html) {
  return clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
}

const client = makeClient();
await client.connect();
const runId = await startRun(client, "hydrate", "warm_inventory", { dryRun, limit });
let hydrated = 0;
let failed = 0;
let skipped = 0;
try {
  const { rows } = await client.query(
    `
      select id, title, company_name, apply_url, canonical_url, plain_text_description, source_ats, hydration_status
      from jobs
      where active = true
        and (hydration_status in ('pending', 'error') or hydration_status is null)
        and (canonical_url is not null or apply_url is not null)
      order by feed_candidate_score desc nulls last, hydrated_at desc nulls last
      limit $1
    `,
    [limit]
  );

  if (dryRun) {
    console.log(JSON.stringify({ dryRun, candidates: rows.length, sample: rows.slice(0, 5).map((row) => ({ id: row.id, url: candidateUrl(row) })) }));
    await finishRun(client, runId, "dry_run", { candidates: rows.length });
    process.exit(0);
  }

  for (const row of rows) {
    const url = candidateUrl(row);
    const ats = detectAts([url]);
    if (!url || ats === "workday") {
      skipped += 1;
      await client.query(
        "update jobs set hydration_status = $2, hydration_failure_reason = $3 where id = $1",
        [row.id, ats === "workday" ? "pending_workday" : "skipped", ats === "workday" ? "Workday hydration deferred" : "No canonical/apply URL"]
      );
      continue;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetch(url, { signal: controller.signal, headers: { "user-agent": "Tangent warm inventory hydrator/0.1" } });
      clearTimeout(timer);
      const html = await response.text();
      const cleaned = clean(html);
      if (!response.ok || cleaned.length < 200) throw new Error(`${response.status} ${response.statusText || "short response"}`);
      const rawHash = hash(html);
      const cleanedHash = hash(cleaned);
      await client.query(
        `
          update jobs
          set raw_html_description = coalesce(nullif($2, ''), raw_html_description),
              plain_text_description = case when length($3) > length(coalesce(plain_text_description, '')) then $3 else plain_text_description end,
              canonical_url = coalesce(canonical_url, $4),
              hydrated_source_url = $4,
              source_ats = case when source_ats = 'serpapi_google_jobs' and $5 <> 'serpapi_google_jobs' then $5 else source_ats end,
              hydration_status = 'hydrated',
              hydration_failure_reason = null,
              hydrated_at = now(),
              raw_content_hash = $6,
              cleaned_content_hash = $7
          where id = $1
        `,
        [row.id, html, cleaned, url, ats, rawHash, cleanedHash]
      );
      await client.query(
        `
          insert into job_content_snapshots (job_id, raw_content_hash, cleaned_content_hash, raw_text, cleaned_text, source_url, canonical_url)
          values ($1, $2, $3, $4, $5, $6, $6)
          on conflict (job_id, cleaned_content_hash) do nothing
        `,
        [row.id, rawHash, cleanedHash, html, cleaned, url]
      );
      hydrated += 1;
    } catch (error) {
      failed += 1;
      await client.query(
        "update jobs set hydration_status = 'error', hydration_failure_reason = $2 where id = $1",
        [row.id, error instanceof Error ? error.message : String(error)]
      );
    }
  }
  const metrics = { candidates: rows.length, hydrated, failed, skipped };
  await finishRun(client, runId, failed ? "completed_with_errors" : "success", metrics);
  console.log(JSON.stringify(metrics));
} catch (error) {
  await finishRun(client, runId, "error", { hydrated, failed, skipped }, error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await client.end();
}
