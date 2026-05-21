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

const databaseUrl = `postgresql://${encodeURIComponent(process.env.SUPABASE_DB_USER ?? "")}:${encodeURIComponent(
  process.env.SUPABASE_DB_PASSWORD ?? ""
)}@${process.env.SUPABASE_DB_HOST}:${process.env.SUPABASE_DB_PORT}/${process.env.SUPABASE_DB_NAME}`;

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || databaseUrl,
  ssl: { rejectUnauthorized: false }
});

await client.connect();

const events = await client.query(`
  select
    e.id as event_id,
    e.opportunity_id,
    e.value as reaction,
    e.metadata,
    o.title,
    o.company,
    o.raw_description
  from opportunity_events e
  join opportunities o on o.id = e.opportunity_id
  left join reaction_interpretations ri on ri.event_id = e.id
  where e.event_type = 'reaction'
    and ri.id is null
  order by e.created_at asc
`);

for (const event of events.rows) {
  const comment = event.metadata?.comment ?? null;
  const interpretation = await interpretReaction({
    reaction: event.reaction,
    comment,
    title: event.title,
    company: event.company,
    description: event.raw_description
  });

  await client.query(
    `
      insert into reaction_interpretations (
        opportunity_id,
        event_id,
        reaction,
        comment,
        positive_signals,
        negative_signals,
        open_questions,
        inferred_summary,
        confidence,
        provider
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `,
    [
      event.opportunity_id,
      event.event_id,
      event.reaction,
      comment,
      interpretation.positiveSignals,
      interpretation.negativeSignals,
      interpretation.openQuestions,
      interpretation.inferredSummary,
      interpretation.confidence,
      interpretation.provider
    ]
  );
}

console.log(`Backfilled ${events.rowCount} reaction interpretations.`);
await client.end();
