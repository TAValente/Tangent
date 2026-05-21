import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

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

const counts = {};
for (const table of [
  "opportunities",
  "opportunity_events",
  "reaction_interpretations",
  "interpretation_corrections",
  "opportunity_embeddings",
  "reaction_interpretation_embeddings",
  "job_ratings",
  "rating_calibrations",
  "taste_memory"
]) {
  const result = await client.query(`select count(*)::int as count from ${table}`);
  counts[table] = result.rows[0].count;
}

const ratings = await client.query(`
  select suggested_action, provider, count(*)::int as count
  from job_ratings
  group by suggested_action, provider
  order by count desc, suggested_action
`);

console.log(JSON.stringify({ counts, ratings: ratings.rows }, null, 2));
await client.end();
