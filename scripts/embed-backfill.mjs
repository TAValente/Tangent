import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import {
  createEmbedding,
  embeddingModel,
  hashContent,
  interpretationEmbeddingText,
  opportunityEmbeddingText
} from "../src/lib/embeddings.ts";

const envPath = resolve(".env.local");

if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator === -1) continue;
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (key && !process.env[key]) process.env[key] = value;
  }
}

if (!process.env.OPENAI_API_KEY) {
  console.log("OPENAI_API_KEY is missing; skipping embedding backfill.");
  process.exit(0);
}

const databaseUrl = `postgresql://${encodeURIComponent(process.env.SUPABASE_DB_USER ?? "")}:${encodeURIComponent(
  process.env.SUPABASE_DB_PASSWORD ?? ""
)}@${process.env.SUPABASE_DB_HOST}:${process.env.SUPABASE_DB_PORT}/${process.env.SUPABASE_DB_NAME}`;

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || databaseUrl,
  ssl: { rejectUnauthorized: false }
});

function vectorLiteral(values) {
  return `[${values.join(",")}]`;
}

await client.connect();

let embeddedOpportunities = 0;
const opportunities = await client.query(`
  select
    o.id,
    o.title,
    o.company,
    o.location,
    o.salary,
    o.category,
    o.job_type,
    o.raw_description,
    oe.content_hash as existing_hash,
    oe.model as existing_model
  from opportunities o
  left join opportunity_embeddings oe on oe.opportunity_id = o.id
  order by o.created_at desc
`);

for (const row of opportunities.rows) {
  const content = opportunityEmbeddingText({
    title: row.title,
    company: row.company,
    location: row.location,
    salary: row.salary,
    category: row.category,
    jobType: row.job_type,
    description: row.raw_description
  });
  const contentHash = hashContent(content);
  if (row.existing_hash === contentHash && row.existing_model === embeddingModel) continue;

  let embedding;
  try {
    embedding = await createEmbedding(content);
  } catch (error) {
    console.log(`Embedding stopped: ${error instanceof Error ? error.message : String(error)}`);
    await client.end();
    process.exit(0);
  }
  await client.query(
    `
      insert into opportunity_embeddings (opportunity_id, model, content_hash, embedding, updated_at)
      values ($1, $2, $3, $4::vector, now())
      on conflict (opportunity_id)
      do update set model = excluded.model,
                    content_hash = excluded.content_hash,
                    embedding = excluded.embedding,
                    updated_at = now()
    `,
    [row.id, embeddingModel, contentHash, vectorLiteral(embedding)]
  );
  embeddedOpportunities += 1;
}

let embeddedInterpretations = 0;
const interpretations = await client.query(`
  select
    ri.id,
    ri.reaction,
    ri.comment,
    ri.positive_signals,
    ri.negative_signals,
    ri.open_questions,
    ri.inferred_summary,
    rie.content_hash as existing_hash,
    rie.model as existing_model
  from reaction_interpretations ri
  left join reaction_interpretation_embeddings rie on rie.interpretation_id = ri.id
  order by ri.created_at desc
`);

for (const row of interpretations.rows) {
  const content = interpretationEmbeddingText({
    reaction: row.reaction,
    comment: row.comment,
    positiveSignals: row.positive_signals,
    negativeSignals: row.negative_signals,
    openQuestions: row.open_questions,
    inferredSummary: row.inferred_summary
  });
  const contentHash = hashContent(content);
  if (row.existing_hash === contentHash && row.existing_model === embeddingModel) continue;

  let embedding;
  try {
    embedding = await createEmbedding(content);
  } catch (error) {
    console.log(`Embedding stopped: ${error instanceof Error ? error.message : String(error)}`);
    await client.end();
    process.exit(0);
  }
  await client.query(
    `
      insert into reaction_interpretation_embeddings (interpretation_id, model, content_hash, embedding, updated_at)
      values ($1, $2, $3, $4::vector, now())
      on conflict (interpretation_id)
      do update set model = excluded.model,
                    content_hash = excluded.content_hash,
                    embedding = excluded.embedding,
                    updated_at = now()
    `,
    [row.id, embeddingModel, contentHash, vectorLiteral(embedding)]
  );
  embeddedInterpretations += 1;
}

await client.end();
console.log(
  `Embedded ${embeddedOpportunities} opportunities and ${embeddedInterpretations} reaction interpretations with ${embeddingModel}.`
);
