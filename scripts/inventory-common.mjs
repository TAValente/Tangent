import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

export function loadEnv() {
  const envPath = resolve(".env.local");
  if (!existsSync(envPath)) return;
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

export function connectionString() {
  loadEnv();
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const host = process.env.SUPABASE_DB_HOST;
  const port = process.env.SUPABASE_DB_PORT || "6543";
  const database = process.env.SUPABASE_DB_NAME || "postgres";
  const user = process.env.SUPABASE_DB_USER;
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!host || !user || !password) {
    throw new Error("Supabase database credentials are missing. Fill DATABASE_URL or SUPABASE_DB_* in .env.local.");
  }
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}

export function makeClient() {
  return new pg.Client({ connectionString: connectionString(), ssl: { rejectUnauthorized: false } });
}

export function argValue(args, name, fallback = null) {
  const eq = args.find((arg) => arg.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith("--")) return args[idx + 1];
  return fallback;
}

export function hasArg(args, name) {
  return args.includes(name);
}

export function csv(value, fallback) {
  const source = value ?? fallback;
  return String(source || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function clean(value) {
  return String(value || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function looksLikePlatformGarbage(value) {
  const text = String(value || "");
  const lower = text.toLowerCase();
  if (!text.trim()) return false;
  return (
    /\\["/]/.test(text) ||
    /[{[]\s*["']?[a-z0-9_]+["']?\s*:/i.test(text) ||
    lower.includes("premiumrequiredmessage") ||
    lower.includes("backtopricing") ||
    lower.includes("generatinginbackground") ||
    lower.includes("translationbackground") ||
    lower.includes("upgrade to premium") ||
    lower.includes("start conversations") ||
    lower.includes("job alert created") ||
    lower.includes("cookie") ||
    lower.includes("sign in to") ||
    lower.includes("create an account")
  );
}

export function cleanJobText(value) {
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

export function hash(value) {
  return createHash("sha256").update(value || "").digest("hex");
}

export function normalizeText(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function parseSalary(text) {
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

export function detectAts(urls) {
  const text = urls.filter(Boolean).join(" ").toLowerCase();
  if (/greenhouse\.io|boards\.greenhouse|job-boards\.greenhouse/.test(text)) return "greenhouse";
  if (/jobs\.lever\.co|lever\.co/.test(text)) return "lever";
  if (/ashbyhq\.com|jobs\.ashby/.test(text)) return "ashby";
  if (/myworkdayjobs\.com|workdayjobs/.test(text)) return "workday";
  return "serpapi_google_jobs";
}

export function workArrangement(text) {
  const lower = String(text || "").toLowerCase();
  if (/\bhybrid\b/.test(lower)) return ["hybrid", "high"];
  if (/\bremote\b|work from home|distributed/.test(lower)) return ["remote", "high"];
  if (/onsite|on-site|in person|in-person|office based|office-based/.test(lower)) return ["onsite", "medium"];
  return ["unknown", "low"];
}

export function remoteScope(text) {
  const lower = String(text || "").toLowerCase();
  if (/remote.*(united states|u\.s\.|us only)|remote us|remote, us/.test(lower)) return "US only";
  if (/timezone|pacific|eastern|central time/.test(lower)) return "timezone constrained";
  if (/global|anywhere/.test(lower)) return "fully global";
  const states = lower.match(/\b(new york|california|texas|florida|washington|new jersey|connecticut)\b/g);
  if (states?.length) return [...new Set(states)].join(", ");
  return "unknown";
}

export function seniorityScore(title) {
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

export function seniorityLabel(score) {
  if (score >= 28) return "vp_head";
  if (score >= 22) return "director";
  if (score >= 18) return "principal";
  if (score >= 12) return "lead";
  if (score >= 10) return "senior";
  return "unknown";
}

export function qualificationSummary(title, text) {
  const cleaned = cleanJobText(text);
  if (!cleaned) return "Candidate qualifications unavailable from the available job text.";
  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 45 && sentence.length <= 320);
  const qualificationSignals = [
    "qualification",
    "qualified",
    "requirements",
    "required",
    "experience",
    "you have",
    "you bring",
    "ideal candidate",
    "candidate",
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
    if (!qualificationSignals.some((signal) => lower.includes(signal))) continue;
    chosen.push(sentence);
    if (chosen.length >= 3) break;
  }
  if (chosen.length) return chosen.join(" ");
  const seniority = seniorityLabel(seniorityScore(title));
  if (seniority !== "unknown") {
    return `The posting does not provide a crisp qualifications section. Based on the title, the candidate likely needs ${seniority.replace("_", "/")} level experience and enough functional depth to credibly own the listed scope.`;
  }
  return "Candidate qualifications are not clearly specified in the available job text.";
}

export function roleFamily(text) {
  const lower = String(text || "").toLowerCase();
  const families = [
    ["corp dev", ["corporate development", "corp dev", "m&a", "mergers", "acquisitions"]],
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

export function locationConfidence(text, arrangement) {
  const lower = String(text || "").toLowerCase();
  if (/new york|nyc|manhattan|brooklyn|remote/.test(lower) || arrangement === "remote") return "high";
  if (/hybrid|new jersey|connecticut/.test(lower)) return "medium";
  return "low";
}

export function sourceConfidence(ats, applyUrl) {
  if (["greenhouse", "lever", "ashby"].includes(ats)) return "high";
  if (ats === "workday" || applyUrl) return "medium";
  return "low";
}

export function vectorLiteral(values) {
  return `[${values.join(",")}]`;
}

export function estimateEmbeddingCost(items, tokensPerItem = 900) {
  const tokens = items * tokensPerItem;
  const cost = (tokens / 1_000_000) * 0.02;
  return { tokens, estimatedCostUsd: Number(cost.toFixed(4)) };
}

export function estimateParseCost(items, inputTokens = 2200, outputTokens = 650) {
  const inCost = (items * inputTokens / 1_000_000) * 0.15;
  const outCost = (items * outputTokens / 1_000_000) * 0.6;
  return { inputTokens: items * inputTokens, outputTokens: items * outputTokens, estimatedCostUsd: Number((inCost + outCost).toFixed(4)) };
}

export async function startRun(client, stage, source = "warm_inventory", metrics = {}) {
  const { rows } = await client.query(
    "insert into inventory_pipeline_runs (source, stage, status, metrics) values ($1, $2, 'running', $3) returning id",
    [source, stage, metrics]
  );
  return rows[0].id;
}

export async function finishRun(client, id, status, metrics = {}, error = null) {
  await client.query(
    "update inventory_pipeline_runs set status = $2, metrics = $3, error_message = $4, finished_at = now() where id = $1",
    [id, status, metrics, error]
  );
}
