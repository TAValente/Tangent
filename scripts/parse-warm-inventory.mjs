import OpenAI from "openai";
import {
  argValue,
  clean,
  cleanJobText,
  estimateParseCost,
  finishRun,
  hasArg,
  hash,
  looksLikePlatformGarbage,
  makeClient,
  parseSalary,
  qualificationSummary,
  startRun,
  workArrangement
} from "./inventory-common.mjs";

const args = process.argv.slice(2);
const dryRun = hasArg(args, "--dry-run");
const force = hasArg(args, "--force");
const feedReadyOnly = hasArg(args, "--feed-ready") || hasArg(args, "--feed-only");
const calibrationFinalistsOnly = hasArg(args, "--calibration-finalists");
const limit = Number(argValue(args, "--limit", "200"));
const maxCost = Number(argValue(args, "--max-cost", "3"));
const model = process.env.OPENAI_MODEL || "gpt-5-nano";
const promptVersion = argValue(args, "--prompt-version", "jd_parse_v6");

const VIBE_DIMENSIONS = [
  "work_life_balance",
  "autonomy",
  "pace_intensity",
  "ambiguity",
  "strategy_vs_execution",
  "ownership_scope",
  "collaboration_load",
  "company_maturity",
  "bureaucracy_process_level",
  "career_acceleration_potential",
  "compensation_upside",
  "mission_orientation",
  "travel_expectations",
  "management_leadership_exposure",
  "technical_functional_depth",
  "attainability_seniority_signal"
];

function content(row) {
  return cleanJobText(clean([
    row.title,
    row.company_name,
    row.location,
    row.salary_text,
    row.work_arrangement,
    row.role_family,
    row.plain_text_description
  ].filter(Boolean).join("\n\n")));
}

function looksLikeBoilerplateSummary(value) {
  const text = String(value || "").toLowerCase();
  return (
    looksLikePlatformGarbage(value) ||
    text.includes("privacy notice") ||
    text.includes("personal information we collect") ||
    text.includes("your privacy choices") ||
    text.includes("equal opportunity employer") ||
    text.length > 1200
  );
}

function sentenceEvidence(text, terms) {
  const sentences = clean(text)
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 30 && sentence.length <= 260);
  return sentences.find((sentence) => terms.some((term) => sentence.toLowerCase().includes(term))) || null;
}

function heuristicVibeCheck(row, text, base = {}) {
  const lower = text.toLowerCase();
  const signal = (key, label, terms, fallback, polarity = "unclear", confidence = 35) => ({
    key,
    label,
    signal: terms.some((term) => lower.includes(term)) ? fallback : "Unclear from the posting.",
    confidence: terms.some((term) => lower.includes(term)) ? confidence : 20,
    evidence: sentenceEvidence(text, terms),
    polarity
  });
  const signals = [
    signal("work_life_balance", "Work-life balance", ["weekend", "evening", "on-call", "urgent", "fast-paced", "travel"], "Posting signals possible intensity or schedule demands.", "caution", 45),
    signal("autonomy", "Autonomy", ["own", "ownership", "autonomy", "self-starter", "independently"], "Posting signals meaningful independent ownership.", "positive", 55),
    signal("pace_intensity", "Pace / intensity", ["fast-paced", "high-growth", "rapid", "urgent", "scale"], "Posting signals a faster-moving environment.", "caution", 50),
    signal("ambiguity", "Ambiguity", ["ambiguous", "0 to 1", "build", "startup", "evolving"], "Posting signals undefined or build-from-scratch work.", "mixed", 50),
    signal("strategy_vs_execution", "Strategy vs execution", ["strategy", "roadmap", "execute", "execution", "operationalize"], "Posting mixes strategy with execution.", "mixed", 50),
    signal("ownership_scope", "Ownership scope", ["own", "lead", "accountable", "p&l", "cross-functional"], "Posting signals meaningful ownership scope.", "positive", 55),
    signal("collaboration_load", "Collaboration load", ["cross-functional", "stakeholders", "partner", "collaborate"], "Posting signals high collaboration/stakeholder load.", "mixed", 50),
    signal("company_maturity", "Company maturity", ["startup", "enterprise", "global", "scale", "high-growth"], "Posting has company maturity/stage signals.", "mixed", 45),
    signal("bureaucracy_process_level", "Bureaucracy / process", ["process", "governance", "compliance", "matrix", "enterprise"], "Posting may involve process, governance, or enterprise coordination.", "caution", 45),
    signal("career_acceleration_potential", "Career acceleration", ["executive", "leadership", "high visibility", "senior leaders", "growth"], "Posting signals leadership exposure or acceleration potential.", "positive", 50),
    signal("compensation_upside", "Compensation upside", ["equity", "bonus", "incentive", "ote", "$"], "Posting includes compensation/upside signals.", "mixed", 45),
    signal("mission_orientation", "Mission orientation", ["mission", "impact", "patients", "climate", "education", "community"], "Posting includes mission or impact language.", "positive", 45),
    signal("travel_expectations", "Travel expectations", ["travel"], "Posting mentions travel expectations.", "caution", 55),
    signal("management_leadership_exposure", "Management / leadership exposure", ["manage", "leadership", "executive", "senior leaders", "board"], "Posting signals management or senior-leadership exposure.", "mixed", 50),
    signal("technical_functional_depth", "Technical / functional depth", ["data", "analytics", "technical", "sap", "product", "finance"], "Posting signals functional or technical depth.", "mixed", 50),
    signal("attainability_seniority_signal", "Attainability / seniority", ["director", "vp", "head", "senior", "principal", "years"], "Posting includes seniority/attainability signals.", "mixed", 45)
  ];
  const strongestSignals = signals.filter((item) => item.signal !== "Unclear from the posting.").slice(0, 6);
  const fallback = {
    version: "job_vibe_check_v1",
    scope: "job_centric",
    summary: base.why_interesting || "Job-centric qualitative signals extracted from the posting.",
    strongest_signals: strongestSignals.length ? strongestSignals : signals.slice(0, 4),
    possible_concerns: base.possible_concerns ? [base.possible_concerns] : [],
    dimensions_considered: VIBE_DIMENSIONS,
    phase2_personalized_overlay: {
      status: "not_implemented",
      note: "TODO: select finite candidate-aware bullets from structured job signals and user taste/profile history."
    },
    phase3_ai_personalized_synthesis: {
      status: "not_implemented",
      note: "TODO: only generate personalized prose when user history and unit economics justify it."
    }
  };
  return fallback;
}

