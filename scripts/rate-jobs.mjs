import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { rateJob } from "../src/lib/job-rating.ts";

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

const { rows: tasteMemory } = await client.query(`
  select signal, direction, confidence, evidence_count
  from taste_memory
  where status = 'active'
  order by confidence desc, evidence_count desc
  limit 20
`);

const jobs = await client.query(`
  select
    o.id,
    o.title,
    o.company,
    o.location,
    o.salary,
    o.category,
    o.job_type,
    o.raw_description,
    jr.updated_at as rated_at
  from opportunities o
  left join job_ratings jr on jr.opportunity_id = o.id
  where o.source_url is not null
  order by o.created_at desc
`);

let rated = 0;
for (const job of jobs.rows) {
  const rating = await rateJob({
    title: job.title,
    company: job.company,
    location: job.location,
    salary: job.salary,
    category: job.category,
    jobType: job.job_type,
    description: job.raw_description,
    tasteMemory
  });

  await client.query(
    `
      insert into job_ratings (
        opportunity_id,
        provider,
        suggested_action,
        confidence,
        reasoning,
        positive_signals,
        negative_signals,
        questions_to_check,
        updated_at
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, now())
      on conflict (opportunity_id)
      do update set provider = excluded.provider,
                    suggested_action = excluded.suggested_action,
                    confidence = excluded.confidence,
                    reasoning = excluded.reasoning,
                    positive_signals = excluded.positive_signals,
                    negative_signals = excluded.negative_signals,
                    questions_to_check = excluded.questions_to_check,
                    updated_at = now()
    `,
    [
      job.id,
      rating.provider,
      rating.suggestedAction,
      rating.confidence,
      rating.reasoning,
      rating.positiveSignals,
      rating.negativeSignals,
      rating.questionsToCheck
    ]
  );
  rated += 1;
}

await client.end();
console.log(`Rated ${rated} jobs.`);
