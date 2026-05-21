import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { interpretReaction } from "../src/lib/reaction-interpretation.ts";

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
  console.log("OPENAI_API_KEY is missing; skipping OpenAI interpretation refresh.");
  process.exit(0);
}

const databaseUrl = `postgresql://${encodeURIComponent(process.env.SUPABASE_DB_USER ?? "")}:${encodeURIComponent(
  process.env.SUPABASE_DB_PASSWORD ?? ""
)}@${process.env.SUPABASE_DB_HOST}:${process.env.SUPABASE_DB_PORT}/${process.env.SUPABASE_DB_NAME}`;

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || databaseUrl,
  ssl: { rejectUnauthorized: false }
});

await client.connect();

const rows = await client.query(`
  select
    ri.id as interpretation_id,
    ri.reaction,
    ri.comment,
    o.title,
    o.company,
    o.location,
    o.salary,
    o.category,
    o.job_type,
    o.raw_description
  from reaction_interpretations ri
  join opportunities o on o.id = ri.opportunity_id
  where ri.provider <> 'openai'
  order by ri.created_at asc
`);

let refreshed = 0;
let openaiCount = 0;
let heuristicCount = 0;
for (const row of rows.rows) {
  const interpretation = await interpretReaction({
    reaction: row.reaction,
    comment: row.comment,
    title: row.title,
    company: row.company,
    location: row.location,
    salary: row.salary,
    category: row.category,
    jobType: row.job_type,
    description: row.raw_description
  });

  await client.query(
    `
      update reaction_interpretations
      set positive_signals = $2,
          negative_signals = $3,
          open_questions = $4,
          inferred_summary = $5,
          confidence = $6,
          provider = $7
      where id = $1
    `,
    [
      row.interpretation_id,
      interpretation.positiveSignals,
      interpretation.negativeSignals,
      interpretation.openQuestions,
      interpretation.inferredSummary,
      interpretation.confidence,
      interpretation.provider
    ]
  );
  refreshed += 1;
  if (interpretation.provider === "openai") {
    openaiCount += 1;
  } else {
    heuristicCount += 1;
  }
}

console.log(`Refreshed ${refreshed} interpretations (${openaiCount} OpenAI, ${heuristicCount} heuristic).`);
await client.end();