function heuristicParse(row) {
  const text = content(row);
  const [salaryMin, salaryMax] = parseSalary(text);
  const [arrangement, arrangementConfidence] = workArrangement(text);
  const salaryType = /\bote\b|on.?target earnings/i.test(text) ? "OTE" : /\bhourly\b|per hour/i.test(text) ? "hourly" : salaryMax ? "base" : "unknown";
  const compensationSummary = salaryMin && salaryMax
    ? `$${Math.round(salaryMin / 1000)}k-${Math.round(salaryMax / 1000)}k ${salaryType === "unknown" ? "" : salaryType}`.trim()
    : row.salary_text
      ? `Compensation unclear: ${row.salary_text}`
      : "Compensation not visible";
  return {
    role_summary: text.length > 500
      ? `${row.title} at ${row.company_name}. This role appears focused on ${row.role_family || "the listed function"} work; details should be reviewed in the full posting.`
      : `${row.title} at ${row.company_name}. Role details are limited in the available posting text.`,
    candidate_qualifications_summary: qualificationSummary(row.title, text),
    company_summary: row.company_name ? "Company summary unavailable from the available job text." : "Company summary unavailable",
    compensation_summary: compensationSummary,
    compensation_min: salaryMin,
    compensation_max: salaryMax,
    salary_type: salaryType,
    compensation_confidence: salaryMax ? "medium" : row.compensation_confidence || "low",
    location_summary: row.location || "Location not visible",
    normalized_locations: row.location ? [row.location] : [],
    work_arrangement: arrangement,
    work_arrangement_confidence: arrangementConfidence,
    remote_geo_scope: row.remote_geo_scope || "unknown",
    seniority: row.parsed_seniority || "unknown",
    function: row.role_family || null,
    ownership_level: null,
    role_scope: null,
    strategy_vs_execution: null,
    operating_vs_advisory: null,
    management_scope: null,
    technical_depth: null,
    autonomy: null,
    ambiguity: null,
    work_life_balance: null,
    why_interesting: row.role_family ? `May be useful for calibrating interest in ${row.role_family} work.` : null,
    possible_concerns: row.compensation_confidence === "low" ? "Compensation signal is weak." : null,
    trust_flags: row.compensation_confidence === "low" ? ["compensation_unclear"] : [],
    card_blurb: clean(row.plain_text_description || "").slice(0, 260),
    confidence: 45
  };
  fallback.job_vibe_check = heuristicVibeCheck(row, text, fallback);
  return fallback;
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const text = String(value || "").replace(/[$,]/g, "").trim().toLowerCase();
  const match = text.match(/^(\d{2,6})(?:\.\d+)?\s*(k|000)?$/);
  if (!match) return null;
  const num = Number(match[1]);
  const amount = match[2] === "k" || match[2] === "000" || num < 1000 ? num * 1000 : num;
  return amount >= 50000 && amount <= 1000000 ? Math.round(amount) : null;
}

