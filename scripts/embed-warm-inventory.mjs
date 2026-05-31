import { createEmbedding, embeddingModel } from "../src/lib/embeddings.ts";
import {
  argValue,
  clean,
  estimateEmbeddingCost,
  finishRun,
  hasArg,
  hash,
  makeClient,
  startRun,
  vectorLiteral
} from "./inventory-common.mjs";

const args = process.argv.slice(2);
const dryRun = hasArg(args, "--dry-run");
const limit = Number(argValue(args, "--limit", "500"));
const feedOnly = hasArg(args, "--feed-candidates") || hasArg(args, "--feed-only");
const hydratedOnly = hasArg(args, "--hydrated-only");
const maxCost = Number(argValue(args, "--max-cost", "1"));

function embeddingText(row) {
  return [
    `Title: ${row.title ?? ""}`,
    `Company: ${row.company_name ?? ""}`,
    `Location: ${row.location ?? ""}`,
    `Compensation: ${row.salary_text ?? ""}`,
    `Work arrangement: ${row.work_arrangement ?? ""}`,
    `Role family: ${row.role_family ?? ""}`,
    `Seniority: ${row.parsed_seniority ?? ""}`,
    `Description: ${row.plain_text_description ?? ""}`
  ].join("\n");
}

const client = makeClient();
await client.connect();
const runId = await startRun(client, "embed", "warm_inventory", { dryRun, limit, model: embeddingModel });
let embedded = 0;
let cacheHits = 0;
let errors = 0;
try {
  const where = [
    "j.active = true",
    "j.cheap_filter_status = 'passed'",
    "length(coalesce(j.plain_text_description, '')) > 300"
  ];
  if (feedOnly) where.push("j.feed_candidate_score >= 45");
  if (hydratedOnly) where.push("j.hydration_status = 'hydrated'");
  const { rows } = await client.query(
    `
      select j.*
      from jobs j
      where ${where.join(" and ")}
      order by j.cheap_filter_score desc nulls last, j.feed_candidate_score desc nulls last
      limit $1
    `,
    [limit]
  );
  const candidates = [];
  for (const row of rows) {
    const content = embeddingText(row);
    const contentHash = row.cleaned_content_hash || hash(clean(content));
    const existing = await client.query(
      "select id from job_embeddings where job_id = $1 and content_hash = $2 and model = $3 limit 1",
      [row.id, contentHash, embeddingModel]
    );
    if (existing.rowCount) {
      cacheHits += 1;
      continue;
    }
    candidates.push({ row, content, contentHash });
  }
  const estimate = estimateEmbeddingCost(candidates.length);
  if (dryRun) {
    const metrics = { dryRun, scanned: rows.length, candidates: candidates.length, cacheHits, model: embeddingModel, ...estimate };
    await finishRun(client, runId, "dry_run", metrics);
    console.log(JSON.stringify(metrics));
    process.exit(0);
  }
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is missing. Use --dry-run or set the key explicitly.");
  if (estimate.estimatedCostUsd > maxCost) throw new Error(`Estimated embedding cost $${estimate.estimatedCostUsd} exceeds --max-cost=${maxCost}.`);

  for (const item of candidates) {
    try {
      const run = await client.query(
        `
          insert into paid_compute_runs (job_id, content_hash, compute_type, model, prompt_version, input_token_estimate, estimated_cost_usd, status)
          values ($1, $2, 'embedding', $3, 'embedding_v1', $4, $5, 'planned')
          on conflict (job_id, content_hash, compute_type, model, prompt_version, status) do nothing
          returning id
        `,
        [item.row.id, item.contentHash, embeddingModel, 900, estimateEmbeddingCost(1).estimatedCostUsd]
      );
      const embedding = await createEmbedding(item.content);
      const inserted = await client.query(
        `
          insert into job_embeddings (job_id, content_hash, model, embedding_vector, embedding_dimensions)
          values ($1, $2, $3, $4::vector, $5)
          on conflict (job_id, content_hash, model) do update set
            embedding_vector = excluded.embedding_vector,
            embedding_dimensions = excluded.embedding_dimensions,
            created_at = now()
          returning id
        `,
        [item.row.id, item.contentHash, embeddingModel, vectorLiteral(embedding), embedding.length]
      );
      await client.query("update jobs set embedded_at = now() where id = $1", [item.row.id]);
      await client.query(
        `
          insert into paid_compute_runs (job_id, content_hash, compute_type, model, prompt_version, input_token_estimate, estimated_cost_usd, status, result_table, result_id)
          values ($1, $2, 'embedding', $3, 'embedding_v1', $4, $5, 'success', 'job_embeddings', $6)
        `,
        [item.row.id, item.contentHash, embeddingModel, 900, estimateEmbeddingCost(1).estimatedCostUsd, inserted.rows[0].id]
      );
      if (run.rowCount) {
        await client.query("delete from paid_compute_runs where id = $1", [run.rows[0].id]);
      }
      embedded += 1;
    } catch (error) {
      errors += 1;
      await client.query(
        `
          insert into paid_compute_runs (job_id, content_hash, compute_type, model, prompt_version, input_token_estimate, estimated_cost_usd, status, error_message)
          values ($1, $2, 'embedding', $3, 'embedding_v1', $4, $5, 'error', $6)
        `,
        [item.row.id, item.contentHash, embeddingModel, 900, estimateEmbeddingCost(1).estimatedCostUsd, error instanceof Error ? error.message : String(error)]
      );
    }
  }
  const metrics = { scanned: rows.length, candidates: candidates.length, embedded, cacheHits, errors, model: embeddingModel, ...estimate };
  await finishRun(client, runId, errors ? "completed_with_errors" : "success", metrics);
  console.log(JSON.stringify(metrics));
} catch (error) {
  await finishRun(client, runId, "error", { embedded, cacheHits, errors }, error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await client.end();
}
