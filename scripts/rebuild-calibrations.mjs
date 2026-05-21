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

const actionRank = {
  skip: 0,
  maybe: 1,
  cold_apply: 2,
  investigate: 3,
  network_in: 4,
  pursue_hard: 5
};

function calibrationFor(suggestedAction, actualReaction) {
  const suggested = actionRank[suggestedAction];
  const actual = actionRank[actualReaction];
  if (suggested === undefined || actual === undefined) return "different";
  if (suggested === actual) return "matched";
  return suggested > actual ? "overestimated" : "underestimated";
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || databaseUrl,
  ssl: { rejectUnauthorized: false }
});

await client.connect();

const jobs = await client.query(`
  select
    o.id,
    o.last_reaction,
    jr.suggested_action,
    jr.provider,
    jr.confidence
  from opportunities o
  join job_ratings jr on jr.opportunity_id = o.id
  where o.last_reaction is not null
`);

let calibrated = 0;
for (const job of jobs.rows) {
  await client.query(
    `
      insert into rating_calibrations (
        opportunity_id,
        suggested_action,
        actual_reaction,
        calibration,
        provider,
        rating_confidence,
        updated_at
      )
      values ($1, $2, $3, $4, $5, $6, now())
      on conflict (opportunity_id)
      do update set suggested_action = excluded.suggested_action,
                    actual_reaction = excluded.actual_reaction,
                    calibration = excluded.calibration,
                    provider = excluded.provider,
                    rating_confidence = excluded.rating_confidence,
                    updated_at = now()
    `,
    [
      job.id,
      job.suggested_action,
      job.last_reaction,
      calibrationFor(job.suggested_action, job.last_reaction),
      job.provider,
      job.confidence
    ]
  );
  calibrated += 1;
}

await client.end();
console.log(`Calibrated ${calibrated} reviewed jobs.`);