function asText(value, fallback = null) {
  const text = clean(value ?? "");
  if (!text || looksLikePlatformGarbage(text) || looksLikeBoilerplateSummary(text)) return fallback;
  return text;
}

function normalizeEnrichment(row, parsedJson) {
  const base = heuristicParse(row);
  const merged = { ...base, ...parsedJson };
  merged.compensation_min = asNumber(merged.compensation_min);
  merged.compensation_max = asNumber(merged.compensation_max);
  if (merged.compensation_min && merged.compensation_max && merged.compensation_min > merged.compensation_max) {
    [merged.compensation_min, merged.compensation_max] = [merged.compensation_max, merged.compensation_min];
  }
  if (merged.compensation_max && merged.compensation_max >= 750000) {
    merged.compensation_min = null;
    merged.compensation_max = null;
    merged.compensation_summary = row.salary_text ? `Compensation unclear: ${row.salary_text}` : "Compensation not visible";
    merged.compensation_confidence = "low";
  }
  merged.role_summary = asText(merged.role_summary, base.role_summary);
  if (looksLikeBoilerplateSummary(merged.role_summary)) merged.role_summary = base.role_summary;
  if (merged.role_summary && merged.role_summary.length > 900) merged.role_summary = `${merged.role_summary.slice(0, 897).trim()}...`;
  merged.candidate_qualifications_summary = asText(
    merged.candidate_qualifications_summary,
    base.candidate_qualifications_summary
  );
  if (looksLikeBoilerplateSummary(merged.candidate_qualifications_summary)) {
    merged.candidate_qualifications_summary = base.candidate_qualifications_summary;
  }
  if (merged.candidate_qualifications_summary && merged.candidate_qualifications_summary.length > 900) {
    merged.candidate_qualifications_summary = `${merged.candidate_qualifications_summary.slice(0, 897).trim()}...`;
  }
  merged.company_summary = asText(merged.company_summary, base.company_summary);
  merged.compensation_summary = asText(merged.compensation_summary, base.compensation_summary);
  if (/\b401\s*\(?k\)?\b/i.test(merged.compensation_summary || "") && !/\$\s*\d[\d,]*(?:\s*[–-]\s*\$?\s*\d[\d,]*)/.test(merged.compensation_summary || "")) {
    merged.compensation_summary = base.compensation_summary;
    merged.compensation_min = base.compensation_min;
    merged.compensation_max = base.compensation_max;
    merged.compensation_confidence = base.compensation_confidence;
  }
  merged.location_summary = asText(merged.location_summary, base.location_summary);
  merged.work_arrangement = ["remote", "hybrid", "onsite", "unknown"].includes(merged.work_arrangement) ? merged.work_arrangement : base.work_arrangement;
  if (/\bremote\b/i.test(`${merged.location_summary || ""} ${merged.remote_geo_scope || ""}`) && !/\bhybrid\b/i.test(merged.location_summary || "")) {
    merged.work_arrangement = "remote";
    merged.work_arrangement_confidence = merged.work_arrangement_confidence || "medium";
  }
  merged.salary_type = ["base", "total comp", "hourly", "OTE", "unknown"].includes(merged.salary_type) ? merged.salary_type : base.salary_type;
  merged.why_interesting = asText(merged.why_interesting, base.why_interesting);
  merged.possible_concerns = asText(merged.possible_concerns, base.possible_concerns);
  merged.work_life_balance = asText(merged.work_life_balance, base.work_life_balance);
  merged.job_vibe_check =
    merged.job_vibe_check && typeof merged.job_vibe_check === "object" && !Array.isArray(merged.job_vibe_check)
      ? { ...heuristicVibeCheck(row, content(row), merged), ...merged.job_vibe_check, scope: "job_centric" }
      : heuristicVibeCheck(row, content(row), merged);
  merged.card_blurb = asText(merged.card_blurb, merged.role_summary?.slice(0, 260));
  if (typeof merged.confidence !== "number") {
    const text = String(merged.confidence || "").toLowerCase();
    merged.confidence = text === "high" ? 80 : text === "medium" ? 60 : text === "low" ? 35 : base.confidence;
  }
  merged.confidence = Math.max(0, Math.min(100, Number(merged.confidence || base.confidence)));
  return merged;
}

