# Tangent

Tangent is a one-user MVP job discovery and career taste calibration product. The core product state now lives in Supabase.

SQLite is deprecated. The old `vector_ingest` Python package still exists as a legacy scratchpad/migration aid, but it should not be used for the live app path or new ingestion work.

## Source Of Truth

Supabase is canonical for:

- jobs and raw job metadata
- ingestion/import runs
- hydration, parsing, enrichment, and embedding metadata
- feed-ready state
- target profiles from user input
- reactions and controlled reaction tags
- taste profile, session health, and recommendation events
- calibration and selected feed jobs

The app request path should not scrape, hydrate, parse, embed, or call expensive enrichment. It only reads already prepared Supabase jobs, writes recommendation events, and records reactions.

## Setup

```powershell
npm install
Copy-Item .env.example .env.local
npm run db:push
```

Fill Supabase connection values in `.env.local`:

```text
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_DB_HOST=
SUPABASE_DB_PORT=6543
SUPABASE_DB_NAME=postgres
SUPABASE_DB_USER=
SUPABASE_DB_PASSWORD=
DATABASE_URL=
SERPAPI_API_KEY=
SERPAPI_ENGINE=google_jobs
SERPAPI_LOCATION=New York, New York, United States
SERPAPI_HL=en
SERPAPI_GL=us
```

Do not hardcode target thresholds into code. User inputs create/update `user_target_profiles` in Supabase. Defaults may exist for local development, but the app should use the active profile.

## Supabase Inventory Flow

SerpApi Google Jobs is the preferred discovery source for now. Every fetched page counts as a SerpApi API call, so start small.

Preview broad discovery queries without API calls:

```powershell
npm.cmd run inventory:serpapi -- --dry-run --limit-queries 10 --pages-per-query 1
```

Run a small Supabase-native SerpApi ingestion:

```powershell
npm.cmd run inventory:serpapi -- --limit-queries 10 --max-api-calls 10 --pages-per-query 1
```

One-off warm inventory ingestion now uses broad discovery queries first, then local filtering/scoring. It does **not** multiply role x location x compensation by default.

Safe preview:

```powershell
npm.cmd run inventory:ingest-warm -- --dry-run
```

Safe first live run:

```powershell
npm.cmd run inventory:ingest-warm -- --target=200 --limit-queries 10 --max-api-calls 10
```

Custom broad queries, using `|` as the delimiter:

```powershell
npm.cmd run inventory:ingest-warm -- --queries "jobs in New York|remote jobs United States|hybrid jobs New York" --max-api-calls 5
```

Custom locations use simple broad templates, not a comp/seniority cross-product:

```powershell
npm.cmd run inventory:ingest-warm -- --locations "New York, NY|Remote US|Hybrid New York" --limit-queries 15 --max-api-calls 15
```

Only include compensation in search queries when explicitly requested:

```powershell
npm.cmd run inventory:ingest-warm -- --locations "New York, NY" --comp-floors=100000,150000,200000 --include-comp-in-query --dry-run
```

Cheap-parse and mark warm inventory as feed-ready:

```powershell
npm run inventory:prepare -- --limit=500
```

Hydrate easy canonical job pages:

```powershell
npm run inventory:hydrate -- --limit=500
```

Embed only selected hydrated/cheap-filtered jobs. Always dry-run first:

```powershell
npm run inventory:embed -- --limit=500 --dry-run
npm run inventory:embed -- --limit=500 --max-cost=1
```

Run post-embedding triage to choose parse/enrichment candidates:

```powershell
npm run inventory:triage -- --limit=300 --dry-run
npm run inventory:triage -- --limit=300
```

Parse/enrich only selected candidates. Always dry-run first:

```powershell
npm run inventory:parse -- --limit=200 --dry-run
npm run inventory:parse -- --limit=200 --max-cost=3
```

Build the first 10-job calibration batch from feed-ready inventory. This refuses to call an LLM if fewer than 40 hard-threshold eligible candidates exist:

```powershell
npm run calibration:create -- --limit=10 --dry-run
npm run calibration:create -- --limit=10
```

Options include `--user-id`, `--finalists=50`, `--force`, and `--no-llm`. The LLM sees only compact user-visible job-card fields plus clearly labeled internal confidence metadata. The selected jobs are stored in Supabase, written to `recommendation_events`, and mirrored into the app feed.

Start the app:

```powershell
npm run dev
```

The warm inventory pipeline is:

```text
discovered jobs
-> raw records cached
-> normalized Supabase jobs
-> deduped jobs
-> hydrated jobs when easy
-> cheap-filtered candidates
-> embedded selected jobs
-> parse/enrich selected jobs
-> feed-ready jobs
-> calibration/selection events
-> reactions
-> taste profile/session health
```

Paid stages use `job_content_snapshots`, `paid_compute_runs`, `job_embeddings`, and `job_enrichments`. They check cache keys before work: job/content hash, compute type, model, and prompt version.

## Calibration Feed

The initial feed is not “best jobs.” It is a 10-job diagnostic calibration batch generated from the user’s current target profile.

The selector reads only Supabase `jobs` where `feed_ready = true`, applies the active user profile constraints, avoids already reacted jobs, and chooses a mix of:

- calibration anchors
- contrastive probes
- exploration probes
- uncertainty-reduction probes

Each selected job writes a `recommendation_events` row with why it was selected, predicted fit, predicted information gain, predicted trust risk, and the dimension being tested.

## Reactions And Taste

Reactions are recorded in Supabase `job_reactions` with separate interest and attainability scores. Controlled tags are stored in `reaction_tags` and linked through `reaction_tag_links`.

Freeform comments can still exist, but tags are the structured signal the Taste Loop should learn from first.

## Paid Compute Safety

The schema includes a paid-compute safety layer:

- `job_content_snapshots`
- `paid_compute_runs`
- `job_embeddings`
- `job_enrichments`

Before future embedding, JD parsing, LLM analysis, or enrichment, code should check `(job_id, content_hash, compute_type, model, prompt_version)` and reuse cached results when content and versions have not changed.

No LLM calls are required for ingestion or calibration selection.

## Admin / Debug Cockpit

Open the internal cockpit at:

```text
http://localhost:3000/admin
```

The cockpit is for debugging the three loops:

- **Inventory Loop**: do we have enough prepared, feed-ready jobs for the active target profile?
- **Discretion Loop**: did the selector choose defensible jobs?
- **Taste Loop**: are reactions producing useful taste evidence?

It also exposes pipeline health, source breakdowns, recommendation events, reactions, session health, reset/rebuild actions, and legacy SQLite gaps where they still exist.

Suggested evaluation workflow:

1. Run a small SerpApi ingest into Supabase.
2. Run warm inventory preparation.
3. Open `/admin`.
4. Check Inventory Pipeline Health for starvation.
5. Use the app to suggest the first calibration batch.
6. React with interest, attainability, verdict, and controlled tags.
7. Review Recommendation, Reaction, Taste Profile, and Session Health audits.
8. Increase inventory coverage where admin shows gaps.

## Legacy Python Pipeline

The legacy Python package can still compile and run, but it writes to local SQLite:

```powershell
python -m vector_ingest --help
```

Treat it as migration compatibility only. New product work should use Supabase-native scripts and app routes.
