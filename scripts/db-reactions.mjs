import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const envPath = resolve(".env.local");

if (existsSync(envPath)) {
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator);
    const value = trimmed.slice(separator + 1);
    if (!process.env[key]) process.env[key] = value;
  }
}

const databaseUrl = `postgresql://${encodeURIComponent(process.env.SUPABASE_DB_USER ?? "")}:${encodeURIComponent(
  process.env.SUPABASE_DB_PASSWORD ?? ""
)}@${process.env.SUPABASE_DB_HOST}:${process.env.SUPABASE_DB_PORT}/${process.env.SUPABASE_DB_NAME}`;

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || databaseUrl,
  ssl: { rejectUnauthorized: false }
});

try {
  await client.connect();
  const reactions = await client.query(`
    select title, company, last_reaction, last_reaction_comment, last_reacted_at
    from opportunities
    where last_reaction is not null
    order by last_reacted_at desc
    limit 10
  `);
  const events = await client.query(`
    select event_type, value, metadata, created_at
    from opportunity_events
    order by created_at desc
    limit 10
  `);

  console.log(JSON.stringify({ reactions: reactions.rows, events: events.rows }, null, 2));
} finally {
  await client.end();
}
