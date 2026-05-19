import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const envPath = resolve(".env.local");
const migrationsDir = resolve("supabase/migrations");

if (existsSync(envPath)) {
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator);
    const value = trimmed.slice(separator + 1);
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

const host = process.env.SUPABASE_DB_HOST;
const port = process.env.SUPABASE_DB_PORT || "6543";
const database = process.env.SUPABASE_DB_NAME || "postgres";
const user = process.env.SUPABASE_DB_USER;
const password = process.env.SUPABASE_DB_PASSWORD;

if (host && user && password) {
  process.env.DATABASE_URL = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
} else if (!process.env.DATABASE_URL) {
    console.error(
      "DATABASE_URL is missing. Fill either DATABASE_URL or SUPABASE_DB_HOST, SUPABASE_DB_USER, and SUPABASE_DB_PASSWORD in .env.local."
    );
    process.exit(1);
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

try {
  await client.connect();
  await client.query(`
    create table if not exists schema_migrations (
      version text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const migrations = readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  for (const migration of migrations) {
    const applied = await client.query("select 1 from schema_migrations where version = $1", [migration]);
    if (applied.rowCount) {
      console.log(`Already applied: ${migration}`);
      continue;
    }

    if (migration === "202605190001_initial_schema.sql") {
      const existing = await client.query(`
        select 1
        from information_schema.tables
        where table_schema = 'public'
          and table_name = 'opportunities'
      `);

      if (existing.rowCount) {
        await client.query("insert into schema_migrations(version) values ($1)", [migration]);
        console.log(`Recorded existing migration: ${migration}`);
        continue;
      }
    }

    const sql = readFileSync(resolve(migrationsDir, migration), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations(version) values ($1)", [migration]);
      await client.query("commit");
      console.log(`Applied migration: ${migration}`);
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
} finally {
  await client.end();
}
