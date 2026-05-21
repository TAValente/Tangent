import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const envPath = resolve(".env.local");
const opportunityId = process.argv[2];

if (!opportunityId) {
  console.error("Usage: node scripts/inspect-source.mjs <opportunity-id>");
  process.exit(1);
}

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
const result = await client.query("select source_url from opportunities where id = $1", [opportunityId]);
await client.end();

const sourceUrl = result.rows[0]?.source_url;
console.log(sourceUrl);

if (!sourceUrl) process.exit(0);

const response = await fetch(sourceUrl, {
  redirect: "follow",
  headers: {
    "user-agent": "Mozilla/5.0 SignalPrototype/0.1",
    accept: "text/html,application/xhtml+xml"
  }
});

console.log(
  JSON.stringify({
    status: response.status,
    url: response.url,
    contentType: response.headers.get("content-type")
  })
);

const html = await response.text();
console.log(html.slice(0, 1200).replace(/\s+/g, " "));