async function llmParse(row) {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const prompt = `
Parse this job description into compact JSON for Tangent, a career taste calibration app.
Return only JSON with these keys:
role_summary, candidate_qualifications_summary, company_summary, compensation_summary, compensation_min, compensation_max,
salary_type, compensation_confidence, location_summary, normalized_locations, work_arrangement,
work_arrangement_confidence, remote_geo_scope, seniority, function, role_family,
ownership_level, role_scope, strategy_vs_execution, operating_vs_advisory,
management_scope, technical_depth, autonomy, ambiguity, work_life_balance, why_interesting,
possible_concerns, job_vibe_check, trust_flags, card_blurb, confidence.

Use null when unknown. work_arrangement must be remote, hybrid, onsite, or unknown.
For role_summary, candidate_qualifications_summary, and company_summary:
- Extract the JD language that best corresponds to that section.
- Preserve the JD's exact wording as much as possible.
- You may omit irrelevant sentences, boilerplate, legal/privacy/equal-opportunity language, benefits, and unrelated chunks.
- Do not rewrite, paraphrase, polish, or summarize unless you must lightly join fragments for readability.
- Do not invent facts.
role_summary should contain the most relevant JD excerpt(s) about what the person actually does.
candidate_qualifications_summary should contain the most relevant JD excerpt(s) about required/preferred experience, skills, credentials, and seniority signals. Do not defer this. If the posting lacks qualification detail, say "Candidate qualifications unavailable from the available job text."
company_summary should contain company-only JD excerpt(s): what the company does, market/category, scale/stage, customers, or why the company matters. Do not include role responsibilities or candidate requirements. If unavailable, use "Company summary unavailable from the available job text."
compensation_summary must be user-facing. If no reliable comp exists, use "Compensation not visible". If ambiguous, say "Compensation unclear: ...".
salary_type must be base, total comp, hourly, OTE, or unknown.
why_interesting should be a short Tangent Vibe Check generated only from the available job text.
job_vibe_check must be a structured, reusable, job-centric object. Do not personalize it to a candidate.
It should not duplicate title, company, location, salary, or work arrangement. Focus on hidden qualitative opportunity signals.
Use cautious language: likely, may, signals, unclear.
Include:
{
  "version": "job_vibe_check_v1",
  "scope": "job_centric",
  "summary": "one short job-centric synthesis",
  "strongest_signals": [
    {"key": "work_life_balance | autonomy | pace_intensity | ambiguity | strategy_vs_execution | ownership_scope | collaboration_load | company_maturity | bureaucracy_process_level | career_acceleration_potential | compensation_upside | mission_orientation | travel_expectations | management_leadership_exposure | technical_functional_depth | attainability_seniority_signal", "label": "...", "signal": "...", "confidence": 0-100, "evidence": "short supporting JD excerpt or null", "polarity": "positive | caution | mixed | unclear"}
  ],
  "possible_concerns": ["..."],
  "dimensions_considered": ${JSON.stringify(VIBE_DIMENSIONS)}
}
work_life_balance should be a compact qualitative value or null based only on JD evidence.
Do not return the entire raw JD as any field; extract only the relevant chunks.

JOB:
${content(row).slice(0, 12000)}
`;
  const response = await openai.chat.completions.create({
    model,
    messages: [{ role: "user", content: prompt }],
    response_format: { type: "json_object" }
  });
  return JSON.parse(response.choices[0]?.message?.content || "{}");
}

