import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { memoryPatchesFromInterpretation } from "../src/lib/taste-memory.ts";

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

const databaseUrl = `postgresql://${encodeURIComponent(process.env.SUPABASE_DB_USER ?? "")}:${encodeURIComponent(
  process.env.SUPABASE_DB_PASSWORD ?? ""
)}@${process.env.SUPABASE_DB_HOST}:${process.env.SUPABASE_DB_PORT}/${process.env.SUPABASE_DB_NAME}`;

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || databaseUrl,
  ssl: { rejectUnauthorized: false }
});

await client.connect();
await client.query("truncate table taste_memory");

const interpretations = await client.query(`
  select reaction, comment, positive_signals, negative_signals, open_questions, inferred_summary
  from reaction_interpretations
  order by created_at asc
`);

let patchesApplied = 0;
for (const row of interpretations.rows) {
  const patches = memoryPatchesFromInterpretation({
    reaction: row.reaction,
    comment: row.comment,
    positiveSignals: row.positive_signals,
    negativeSignals: row.negative_signals,
    openQuestions: row.open_questions,
    inferredSummary: row.inferred_summary
  });

  for (const patch of patches) {
    await client.query("select upsert_taste_memory($1, $2, $3, $4)", [
      patch.signal,
      patch.direction,
      patch.confidenceDelta,
      patch.evidence
    ]);
    patchesApplied += 1;
  }
}

await client.end();
console.log(`Rebuilt taste memory from ${interpretations.rowCount} interpretations (${patchesApplied} patches).`);
