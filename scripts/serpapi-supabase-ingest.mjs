import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const envPath = resolve(".env.local");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator);
    const value = trimmed.slice(separator + 1);
    if (!process.env[key]) process.env[key] = value;
  }
}

const args = process.argv.slice(2);
function argValue(name, fallback = null) {
  const eq = args.find((arg) => arg.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith("--")) return args[idx + 1];
  return fallback;
}
function hasArg(name) {
  return args.includes(name);
}

const dryRun = hasArg("--dry-run");
const forceRerun = hasArg("--force-rerun");
const limitQueries = Number(argValue("--limit-queries", "10"));
const pagesPerQuery = Number(argValue("--pages-per-query", "1"));
const maxResultsPerQuery = Number(argValue("--max-results-per-query", "1000"));
const targetDiscovered = Number(argValue("--target", "1000"));
const maxApiCalls = Number(argValue("--max-api-calls", "10"));
const queryContains = String(argValue("--query-contains", "") || "").toLowerCase();
const singleLocation = argValue("--location", null);
const customLocations = argValue("--locations", null);
const customCompFloors = argValue("--comp-floors", null);
const customRoleFamilies = argValue("--role-families", null);
const sleepMin = Number(argValue("--sleep-min", "900"));
const sleepMax = Number(argValue("--sleep-max", "2200"));
const serpapiKey = process.env.SERPAPI_API_KEY;
const serpapiEngine = process.env.SERPAPI_ENGINE || "google_jobs";
const serpapiLocation = process.env.SERPAPI_LOCATION || "New York, New York, United States";
const serpapiHl = process.env.SERPAPI_HL || "en";
const serpapiGl = process.env.SERPAPI_GL || "us";

const customQueries = argValue("--queries", null);
const queryFile = argValue("--query-file", null);
const includeCompInQuery = hasArg("--include-comp-in-query");

const locations = singleLocation
  ? [singleLocation]
  : customLocations
  ? customLocations.split("|").map((item) => item.trim()).filter(Boolean)
  : ["New York, NY", "Remote US"];

const broadQueryTemplates = [
  "jobs in {location}",
  "high paying jobs in {location}",
  "business jobs in {location}",
  "strategy operations jobs in {location}",
  "corporate development jobs in {location}",
  "product strategy jobs in {location}",
  "chief of staff jobs in {location}",
];

const broadCompTemplates = [
  "jobs over 100k in {location}",
  "jobs over 150k in {location}",
  "jobs over 200k in {location}",
];

const host = process.env.SUPABASE_DB_HOST;
const port = process.env.SUPABASE_DB_PORT || "6543";
const database = process.env.SUPABASE_DB_NAME || "postgres";
const user = process.env.SUPABASE_DB_USER;
const password = process.env.SUPABASE_DB_PASSWORD;
const connectionString =
  process.env.DATABASE_URL ||
  (host && user && password
    ? `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`
    : null);

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function jitter() {
  return sleep(Math.floor(sleepMin + Math.random() * Math.max(1, sleepMax - sleepMin)));
}