const client = makeClient();
await client.connect();
const runId = await startRun(client, "parse", "warm_inventory", { dryRun, limit, model, promptVersion });
let parsed = 0;
let cacheHits = 0;
let errors = 0;
try {
  const where = [
    "j.active = true",
    "length(coalesce(j.plain_text_description, '')) > 500"
  ];
  if (feedReadyOnly) where.push("j.feed_ready = true");
  else where.push("j.enrichment_candidate_status = 'candidate'");
  const finalistJoin = calibrationFinalistsOnly ? "join calibration_batch_finalists cbf on cbf.job_id = j.id" : "";
  const { rows } = await client.query(
    `
      select j.*
      from jobs j
      left join job_enrichments existing_parse
        on existing_parse.job_id = j.id
       and existing_parse.content_hash = j.cleaned_content_hash
      ${finalistJoin}
      where ${where.join(" and ")}
      order by (existing_parse.id is null) desc,
               j.enrichment_candidate_score desc nulls last,
               j.feed_candidate_score desc nulls last
      limit $1
    `,
    [limit]
  );
  const candidates = [];
  for (const row of rows) {
    const contentHash = row.cleaned_content_hash || hash(content(row));
    const existing = await client.query(
      "select id from job_enrichments where job_id = $1 and content_hash = $2 and model = $3 and prompt_version = $4 limit 1",
      [row.id, contentHash, model, promptVersion]
    );
    if (existing.rowCount && !force) {
      cacheHits += 1;
      await client.query(
        `
          insert into paid_compute_runs (
            job_id, content_hash, compute_type, model, prompt_version,
            input_token_estimate, output_token_estimate, estimated_cost_usd, status,
            result_table, result_id
          )
          values ($1, $2, 'jd_parse', $3, $4, 0, 0, 0, 'skipped_cache_hit', 'job_enrichments', $5)
          on conflict (job_id, content_hash, compute_type, model, prompt_version, status) do nothing
        `,
        [row.id, contentHash, model, promptVersion, existing.rows[0].id]
      );
      continue;
    }
    candidates.push({ row, contentHash });
  }
  const estimate = estimateParseCost(candidates.length);
  if (dryRun) {
    const metrics = { dryRun, scanned: rows.length, candidates: candidates.length, cacheHits, model, promptVersion, force, ...estimate };
    await finishRun(client, runId, "dry_run", metrics);
    console.log(JSON.stringify(metrics));
    process.exit(0);
  }
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is missing. Use --dry-run or set the key explicitly.");
  if (estimate.estimatedCostUsd > maxCost) throw new Error(`Estimated parse cost $${estimate.estimatedCostUsd} exceeds --max-cost=${maxCost}.`);

  for (const item of candidates) {
    try {
      const parsedJson = process.env.OPENAI_API_KEY ? await llmParse(item.row) : heuristicParse(item.row);
      const enrichment = normalizeEnrichment(item.row, parsedJson);
      const inserted = await client.query(
        `
          insert into job_enrichments (
            job_id, content_hash, model, prompt_version, role_summary, candidate_qualifications_summary, company_summary,
            compensation_summary, location_summary, remote_policy, seniority, function,
            ownership_level, role_scope, why_interesting, possible_concerns, work_life_balance, job_vibe_check, structured_json, confidence
          )
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19, $20)
          on conflict (job_id, content_hash, model, prompt_version) do update set
            role_summary = excluded.role_summary,
            candidate_qualifications_summary = excluded.candidate_qualifications_summary,
            company_summary = excluded.company_summary,
            compensation_summary = excluded.compensation_summary,
            location_summary = excluded.location_summary,
            remote_policy = excluded.remote_policy,
            seniority = excluded.seniority,
            function = excluded.function,
            ownership_level = excluded.ownership_level,
            role_scope = excluded.role_scope,
            why_interesting = excluded.why_interesting,
            possible_concerns = excluded.possible_concerns,
            work_life_balance = excluded.work_life_balance,
            job_vibe_check = excluded.job_vibe_check,
            structured_json = excluded.structured_json,
            confidence = excluded.confidence
          returning id
        `,
        [
          item.row.id,
          item.contentHash,
          model,
          promptVersion,
          enrichment.role_summary,
          enrichment.candidate_qualifications_summary,
          enrichment.company_summary,
          enrichment.compensation_summary,
          enrichment.location_summary,
          enrichment.remote_policy || enrichment.work_arrangement,
          enrichment.seniority,
          enrichment.function || enrichment.role_family,
          enrichment.ownership_level,
          enrichment.role_scope,
          enrichment.why_interesting,
          enrichment.possible_concerns,
          enrichment.work_life_balance,
          JSON.stringify(enrichment.job_vibe_check || {}),
          enrichment,
          enrichment.confidence ?? 60
        ]
      );
      await client.query(
        `
          update jobs
          set enriched_at = now(),
              parsed_compensation_min = coalesce($2, parsed_compensation_min),
              parsed_compensation_max = coalesce($3, parsed_compensation_max),
              compensation_summary = coalesce($24, compensation_summary),
              salary_type = coalesce($25, salary_type),
              compensation_confidence = coalesce($4, compensation_confidence),
              normalized_locations = coalesce($5::jsonb, normalized_locations),
              location_summary = coalesce($26, location_summary),
              work_arrangement = coalesce($6, work_arrangement),
              work_arrangement_confidence = coalesce($7, work_arrangement_confidence),
              remote_geo_scope = coalesce($8, remote_geo_scope),
              parsed_seniority = coalesce($9, parsed_seniority),
              parsed_function = coalesce($10, parsed_function),
              role_family = coalesce($10, role_family),
              ownership_level = $11,
              role_scope = $12,
              strategy_vs_execution = $13,
              operating_vs_advisory = $14,
              management_scope = $15,
              technical_depth = $16,
              autonomy = $17,
              ambiguity = $18,
              why_interesting = $19,
              possible_concerns = $20,
              work_life_balance = $29,
              job_vibe_check = coalesce($30::jsonb, job_vibe_check),
              trust_flags = coalesce($21::jsonb, trust_flags),
              card_blurb = $22,
              role_summary = $1,
              candidate_qualifications_summary = $27,
              company_summary = $28,
              feed_ready = case
                when title is not null
                 and company_name is not null
                 and $1::text is not null
                 and $27::text is not null
                 and $28::text is not null
                 and $24::text is not null
                 and $26::text is not null
                 and source_confidence <> 'low'
                 and location_confidence <> 'low'
                then true
                else feed_ready
              end
          where id = $23
        `,
        [
          enrichment.role_summary,
          enrichment.compensation_min,
          enrichment.compensation_max,
          enrichment.compensation_confidence,
          JSON.stringify(enrichment.normalized_locations || []),
          enrichment.work_arrangement,
          enrichment.work_arrangement_confidence,
          enrichment.remote_geo_scope,
          enrichment.seniority,
          enrichment.function || enrichment.role_family,
          enrichment.ownership_level,
          enrichment.role_scope,
          enrichment.strategy_vs_execution,
          enrichment.operating_vs_advisory,
          enrichment.management_scope,
          enrichment.technical_depth,
          enrichment.autonomy,
          enrichment.ambiguity,
          enrichment.why_interesting,
          enrichment.possible_concerns,
          JSON.stringify(enrichment.trust_flags || []),
          enrichment.card_blurb,
          item.row.id,
          enrichment.compensation_summary,
          enrichment.salary_type || "unknown",
          enrichment.location_summary,
          enrichment.candidate_qualifications_summary,
          enrichment.company_summary,
          enrichment.work_life_balance,
          JSON.stringify(enrichment.job_vibe_check || {})
        ]
      );
      await client.query(
        `
          insert into paid_compute_runs (
            job_id, content_hash, compute_type, model, prompt_version,
            input_token_estimate, output_token_estimate, estimated_cost_usd,
            status, result_table, result_id
          )
          values ($1, $2, 'jd_parse', $3, $4, $5, $6, $7, 'success', 'job_enrichments', $8)
          on conflict (job_id, content_hash, compute_type, model, prompt_version, status)
          do update set result_table = excluded.result_table,
                        result_id = excluded.result_id,
                        created_at = now(),
                        error_message = null
        `,
        [item.row.id, item.contentHash, model, promptVersion, 2200, 650, estimateParseCost(1).estimatedCostUsd, inserted.rows[0].id]
      );
      parsed += 1;
    } catch (error) {
      errors += 1;
      await client.query(
        `
          insert into paid_compute_runs (
            job_id, content_hash, compute_type, model, prompt_version,
            input_token_estimate, output_token_estimate, estimated_cost_usd, status, error_message
          )
          values ($1, $2, 'jd_parse', $3, $4, $5, $6, $7, 'error', $8)
          on conflict (job_id, content_hash, compute_type, model, prompt_version, status)
          do update set error_message = excluded.error_message,
                        created_at = now()
        `,
        [item.row.id, item.contentHash, model, promptVersion, 2200, 650, estimateParseCost(1).estimatedCostUsd, error instanceof Error ? error.message : String(error)]
      );
    }
  }
  const metrics = { scanned: rows.length, candidates: candidates.length, parsed, cacheHits, errors, model, promptVersion, force, ...estimate };
  await finishRun(client, runId, errors ? "completed_with_errors" : "success", metrics);
  console.log(JSON.stringify(metrics));
} catch (error) {
  await finishRun(client, runId, "error", { parsed, cacheHits, errors }, error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await client.end();
}
