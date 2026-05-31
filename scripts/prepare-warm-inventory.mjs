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

const host = process.env.SUPABASE_DB_HOST;
const port = process.env.SUPABASE_DB_PORT || "6543";
const database = process.env.SUPABASE_DB_NAME || "postgres";
const user = process.env.SUPABASE_DB_USER;
const password = process.env.SUPABASE_DB_PASSWORD;
const connectionString =
  process.env.DATABASE_URL ||
  `postgresql://${encodeURIComponent(user ?? "")}:${encodeURIComponent(password ?? "")}@${host}:${port}/${database}`;

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const limitArg = process.argv.find((arg) => arg.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : 500;

function hash(value) {
  return createHash("sha256").update(value || "").digest("hex");
}

function clean(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function looksLikePlatformGarbage(value) {
  const text = String(value || "");
  const lower = text.toLowerCase();
  return (
    /\\["/]/.test(text) ||
    /[{[]\s*["']?[a-z0-9_]+["']?\s*:/i.test(text) ||
    lower.includes("premiumrequiredmessage") ||
    lower.includes("backtopricing") ||
    lower.includes("generatinginbackground") ||
    lower.includes("translationbackground") ||
    lower.includes("upgrade to premium") ||
    lower.includes("start conversations") ||
    lower.includes("cookie") ||
    lower.includes("sign in to") ||
    lower.includes("create an account")
  );
}

function cleanJobText(value) {
  return clean(value)
    .replace(/\\"/g, '"')
    .replace(/\\n/g, " ")
    .replace(/\{[^{}]*(?:premiumRequiredMessage|backToPricing|generatingInBackground|translationBackground)[^{}]*\}/gi, " ")
    .replace(/(?:upgrade to premium|back to pricing|replying to existing conversations is free|no need to wait here)[^.?!]{0,240}[.?!]?/gi, " ")
    .replace(/(?:job applicant privacy notice|personal information we collect|your privacy choices)[\s\S]{0,1800}/gi, " ")
    .replace(/equal opportunity employer[\s\S]{0,900}/gi, " ")
    .replace(/reasonable accommodation[\s\S]{0,700}/gi, " ")
    .replace(/(?:sign in|log in|create an account|cookie settings|job alert)[^.?!]{0,180}[.?!]?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSalary(text) {
  const values = [];
  const source = String(text || "").toLowerCase().replace(/,/g, "");
  for (const match of source.matchAll(/\$?\s*(\d{2,3}(?:\.\d+)?)\s*(k|000)?/g)) {
    const context = source.slice(Math.max(0, match.index - 35), Math.min(source.length, match.index + match[0].length + 35));
    if (/401\s*\(?k\)?|retirement|benefit|benefits|matching contribution|parental leave|insurance/.test(context)) continue;
    const num = Number(match[1]);
    const suffix = match[2];
    const value = suffix === "k" || suffix === "000" || num >= 100 ? Math.round(num * 1000) : Math.round(num);
    if (value >= 50000 && value <= 1000000) values.push(value);
  }
  return values.length ? [Math.min(...values), Math.max(...values)] : [null, null];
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
  const states = lower.match(/\b(new york|california|texas|florida|washington|new jersey|connecticut)\b/g);
  if (states?.length) return [...new Set(states)].join(", ");
  return "unknown";
}

function seniority(title) {
  const lower = String(title || "").toLowerCase();
  let score = 0;
  for (const [term, points] of [
    ["vp", 28],
    ["vice president", 28],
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

function seniorityLabel(score) {
  if (score >= 28) return "VP/head";
  if (score >= 22) return "director";
  if (score >= 18) return "principal";
  if (score >= 12) return "lead";
  if (score >= 10) return "senior";
  return "unknown";
}

function qualificationSummary(title, text) {
  const cleaned = cleanJobText(text);
  if (!cleaned) return "Candidate qualifications unavailable from the available job text.";
  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 45 && sentence.length <= 320);
  const signals = [
    "qualification",
    "requirements",
    "required",
    "experience",
    "you have",
    "you bring",
    "ideal candidate",
    "background",
    "skills",
    "must have",
    "preferred",
    "proven",
    "years"
  ];
  const blocked = /(benefits|equal opportunity|privacy|accommodation|salary range|compensation|base pay|bonus|insurance|401\s*\(?k\)?|premium|requiredmessage|backtopricing|generatinginbackground|translationbackground|replying to existing conversations|job alert|cookie|sign in|log in|create an account|we champion your growth|tuition reimbursement|paid parental leave)/i;
  const chosen = [];
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    if (blocked.test(sentence)) continue;
    if (looksLikePlatformGarbage(sentence)) continue;
    if (!signals.some((signal) => lower.includes(signal))) continue;
    chosen.push(sentence);
    if (chosen.length >= 3) break;
  }
  if (chosen.length) return chosen.join(" ");
  const label = seniorityLabel(seniority(title));
  if (label !== "unknown") {
    return `The posting does not provide a crisp qualifications section. Based on the title, the candidate likely needs ${label} level experience and enough functional depth to credibly own the listed scope.`;
  }
  return "Candidate qualifications are not clearly specified in the available job text.";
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

function locationConfidence(text, work) {
  const lower = text.toLowerCase();
  if (/new york|nyc|manhattan|brooklyn|remote/.test(lower) || work === "remote") return "high";
  if (/hybrid|new jersey|connecticut/.test(lower)) return "medium";
  return "low";
}

function sourceConfidence(row) {
  const text = `${row.apply_url || ""} ${row.canonical_url || ""} ${row.source_ats || ""}`.toLowerCase();
  if (/greenhouse|lever|ashby/.test(text)) return "high";
  if (/workday/.test(text)) return "medium";
  return row.apply_url ? "medium" : "low";
}

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  const { rows } = await client.query(
    `
      select *
      from jobs
      where active = true
      order by hydrated_at desc nulls last, id
      limit $1
    `,
    [limit]
  );
  let updated = 0;
  let feedReady = 0;
  for (const row of rows) {
    const raw = [row.title, row.company_name, row.location, row.department, row.raw_html_description, row.plain_text_description]
      .filter(Boolean)
      .join("\n\n");
    const cleaned = clean(raw);
    const [salaryMin, salaryMax] = parseSalary(cleaned);
    const [arrangement, arrangementConfidence] = workArrangement(`${row.location || ""} ${cleaned}`);
    const family = roleFamily(`${row.title || ""} ${row.department || ""} ${cleaned}`);
    const seniorityScore = seniority(row.title);
    const compConfidence = salaryMax && salaryMax >= 100000 ? "high" : salaryMax ? "medium" : "low";
    const locConfidence = locationConfidence(`${row.location || ""} ${cleaned}`, arrangement);
    const srcConfidence = sourceConfidence(row);
    const feedScore =
      (compConfidence === "high" ? 30 : compConfidence === "medium" ? 16 : 4) +
      (locConfidence === "high" ? 30 : locConfidence === "medium" ? 16 : 4) +
      Math.min(seniorityScore, 30) +
      (srcConfidence === "high" ? 10 : srcConfidence === "medium" ? 6 : 1) +
      (arrangementConfidence === "high" ? 8 : arrangementConfidence === "medium" ? 4 : 0);
    const cheapScore = Math.max(0, Math.min(100, feedScore + (cleaned.length > 800 ? 8 : 0) + (row.hydration_status === "hydrated" ? 8 : 0)));
    const cheapPassed = Boolean(cleaned && locConfidence !== "low" && seniorityScore >= 10 && family && cheapScore >= 45);
    const enrichmentCandidate = cheapPassed && cleaned.length > 500 && cheapScore >= 55;
    const candidateQualifications = row.candidate_qualifications_summary || qualificationSummary(row.title, cleaned);
    const hasCardFields = Boolean(
      row.role_summary &&
      candidateQualifications &&
      row.company_summary &&
      row.compensation_summary &&
      row.location_summary &&
      row.work_arrangement &&
      row.work_arrangement !== "unknown"
    );
    const ready = Boolean(cheapPassed && srcConfidence !== "low" && hasCardFields);
    if (ready) feedReady += 1;
    if (!dryRun) {
      await client.query(
        `
          update jobs
          set salary_min = coalesce(salary_min, $2),
              salary_max = coalesce(salary_max, $3),
              salary_text = coalesce(salary_text, $4),
              compensation_confidence = $5,
              location_confidence = $6,
              seniority_score = $7,
              source_confidence = $8,
              work_arrangement = $9,
              work_arrangement_confidence = $10,
              remote_geo_scope = $11,
              role_family = $12,
              feed_candidate_score = $13,
              feed_ready = $14,
              parsed_at = coalesce(parsed_at, now()),
              raw_content_hash = $15,
              cleaned_content_hash = $16,
              canonical_identity_key = coalesce(canonical_identity_key, $17),
              exclusion_reason = case when $14 then null else 'missing confidence, seniority, source, role-family, or enriched card readiness' end,
              cheap_filter_status = $18,
              cheap_filter_score = $19,
              cheap_filter_reason = $20,
              enrichment_candidate_status = $21,
              enrichment_candidate_score = $22,
              enrichment_candidate_reason = $23,
              parsed_seniority = $24,
              parsed_function = coalesce(parsed_function, $12),
              candidate_qualifications_summary = coalesce(candidate_qualifications_summary, $25)
          where id = $1
        `,
        [
          row.id,
          salaryMin,
          salaryMax,
          salaryMin && salaryMax ? `$${salaryMin.toLocaleString()} - $${salaryMax.toLocaleString()}` : null,
          compConfidence,
          locConfidence,
          seniorityScore,
          srcConfidence,
          arrangement,
          arrangementConfidence,
          remoteScope(cleaned),
          family,
          Math.max(0, Math.min(100, feedScore)),
          ready,
          hash(raw),
          hash(cleaned),
          hash(`${row.company_name || ""}|${row.title || ""}|${row.location || ""}|${row.canonical_url || row.apply_url || ""}`.toLowerCase()),
          cheapPassed ? "passed" : "failed",
          cheapScore,
          cheapPassed ? "Passes cheap geography/seniority/role-family/JD screen" : "Missing geography, seniority, role family, or sufficient JD confidence",
          enrichmentCandidate ? "candidate" : "not_candidate",
          cheapScore,
          enrichmentCandidate ? "Good enough for embedding/parse candidate pool" : "Below enrichment candidate threshold",
          seniorityScore >= 28 ? "vp_head" : seniorityScore >= 22 ? "director" : seniorityScore >= 18 ? "principal" : seniorityScore >= 12 ? "lead" : seniorityScore >= 10 ? "senior" : "unknown",
          candidateQualifications
        ]
      );
    }
    updated += 1;
  }
  console.log(JSON.stringify({ dryRun, considered: rows.length, updated: dryRun ? 0 : updated, wouldUpdate: updated, feedReady }));
} finally {
  await client.end();
}