function clean(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hash(value) {
  return createHash("sha256").update(value || "").digest("hex");
}

function normalizeCompany(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || "unknown";
}

function detectAts(urls) {
  const text = urls.filter(Boolean).join(" ").toLowerCase();
  if (/greenhouse\.io|boards\.greenhouse|job-boards\.greenhouse/.test(text)) return "greenhouse";
  if (/jobs\.lever\.co|lever\.co/.test(text)) return "lever";
  if (/ashbyhq\.com|jobs\.ashby/.test(text)) return "ashby";
  if (/myworkdayjobs\.com|workdayjobs/.test(text)) return "workday";
  return "serpapi_google_jobs";
}

function parseSalary(text) {
  const values = [];
  for (const match of String(text || "").toLowerCase().replace(/,/g, "").matchAll(/\$?\s*(\d{2,3}(?:\.\d+)?)\s*(k|000)?/g)) {
    const num = Number(match[1]);
    const suffix = match[2];
    const value = suffix === "k" || suffix === "000" || num >= 100 ? Math.round(num * 1000) : Math.round(num);
    if (value >= 50000 && value <= 1000000) values.push(value);
  }
  return values.length ? [Math.min(...values), Math.max(...values)] : [null, null];
}

function extensionText(job) {
  const parts = [];
  if (Array.isArray(job.extensions)) parts.push(...job.extensions);
  if (job.detected_extensions && typeof job.detected_extensions === "object") {
    parts.push(...Object.values(job.detected_extensions).flat().filter(Boolean).map(String));
  }
  return parts.join(" | ");
}

function workArrangement(text) {
  const lower = text.toLowerCase();
  if (/\bhybrid\b/.test(lower)) return ["hybrid", "high"];
  if (/\bremote\b|work from home|distributed/.test(lower)) return ["remote", "high"];
  if (/onsite|on-site|in person|in-person|office based/.test(lower)) return ["onsite", "medium"];
  return ["unknown", "low"];
}

function remoteScope(text) {
  const lower = text.toLowerCase();
  if (/remote.*(united states|u\.s\.|us only)|remote us|remote, us/.test(lower)) return "US only";
  if (/timezone|pacific|eastern|central time/.test(lower)) return "timezone constrained";
  if (/global|anywhere/.test(lower)) return "fully global";
  return "unknown";
}

function seniority(title) {
  const lower = String(title || "").toLowerCase();
  let score = 0;
  for (const [term, points] of [
    ["vice president", 28],
    ["vp", 28],
    ["head", 24],
    ["director", 22],
    ["chief of staff", 22],
    ["general manager", 20],
    ["principal", 18],
    ["lead", 12],
    ["senior", 10]
  ]) {
    if (lower.includes(term)) score += points;
  }
  for (const term of ["intern", "assistant", "coordinator", "entry level", "junior"]) {
    if (lower.includes(term)) score -= 25;
  }
  return Math.max(0, Math.min(100, score));
}

function roleFamily(text) {
  const lower = text.toLowerCase();
  const families = [
    ["corp dev", ["corporate development", "corp dev", "m&a", "mergers"]],
    ["strategy", ["strategy", "strategic planning", "corporate strategy"]],
    ["bizops", ["business operations", "bizops"]],
    ["operations", ["operations", "operating", "transformation"]],
    ["strategic finance", ["strategic finance", "finance"]],
    ["chief of staff", ["chief of staff"]],
    ["product strategy", ["product strategy", "product operations", "product manager"]],
    ["gm/operator", ["general manager", "gm", "operator", "p&l"]],
    ["platform/business operations", ["platform", "business operations"]]
  ];
  return families.find(([, terms]) => terms.some((term) => lower.includes(term)))?.[0] ?? null;
}

function confidence(value, highTerms, mediumTerms = []) {
  const lower = value.toLowerCase();
  if (highTerms.some((term) => lower.includes(term))) return "high";
  if (mediumTerms.some((term) => lower.includes(term))) return "medium";
  return "low";
}

function sourceConfidence(ats, applyUrl) {
  if (["greenhouse", "lever", "ashby"].includes(ats)) return "high";
  if (ats === "workday" || applyUrl) return "medium";
  return "low";
}

function buildQueries() {
  const seen = new Set();
  const queries = [];

  if (customQueries) {
    for (const query of customQueries.split("|").map((q) => q.trim()).filter(Boolean)) {
      const key = query.toLowerCase();

      if (seen.has(key)) continue;
      seen.add(key);

      queries.push({
        source: "serpapi_google_jobs",
        query,
        role: null,
        location: null,
        compensation_term: null
      });
    }

    return queries.slice(0, limitQueries);
  }

  if (queryFile && existsSync(queryFile)) {
    const fileQueries = readFileSync(queryFile, "utf8")
      .split(/\r?\n/)
      .map((q) => q.trim())
      .filter(Boolean);

    for (const query of fileQueries) {
      const key = query.toLowerCase();

      if (seen.has(key)) continue;
      seen.add(key);

      queries.push({
        source: "serpapi_google_jobs",
        query,
        role: null,
        location: null,
        compensation_term: null
      });
    }

    return queries.slice(0, limitQueries);
  }

  for (const location of locations) {
    for (const template of broadQueryTemplates) {
      const query = template.replace("{location}", location);
      const key = query.toLowerCase();

      if (seen.has(key)) continue;
      seen.add(key);

      queries.push({
        source: "serpapi_google_jobs",
        query,
        role: null,
        location,
        compensation_term: null
      });
    }

    if (includeCompInQuery) {
      for (const template of broadCompTemplates) {
        const query = template.replace("{location}", location);
        const key = query.toLowerCase();

        if (seen.has(key)) continue;
        seen.add(key);

        queries.push({
          source: "serpapi_google_jobs",
          query,
          role: null,
          location,
          compensation_term: "broad_comp"
        });
      }
    }
  }

  return queries
    .filter((row) => !queryContains || row.query.toLowerCase().includes(queryContains))
    .slice(0, limitQueries);
}

async function ensureQueryRows(client, queries) {
  for (const row of queries) {
    await client.query(
      `
        insert into job_search_queries (source, query, role, location, compensation_term)
        values ($1, $2, $3, $4, $5)
        on conflict (source, query) do update set
          role = excluded.role,
          location = excluded.location,
          compensation_term = excluded.compensation_term,
          updated_at = now()
      `,
      [row.source, row.query, row.role, row.location, row.compensation_term]
    );
  }
}

async function queriesToRun(client, queries) {
  if (forceRerun) return queries;
  const { rows } = await client.query(
    `
      select source, query
      from job_search_queries
      where source = 'serpapi_google_jobs'
        and status = 'success'
    `
  );
  const completed = new Set(rows.map((row) => `${row.source}:${row.query}`));
  return queries.filter((row) => !completed.has(`${row.source}:${row.query}`));
}

function serpUrl(query, nextPageToken = null) {
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", serpapiEngine);
  url.searchParams.set("api_key", serpapiKey);
  url.searchParams.set("hl", serpapiHl);
  url.searchParams.set("gl", serpapiGl);
  url.searchParams.set("location", serpapiLocation);
  if (nextPageToken) {
    url.searchParams.set("next_page_token", nextPageToken);
  } else {
    url.searchParams.set("q", query);
  }
  return url;
}

function primaryApplyOption(job) {
  const options = Array.isArray(job.apply_options) ? job.apply_options : [];
  return options.find((option) => option?.link)?.link ?? job.share_link ?? null;
}

function canonicalUrl(job, applyUrl) {
  const options = Array.isArray(job.apply_options) ? job.apply_options : [];
  const links = [applyUrl, ...options.map((option) => option?.link), job.share_link].filter(Boolean);
  return links.find((link) => ["greenhouse", "lever", "ashby", "workday"].includes(detectAts([link]))) ?? applyUrl ?? null;
}

async function companySourceId(client, companyName, ats, canonical) {
  const normalized = normalizeCompany(companyName);
  const slug = normalized.replace(/\s+/g, "-") || "unknown";
  const { rows } = await client.query(
    `
      insert into company_sources (
        company_name,
        normalized_company_name,
        ats_type,
        ats_slug,
        careers_url,
        verified,
        last_verified_at
      )
      values ($1, $2, $3, $4, $5, false, now())
      on conflict (normalized_company_name, ats_type, ats_slug) do update set
        company_name = excluded.company_name,
        careers_url = coalesce(company_sources.careers_url, excluded.careers_url)
      returning id
    `,
    [clean(companyName) || "Unknown company", normalized, ats, slug, canonical]
  );
  return rows[0].id;
}

async function upsertJob(client, query, job) {
  const applyUrl = primaryApplyOption(job);
  const canonical = canonicalUrl(job, applyUrl);
  const ats = detectAts([canonical, applyUrl, job.share_link, ...(job.apply_options ?? []).map((option) => option?.link)]);
  const company = clean(job.company_name || job.company || "Unknown company");
  const title = clean(job.title || "Untitled role");
  const description = clean(job.description || job.snippet || "");
  const extensions = extensionText(job);
  const salaryText = clean(job.salary || job.detected_extensions?.salary || extensions.match(/\$[^|]+/)?.[0] || "");
  const [salaryMin, salaryMax] = parseSalary(`${salaryText} ${description}`);
  const combined = `${title}\n${company}\n${job.location || ""}\n${extensions}\n${description}`;
  const [arrangement, arrangementConfidence] = workArrangement(combined);
  const seniorityScore = seniority(title);
  const family = roleFamily(combined);
  const compConfidence = salaryMax && salaryMax >= 100000 ? "high" : salaryMax ? "medium" : "low";
  const locationConfidence = confidence(combined, ["new york", "nyc", "manhattan", "brooklyn", "remote"], ["hybrid", "new jersey", "connecticut"]);
  const srcConfidence = sourceConfidence(ats, applyUrl);
  const feedScore =
    (compConfidence === "high" ? 30 : compConfidence === "medium" ? 16 : 4) +
    (locationConfidence === "high" ? 30 : locationConfidence === "medium" ? 16 : 4) +
    Math.min(seniorityScore, 30) +
    (srcConfidence === "high" ? 10 : srcConfidence === "medium" ? 6 : 1) +
    (arrangementConfidence === "high" ? 8 : arrangementConfidence === "medium" ? 4 : 0);
  const raw = JSON.stringify(job);
  const cleaned = clean(`${title}\n${company}\n${job.location || ""}\n${description}`);
  const identity = hash(`${company}|${title}|${job.location || ""}|${canonical || applyUrl || job.job_id || ""}`.toLowerCase());
  const sourceJobId = String(job.job_id || job.job_id_google || job.serpapi_link || identity);
  const sourcePayload = { ...job, vector_source_query: query };
  const sourceId = await companySourceId(client, company, ats, canonical);
  const ready = Boolean(cleaned && locationConfidence !== "low" && seniorityScore >= 10 && srcConfidence !== "low" && family);
  const existingByIdentity = await client.query("select id from jobs where canonical_identity_key = $1 limit 1", [identity]);

  if (existingByIdentity.rowCount) {
    await client.query(
      `
        update jobs
        set title = $2,
            company_name = $3,
            location = $4,
            employment_type = $5,
            apply_url = coalesce($6, apply_url),
            canonical_url = coalesce($7, canonical_url),
            plain_text_description = coalesce($8, plain_text_description),
            source_payload_json = source_payload_json || $9::jsonb,
            active = true,
            salary_min = coalesce($10, salary_min),
            salary_max = coalesce($11, salary_max),
            salary_text = coalesce($12, salary_text),
            compensation_confidence = $13,
            location_confidence = $14,
            seniority_score = $15,
            feed_candidate_score = $16,
            source_confidence = $17,
            work_arrangement = $18,
            work_arrangement_confidence = $19,
            remote_geo_scope = $20,
            role_family = $21,
            feed_ready = $22,
            parsed_at = now(),
            raw_content_hash = $23,
            cleaned_content_hash = $24,
            exclusion_reason = $25
        where id = $1
      `,
      [
        existingByIdentity.rows[0].id,
        title,
        company,
        clean(job.location || ""),
        clean(job.detected_extensions?.schedule_type || job.detected_extensions?.employment_type || ""),
        applyUrl,
        canonical,
        description,
        JSON.stringify({ serpapi_google_jobs: sourcePayload }),
        salaryMin,
        salaryMax,
        salaryText || null,
        compConfidence,
        locationConfidence,
        seniorityScore,
        Math.max(0, Math.min(100, feedScore)),
        srcConfidence,
        arrangement,
        arrangementConfidence,
        remoteScope(combined),
        family,
        ready,
        hash(raw),
        hash(cleaned),
        ready ? null : "missing confidence, seniority, source, or role-family readiness"
      ]
    );
    await client.query(
      `
        insert into job_content_snapshots (
          job_id,
          raw_content_hash,
          cleaned_content_hash,
          raw_text,
          cleaned_text,
          source_url,
          canonical_url
        )
        values ($1, $2, $3, $4, $5, $6, $7)
        on conflict (job_id, cleaned_content_hash) do nothing
      `,
      [existingByIdentity.rows[0].id, hash(raw), hash(cleaned), raw, cleaned, applyUrl, canonical]
    );
    return { inserted: false, ready };
  }

  const { rows } = await client.query(
    `
      insert into jobs (
        company_source_id,
        external_job_id,
        title,
        company_name,
        location,
        department,
        employment_type,
        apply_url,
        canonical_url,
        raw_html_description,
        plain_text_description,
        source_ats,
        source_payload_json,
        discovered_from,
        hydrated_at,
        active,
        salary_min,
        salary_max,
        salary_text,
        compensation_confidence,
        location_confidence,
        seniority_score,
        feed_candidate_score,
        source_confidence,
        work_arrangement,
        work_arrangement_confidence,
        remote_geo_scope,
        role_family,
        feed_ready,
        parsed_at,
        raw_content_hash,
        cleaned_content_hash,
        canonical_identity_key,
        exclusion_reason
      )
      values (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, null, $10, $11, $12, 'serpapi_google_jobs',
        now(), true, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24,
        $25, now(), $26, $27, $28, $29
      )
      on conflict (source_ats, external_job_id) do update set
        title = excluded.title,
        company_name = excluded.company_name,
        location = excluded.location,
        employment_type = excluded.employment_type,
        apply_url = coalesce(excluded.apply_url, jobs.apply_url),
        canonical_url = coalesce(excluded.canonical_url, jobs.canonical_url),
        plain_text_description = coalesce(excluded.plain_text_description, jobs.plain_text_description),
        source_payload_json = excluded.source_payload_json,
        active = true,
        salary_min = coalesce(excluded.salary_min, jobs.salary_min),
        salary_max = coalesce(excluded.salary_max, jobs.salary_max),
        salary_text = coalesce(excluded.salary_text, jobs.salary_text),
        compensation_confidence = excluded.compensation_confidence,
        location_confidence = excluded.location_confidence,
        seniority_score = excluded.seniority_score,
        feed_candidate_score = excluded.feed_candidate_score,
        source_confidence = excluded.source_confidence,
        work_arrangement = excluded.work_arrangement,
        work_arrangement_confidence = excluded.work_arrangement_confidence,
        remote_geo_scope = excluded.remote_geo_scope,
        role_family = excluded.role_family,
        feed_ready = excluded.feed_ready,
        parsed_at = now(),
        raw_content_hash = excluded.raw_content_hash,
        cleaned_content_hash = excluded.cleaned_content_hash,
        canonical_identity_key = coalesce(jobs.canonical_identity_key, excluded.canonical_identity_key),
        exclusion_reason = excluded.exclusion_reason
      returning id, (xmax = 0) as inserted
    `,
    [
      sourceId,
      sourceJobId,
      title,
      company,
      clean(job.location || ""),
      clean(job.detected_extensions?.department || ""),
      clean(job.detected_extensions?.schedule_type || job.detected_extensions?.employment_type || ""),
      applyUrl,
      canonical,
      description,
      ats,
      sourcePayload,
      salaryMin,
      salaryMax,
      salaryText || null,
      compConfidence,
      locationConfidence,
      seniorityScore,
      Math.max(0, Math.min(100, feedScore)),
      srcConfidence,
      arrangement,
      arrangementConfidence,
      remoteScope(combined),
      family,
      ready,
      hash(raw),
      hash(cleaned),
      identity,
      ready ? null : "missing confidence, seniority, source, or role-family readiness"
    ]
  );

  await client.query(
    `
      insert into job_content_snapshots (
        job_id,
        raw_content_hash,
        cleaned_content_hash,
        raw_text,
        cleaned_text,
        source_url,
        canonical_url
      )
      values ($1, $2, $3, $4, $5, $6, $7)
      on conflict (job_id, cleaned_content_hash) do nothing
    `,
    [rows[0].id, hash(raw), hash(cleaned), raw, cleaned, applyUrl, canonical]
  );

  return { inserted: rows[0].inserted, ready };
}

async function markQuery(client, query, status, error = null) {
  await client.query(
    `
      update job_search_queries
      set status = $3,
          last_run_at = now(),
          run_count = run_count + 1,
          last_error = $4,
          updated_at = now()
      where source = $1 and query = $2
    `,
    ["serpapi_google_jobs", query, status, error]
  );
}

if (!connectionString) {
  console.error("Supabase database credentials are missing. Fill DATABASE_URL or SUPABASE_DB_* in .env.local.");
  process.exit(1);
}

const plannedQueries = buildQueries();
if (dryRun) {
  console.log(
    JSON.stringify({
      dryRun: true,
      source: "serpapi_google_jobs",
      plannedQueries: plannedQueries.length,
      pagesPerQuery,
      targetDiscovered,
      maxApiCalls,
      estimatedApiCalls: Math.min(plannedQueries.length * pagesPerQuery, maxApiCalls),
      firstQueries: plannedQueries.slice(0, 5).map((row) => row.query),
      note: serpapiKey ? "API key present; dry-run made no calls." : "No API key present; dry-run made no calls."
    })
  );
  process.exit(0);
}

if (!serpapiKey) {
  console.error("SERPAPI_API_KEY is missing. Add it to .env.local or run with --dry-run.");
  process.exit(1);
}

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
let runId = null;
let apiCalls = 0;
let found = 0;
let inserted = 0;
let updated = 0;
let errors = 0;
let consecutiveZeroResults = 0;
let consecutiveErrors = 0;
try {
  await ensureQueryRows(client, plannedQueries);
  const queries = await queriesToRun(client, plannedQueries);
  const { rows: runRows } = await client.query(
    `
      insert into ats_ingestion_runs (source, query, location, metrics)
      values ('serpapi_google_jobs', $1, $2, $3)
      returning id
    `,
    [
      queryContains ? `query-contains:${queryContains}` : `limit:${limitQueries}`,
      serpapiLocation,
      { limitQueries, pagesPerQuery, maxResultsPerQuery, forceRerun, status: "running" }
    ]
  );
  runId = runRows[0].id;

  for (const queryRow of queries) {
    if (found >= targetDiscovered || apiCalls >= maxApiCalls) break;

if (consecutiveZeroResults >= 3) {
  console.warn("Stopping early after 3 consecutive zero-result queries.");
  break;
}

if (consecutiveErrors >= 5) {
  console.warn("Stopping early after 5 consecutive query errors.");
  break;
}
    let nextPageToken = null;
    let queryFound = 0;
    let queryInserted = 0;
    let queryUpdated = 0;
    try {
      for (let page = 1; page <= pagesPerQuery; page += 1) {
        if (found + queryFound >= targetDiscovered || apiCalls >= maxApiCalls) break;
        const url = serpUrl(queryRow.query, nextPageToken);
        console.log(`SerpApi ${page}/${pagesPerQuery}: ${queryRow.query}`);
        const response = await fetch(url);
        apiCalls += 1;
        const body = await response.text();
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          json = { raw_text: body };
        }

        await client.query(
          `
            insert into job_raw_records (
              source,
              source_query,
              source_url,
              raw_json,
              raw_text,
              scrape_status,
              error_message,
              api_call_count,
              page_number
            )
            values ($1, $2, $3, $4, $5, $6, $7, 1, $8)
          `,
          [
            "serpapi_google_jobs",
            queryRow.query,
            url.toString().replace(serpapiKey, "[redacted]"),
            json,
            body,
            response.ok && !json.error ? "ok" : "error",
            response.ok ? json.error ?? null : `${response.status} ${response.statusText}`,
            page
          ]
        );

        if (!response.ok || json.error) {
          const message = json.error || `${response.status} ${response.statusText}`;
          throw new Error(message);
        }

        const jobs = Array.isArray(json.jobs_results) ? json.jobs_results.slice(0, maxResultsPerQuery - queryFound) : [];
        queryFound += jobs.length;
        for (const job of jobs) {
          const result = await upsertJob(client, queryRow.query, job);
          if (result.inserted) queryInserted += 1;
          else queryUpdated += 1;
        }
        nextPageToken = json.serpapi_pagination?.next_page_token || json.search_metadata?.next_page_token || null;
        if (!nextPageToken || queryFound >= maxResultsPerQuery) break;
        await jitter();
      }
      found += queryFound;
      inserted += queryInserted;
      updated += queryUpdated;
      await markQuery(client, queryRow.query, "success");
      console.log(`  found=${queryFound} inserted=${queryInserted} updated=${queryUpdated}`);
      if (queryFound === 0) consecutiveZeroResults += 1;
      else consecutiveZeroResults = 0;

consecutiveErrors = 0;
    } catch (error) {
      errors += 1;
      consecutiveErrors += 1;
      await markQuery(client, queryRow.query, "error", error instanceof Error ? error.message : String(error));
      console.warn(`  failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await jitter();
  }
} finally {
  if (runId) {
    await client.query(
      `
        update ats_ingestion_runs
        set metrics = $2
        where id = $1
      `,
      [
        runId,
        {
          status: errors ? "completed_with_errors" : "success",
          apiCalls,
          jobsFound: found,
          jobsInserted: inserted,
          jobsUpdated: updated,
          errors,
          targetDiscovered,
          maxApiCalls,
          limitQueries,
          pagesPerQuery
        }
      ]
    );
  }
  await client.end();
}

console.log(JSON.stringify({ source: "serpapi_google_jobs", apiCalls, jobsFound: found, jobsInserted: inserted, jobsUpdated: updated, errors }));
