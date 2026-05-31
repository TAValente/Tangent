import { argValue, finishRun, hasArg, makeClient, startRun } from "./inventory-common.mjs";

const args = process.argv.slice(2);
const dryRun = hasArg(args, "--dry-run");
const limit = Number(argValue(args, "--limit", "300"));

const client = makeClient();
await client.connect();
const runId = await startRun(client, "triage_after_embedding", "warm_inventory", { dryRun, limit });
try {
  const { rows } = await client.query(
    `
      select j.id,
             j.feed_candidate_score,
             j.cheap_filter_score,
             j.compensation_confidence,
             j.location_confidence,
             j.source_confidence,
             j.work_arrangement_confidence,
             j.role_family,
             j.seniority_score,
             e.id as embedding_id
      from jobs j
      left join job_embeddings e on e.job_id = j.id and e.content_hash = j.cleaned_content_hash
      where j.active = true
        and j.cheap_filter_status = 'passed'
      order by j.cheap_filter_score desc nulls last, j.feed_candidate_score desc nulls last
      limit $1
    `,
    [limit]
  );
  let candidates = 0;
  if (!dryRun) {
    for (const row of rows) {
      const score =
        Number(row.cheap_filter_score ?? row.feed_candidate_score ?? 0) +
        (row.embedding_id ? 8 : 0) +
        (row.compensation_confidence === "high" ? 6 : row.compensation_confidence === "medium" ? 3 : 0) +
        (row.location_confidence === "high" ? 6 : row.location_confidence === "medium" ? 3 : 0) +
        (row.source_confidence === "high" ? 4 : 0) +
        (row.work_arrangement_confidence === "high" ? 3 : 0);
      const candidate = score >= 58 && row.role_family && Number(row.seniority_score ?? 0) >= 10;
      if (candidate) candidates += 1;
      await client.query(
        `
          update jobs
          set enrichment_candidate_status = $2,
              enrichment_candidate_score = $3,
              enrichment_candidate_reason = $4
          where id = $1
        `,
        [
          row.id,
          candidate ? "candidate" : "not_candidate",
          Math.max(0, Math.min(100, score)),
          candidate
            ? "Post-embedding triage: strong cheap score with acceptable confidence and seniority."
            : "Post-embedding triage: below parse/enrichment priority threshold."
        ]
      );
    }
  } else {
    candidates = rows.filter((row) => Number(row.cheap_filter_score ?? row.feed_candidate_score ?? 0) >= 58).length;
  }
  const metrics = { dryRun, scanned: rows.length, enrichmentCandidates: candidates };
  await finishRun(client, runId, dryRun ? "dry_run" : "success", metrics);
  console.log(JSON.stringify(metrics));
} catch (error) {
  await finishRun(client, runId, "error", {}, error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await client.end();
}
