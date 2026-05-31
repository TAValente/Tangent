import OpenAI from "openai";
import { argValue, clean, estimateParseCost, finishRun, hasArg, looksLikePlatformGarbage, makeClient, startRun } from "./inventory-common.mjs";

const args = process.argv.slice(2);
const dryRun = hasArg(args, "--dry-run");
const force = hasArg(args, "--force");
const noLlm = hasArg(args, "--no-llm");
const allowIncompleteCards = hasArg(args, "--allow-incomplete-cards");
const limit = Number(argValue(args, "--limit", "10"));
const finalistLimit = Number(argValue(args, "--finalists", "50"));
const userKey = argValue(args, "--user-id", "default");
const minCandidates = Number(argValue(args, "--min-candidates", "40"));
const model = process.env.OPENAI_MODEL || "gpt-5-nano";
const promptVersion = argValue(args, "--prompt-version", "calibration_batch_v2");

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function lower(value) {
  return String(value || "").toLowerCase();
}

function targetProfile(profile) {
  return {
    target_comp_floor: Number(profile.target_comp_floor ?? 175000),
    target_locations: asArray(profile.target_locations).length ? asArray(profile.target_locations) : ["NYC", "New York", "Remote US", "Hybrid NYC"],
    work_mode: profile.work_mode || "any",
    target_seniority_floor: profile.target_seniority_floor || "senior"
  };
}

function compOk(row, profile) {
  const salary = Number(row.parsed_compensation_max ?? row.salary_max ?? row.salary_min ?? 0);
  return salary >= Number(profile.target_comp_floor ?? 0);
}

function geoOk(row, profile) {
  const text = lower([row.location, row.location_summary, row.normalized_locations, row.remote_geo_scope].join(" "));
  const targets = asArray(profile.target_locations).map(lower);
  return targets.some((target) => {
    if (!target) return false;
    if (target === "remote us") return row.work_arrangement === "remote" && /us|united states|unknown/.test(text);
    if (target === "hybrid nyc") return row.work_arrangement === "hybrid" && /new york|nyc|manhattan|brooklyn/.test(text);
    return text.includes(target) || (target === "nyc" && /new york|manhattan|brooklyn/.test(text));
  });
}

function workOk(row, profile) {
  const mode = profile.work_mode || "any";
  return mode === "any" || !mode || row.work_arrangement === mode;
}

function passesThresholds(row, profile) {
  return {
    comp_ok: compOk(row, profile),
    geography_ok: geoOk(row, profile),
    work_arrangement_ok: workOk(row, profile)
  };
}

function safeText(value, fallback = null) {
  const text = clean(value || "");
  if (!text || looksLikePlatformGarbage(text)) return fallback;
  return text;
}

function safeComp(value) {
  const text = safeText(value);
  if (!text) return null;
  if (/\$?\s*999[,\s]?000|\$?\s*999k/i.test(text)) return "Compensation unclear";
  if (/\b401\s*\(?k\)?\b/i.test(text) && !/\$\s*\d[\d,]*(?:\s*[–-]\s*\$?\s*\d[\d,]*)/.test(text)) return null;
  return text;
}

function cardFor(row) {
  return {
    job_id: row.id,
    title: row.title,
    company: row.company_name,
    compensation_summary: safeComp(row.compensation_summary) || "Compensation not visible",
    location_summary: safeText(row.location_summary || row.location, "Location not visible"),
    work_arrangement: row.work_arrangement || "unknown",
    role_summary: safeText(row.role_summary),
    candidate_qualifications_summary: safeText(row.candidate_qualifications_summary, "Candidate qualifications unavailable from the parsed posting."),
    company_summary: safeText(row.company_summary, "Company summary unavailable"),
    visible_concerns: safeText(row.possible_concerns, "No visible concerns yet"),
    vector_vibe_check: row.job_vibe_check && Object.keys(row.job_vibe_check).length ? row.job_vibe_check : row.why_interesting || "coming soon"
  };
}

function missingCardFields(row) {
  const missing = [];
  if (!safeText(row.role_summary)) missing.push("role_summary");
  if (!safeText(row.candidate_qualifications_summary)) missing.push("candidate_qualifications_summary");
  if (!safeText(row.company_summary)) missing.push("company_summary");
  if (!safeComp(row.compensation_summary)) missing.push("compensation_summary");
  if (!safeText(row.location_summary || row.location)) missing.push("location_summary");
  if (!row.work_arrangement || row.work_arrangement === "unknown") missing.push("work_arrangement");
  return missing;
}

function internalMetadata(row, profile) {
  return {
    job_id: row.id,
    threshold_check: passesThresholds(row, profile),
    data_quality: {
      comp_confidence: row.compensation_confidence,
      location_confidence: row.location_confidence,
      source_confidence: row.source_confidence
    },
    role_family: row.role_family,
    seniority: row.parsed_seniority,
    feed_candidate_score: row.feed_candidate_score
  };
}

function finalistReason(row, seenCompanies, seenFamilies, seenWork, seenBands) {
  const reasons = [];
  const company = lower(row.company_name);
  const family = row.role_family || "unknown";
  const work = row.work_arrangement || "unknown";
  const salary = Number(row.parsed_compensation_max ?? row.salary_max ?? 0);
  const band = salary >= 200000 ? "200k+" : salary >= 150000 ? "150k+" : salary >= 100000 ? "100k+" : "unknown_comp";
  if (!seenCompanies.has(company)) reasons.push("adds company diversity");
  if (!seenFamilies.has(family)) reasons.push(`adds role-family coverage: ${family}`);
  if (!seenWork.has(work)) reasons.push(`adds work-arrangement coverage: ${work}`);
  if (!seenBands.has(band)) reasons.push(`adds compensation-band coverage: ${band}`);
  if ((row.possible_concerns || row.why_interesting) && reasons.length < 3) reasons.push("has visible interpretation fields for meaningful reaction");
  return reasons.slice(0, 3).join("; ") || "high-quality eligible finalist";
}

function deterministicFinalists(rows, profile, max) {
  const selected = [];
  const rejected = [];
  const seenCompanies = new Map();
  const seenFamilies = new Set();
  const seenWork = new Set();
  const seenBands = new Set();
  const eligible = rows.filter((row) => {
    const check = passesThresholds(row, profile);
    if (!(check.comp_ok && check.geography_ok && check.work_arrangement_ok)) return false;
    return allowIncompleteCards || missingCardFields(row).length === 0;
  });
  for (const row of eligible) {
    const company = lower(row.company_name);
    const count = seenCompanies.get(company) ?? 0;
    if (count >= 2) {
      rejected.push({ job_id: row.id, reason_rejected: "Prefilter avoided overconcentration in one company." });
      continue;
    }
    const reason = finalistReason(row, seenCompanies, seenFamilies, seenWork, seenBands);
    selected.push({ row, reason });
    seenCompanies.set(company, count + 1);
    seenFamilies.add(row.role_family || "unknown");
    seenWork.add(row.work_arrangement || "unknown");
    const salary = Number(row.parsed_compensation_max ?? row.salary_max ?? 0);
    seenBands.add(salary >= 200000 ? "200k+" : salary >= 150000 ? "150k+" : salary >= 100000 ? "100k+" : "unknown_comp");
    if (selected.length >= max) break;
  }
  return { eligible, finalists: selected, prefilterRejected: rejected };
}

function deterministicBatch(finalists, count, profile) {
  const selected = [];
  const rejected = [];
  const usedFamilies = new Set();
  const usedCompanies = new Set();
  for (const { row } of finalists) {
    const family = row.role_family || "unknown";
    const company = lower(row.company_name);
    const mode = selected.length < 2 ? "anchor" : usedFamilies.has(family) ? "contrast" : selected.length >= 7 ? "boundary_test" : "polarizing_probe";
    selected.push({
      job_id: row.id,
      selection_mode: mode,
      reason_selected: `${mode}: asks whether ${family} / ${row.work_arrangement || "unknown"} work resonates inside hard thresholds.`,
      taste_question: `Do you want more roles like this ${family} opportunity, or does it reveal a boundary?`,
      probed_dimensions: [family, row.work_arrangement || "unknown", row.parsed_seniority || "seniority_unknown"],
      expected_reaction_hypothesis: `Reaction will clarify appetite for ${family}, ${row.work_arrangement || "unknown"} work, and ${row.parsed_seniority || "seniority_unknown"} scope.`,
      contrast_pair_job_id: selected.length > 2 && usedFamilies.has(family) ? selected.find((item) => item.probed_dimensions?.[0] === family)?.job_id : null,
      predicted_information_gain: Math.min(100, 62 + (usedFamilies.has(family) ? 18 : 8) + (usedCompanies.has(company) ? -8 : 4)),
      threshold_check: passesThresholds(row, profile)
    });
    usedFamilies.add(family);
    usedCompanies.add(company);
    if (selected.length >= count) break;
  }
  for (const { row } of finalists.slice(count)) {
    rejected.push({ job_id: row.id, reason_rejected: "Not selected by deterministic fallback after diversity/information mix." });
  }
  return {
    methodology_summary: "Deterministic fallback selected a mix of anchors, contrasts, polarizing probes, and boundary tests inside hard user thresholds.",
    selected_jobs: selected,
    rejected_finalists: rejected,
    batch_methodology_notes: "No LLM was used.",
    inventory_warnings: []
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("LLM did not return JSON.");
    return JSON.parse(match[0]);
  }
}

async function llmBatch(finalists, profile) {
  const cards = finalists.map(({ row }) => cardFor(row));
  const metadata = finalists.map(({ row }) => internalMetadata(row, profile));
  const prompt = `
You are designing the first calibration batch for Tangent.

The first calibration batch is not a normal recommendation set. It is a calibration experiment.

You may select between 6 and 10 jobs.

Prefer fewer jobs if additional jobs are repetitive, low-information, or weak diagnostic probes.
Each job card is one question; the user's reaction is the answer.

Use only the job-facing card facts for job claims. Internal metadata is only for confidence/quality.
Never violate hard thresholds: compensation floor, geography/location, and work arrangement.
Optimize for information gain, not obvious fit. Weird or polarizing is useful if plausible.

Reaction inputs available after each card:
- interest score
- attainability score
- verdict
- structured reason tags
- optional comment

Return strict JSON.
Select between 6 and 10 jobs.
Do not force weak or repetitive jobs just to reach 10.

{
  "methodology_summary": "...",
  "selected_jobs": [
    {
      "job_id": "...",
      "selection_mode": "anchor | contrast | polarizing_probe | boundary_test | uncertainty_reduction",
      "reason_selected": "...",
      "taste_question": "...",
      "probed_dimensions": ["..."],
      "expected_reaction_hypothesis": "...",
      "contrast_pair_job_id": null,
      "predicted_information_gain": 0,
      "threshold_check": { "comp_ok": true, "geography_ok": true, "work_arrangement_ok": true }
    }
  ],
  "rejected_finalists": [{ "job_id": "...", "reason_rejected": "..." }],
  "batch_methodology_notes": "...",
  "inventory_warnings": ["..."]
}

User target profile:
${JSON.stringify(profile, null, 2)}

User-visible job cards:
${JSON.stringify(cards, null, 2)}

Internal selector metadata, not user-visible job facts:
${JSON.stringify(metadata, null, 2)}
`;
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await openai.chat.completions.create({
    model,
    messages: [{ role: "user", content: prompt }],
    response_format: { type: "json_object" }
  });
  return parseJson(response.choices[0]?.message?.content || "{}");
}

async function mirrorOpportunity(client, row, item, batchId) {
  const normalized = {
    source: "supabase",
    jobId: row.id,
    card: {
      roleSummary: row.role_summary,
      candidateQualificationsSummary: row.candidate_qualifications_summary,
      companySummary: row.company_summary,
      compensationSummary: row.compensation_summary,
      locationSummary: row.location_summary || row.location,
      workArrangement: row.work_arrangement,
      vectorVibeCheck: row.why_interesting || "coming soon",
      possibleConcerns: row.possible_concerns,
      jobVibeCheck: row.job_vibe_check || {}
    },
    calibrationBatchId: batchId,
    selectionMode: item.selection_mode,
    tasteQuestion: item.taste_question,
    probedDimensions: item.probed_dimensions,
    expectedReactionHypothesis: item.expected_reaction_hypothesis,
    contrastPairJobId: item.contrast_pair_job_id,
    predictedInformationGain: item.predicted_information_gain,
    thresholdCheck: item.threshold_check
  };
  const result = await client.query(
    `
      insert into opportunities (
        title, company, source_url, raw_description, summary, recommended_action,
        recommendation_reasoning, external_source, external_id, location, salary, category, job_type,
        role_summary, candidate_qualifications_summary, company_summary, compensation_summary, location_summary, work_arrangement,
        vector_vibe_check, possible_concerns, job_vibe_check, normalized
      )
      values ($1,$2,$3,$4,$5,'unreviewed',$6,'supabase_jobs',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21)
      on conflict (external_source, external_id) do update set
        title = excluded.title,
        company = excluded.company,
        source_url = excluded.source_url,
      raw_description = excluded.raw_description,
      summary = excluded.summary,
      recommendation_reasoning = excluded.recommendation_reasoning,
      location = excluded.location,
      salary = excluded.salary,
      category = excluded.category,
      job_type = excluded.job_type,
      role_summary = excluded.role_summary,
      candidate_qualifications_summary = excluded.candidate_qualifications_summary,
      company_summary = excluded.company_summary,
      compensation_summary = excluded.compensation_summary,
      location_summary = excluded.location_summary,
      work_arrangement = excluded.work_arrangement,
      vector_vibe_check = excluded.vector_vibe_check,
      possible_concerns = excluded.possible_concerns,
      job_vibe_check = excluded.job_vibe_check,
      normalized = excluded.normalized
      returning id
    `,
    [
      row.title,
      row.company_name,
      row.canonical_url || row.apply_url,
      row.plain_text_description || row.card_blurb || row.title,
      row.card_blurb || row.role_summary || String(row.plain_text_description || "").slice(0, 280),
      item.reason_selected,
      row.id,
      row.location_summary || row.location,
      row.compensation_summary || row.salary_text,
      row.role_family,
      [row.employment_type, row.work_arrangement].filter(Boolean).join(", ") || null,
      row.role_summary,
      row.candidate_qualifications_summary,
      row.company_summary,
      row.compensation_summary,
      row.location_summary || row.location,
      row.work_arrangement,
      row.why_interesting || "coming soon",
      row.possible_concerns,
      JSON.stringify(row.job_vibe_check || {}),
      normalized
    ]
  );
  return result.rows[0].id;
}

const client = makeClient();
await client.connect();
const runId = await startRun(client, "calibration_batch", "warm_inventory", { dryRun, force, noLlm, allowIncompleteCards, limit, finalistLimit, userKey, model, promptVersion });
try {
  const { rows: profiles } = await client.query("select profile_json from user_target_profiles where user_key = $1 limit 1", [userKey]);
  const profile = targetProfile(profiles[0]?.profile_json || {});
  if (!force) {
    const existing = await client.query("select id from calibration_batches where user_key = $1 and status = 'success' order by created_at desc limit 1", [userKey]);
    if (existing.rowCount && !dryRun) {
      throw new Error(`Calibration batch already exists (${existing.rows[0].id}). Use --force to create another.`);
    }
  }
  const { rows } = await client.query(
    `
      select j.*,
             coalesce(j.role_summary, je.role_summary) as role_summary,
             coalesce(j.candidate_qualifications_summary, je.candidate_qualifications_summary, je.structured_json->>'candidate_qualifications_summary') as candidate_qualifications_summary,
             coalesce(j.company_summary, je.company_summary) as company_summary,
             coalesce(j.compensation_summary, je.compensation_summary) as compensation_summary,
             coalesce(j.location_summary, je.location_summary) as location_summary,
             coalesce(j.job_vibe_check, je.job_vibe_check, '{}'::jsonb) as job_vibe_check
      from jobs j
      left join lateral (
        select *
        from job_enrichments e
        where e.job_id = j.id
        order by
          case when e.role_summary is not null and e.company_summary is not null and e.compensation_summary is not null then 0 else 1 end,
          e.created_at desc
        limit 1
      ) je on true
      where j.active = true
        and j.feed_ready = true
      order by j.feed_candidate_score desc nulls last, j.enriched_at desc nulls last
      limit 1000
    `
  );
  const { eligible, finalists, prefilterRejected } = deterministicFinalists(rows, profile, Math.max(40, Math.min(60, finalistLimit)));
  const estimate = estimateParseCost(finalists.length, 450, 900);
  const warning = eligible.length < minCandidates ? [`Only ${eligible.length} eligible feed-ready jobs matched hard thresholds; need at least ${minCandidates}.`] : [];

  if (dryRun) {
    const metrics = {
      dryRun,
      profile,
      eligibleCount: eligible.length,
      finalistCount: finalists.length,
      selectedWouldBe: Math.min(limit, finalists.length),
      estimatedInputTokens: estimate.inputTokens,
      estimatedOutputTokens: estimate.outputTokens,
      estimatedCostUsd: estimate.estimatedCostUsd,
      wouldCallLlm: false,
      warnings: warning
    };
    await finishRun(client, runId, eligible.length < minCandidates ? "insufficient_inventory" : "dry_run", metrics);
    console.log(JSON.stringify(metrics));
    process.exit(0);
  }

  if (eligible.length < minCandidates) {
    const batch = await client.query(
      `
        insert into calibration_batches (
          user_key, target_profile, method, model, prompt_version, methodology, methodology_summary,
          candidate_count, eligible_count, finalist_count, selected_count, rejected_finalists,
          inventory_warnings, estimated_input_tokens, estimated_output_tokens, estimated_cost_usd,
          hard_thresholds_respected, status
        )
        values ($1,$2,'insufficient_inventory',null,$3,$4,$4,$5,$6,$7,0,$8,$9,$10,$11,$12,true,'insufficient_inventory')
        returning id
      `,
      [
        userKey,
        profile,
        promptVersion,
        "Insufficient inventory: no LLM call made because hard-threshold eligible inventory is too small.",
        rows.length,
        eligible.length,
        finalists.length,
        JSON.stringify(prefilterRejected),
        JSON.stringify(warning),
        estimate.inputTokens,
        estimate.outputTokens,
        estimate.estimatedCostUsd
      ]
    );
    let rank = 1;
    for (const { row, reason } of finalists) {
      await client.query(
        "insert into calibration_batch_finalists (batch_id, user_key, job_id, rank, finalist_reason, finalist_metadata) values ($1,$2,$3,$4,$5,$6)",
        [batch.rows[0].id, userKey, row.id, rank++, reason, { card: cardFor(row), internal: internalMetadata(row, profile), missingCardFields: missingCardFields(row) }]
      );
    }
    const metrics = { status: "insufficient_inventory", batchId: batch.rows[0].id, eligibleCount: eligible.length, finalistCount: finalists.length, warnings: warning };
    await finishRun(client, runId, "insufficient_inventory", metrics);
    console.log(JSON.stringify(metrics));
    process.exit(0);
  }

  if (!noLlm && !process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is missing. Use --no-llm for deterministic fallback.");
  const llmResult = noLlm ? deterministicBatch(finalists, limit, profile) : await llmBatch(finalists, profile);
  const selected = Array.isArray(llmResult.selected_jobs) ? llmResult.selected_jobs.slice(0, limit) : [];
  if (selected.length < 5) {
  throw new Error(`Calibration output selected ${selected.length}; minimum is 5.`);
}

const underSelected = selected.length < limit;

if (underSelected) {
  llmResult.inventory_warnings = [
    ...(llmResult.inventory_warnings || []),
    `LLM selected ${selected.length} jobs instead of ${limit}; accepting smaller calibration batch.`
  ];
}
  const byId = new Map(finalists.map(({ row }) => [row.id, row]));
  const validated = selected.filter((item) => {
    const row = byId.get(item.job_id);
    if (!row) return false;
    const check = passesThresholds(row, profile);
    item.threshold_check = check;
    return check.comp_ok && check.geography_ok && check.work_arrangement_ok;
  });
  if (validated.length !== selected.length) throw new Error("Calibration output included a job that failed hard thresholds.");

  const batch = await client.query(
    `
      insert into calibration_batches (
        user_key, target_profile, method, model, prompt_version, methodology, methodology_summary,
        batch_methodology_notes, candidate_count, eligible_count, finalist_count, selected_count,
        rejected_finalists, inventory_warnings, estimated_input_tokens, estimated_output_tokens,
        estimated_cost_usd, hard_thresholds_respected, status
      )
      values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,true,'success')
      returning id
    `,
    [
      userKey,
      profile,
      noLlm ? "deterministic" : "llm",
      noLlm ? null : model,
      promptVersion,
      llmResult.methodology_summary || "Calibration experiment generated.",
      llmResult.batch_methodology_notes || null,
      rows.length,
      eligible.length,
      finalists.length,
      validated.length,
      JSON.stringify(llmResult.rejected_finalists || []),
      JSON.stringify(llmResult.inventory_warnings || []),
      estimate.inputTokens,
      estimate.outputTokens,
      estimate.estimatedCostUsd
    ]
  );
  const batchId = batch.rows[0].id;
  let rank = 1;
  for (const { row, reason } of finalists) {
    const selectedItem = validated.find((item) => item.job_id === row.id);
    await client.query(
      `
        insert into calibration_batch_finalists (
          batch_id, user_key, job_id, rank, finalist_reason, finalist_metadata, selected, rejection_reason
        )
        values ($1,$2,$3,$4,$5,$6,$7,$8)
      `,
      [
        batchId,
        userKey,
        row.id,
        rank,
        reason,
        { card: cardFor(row), internal: internalMetadata(row, profile), missingCardFields: missingCardFields(row) },
        Boolean(selectedItem),
        selectedItem ? null : (llmResult.rejected_finalists || []).find((reject) => reject.job_id === row.id)?.reason_rejected || null
      ]
    );
    rank += 1;
  }

  let itemRank = 1;
  for (const item of validated) {
    const row = byId.get(item.job_id);
    const opportunityId = await mirrorOpportunity(client, row, item, batchId);
    const eventMode = {
      anchor: "calibration_anchor",
      contrast: "diagnostic_contrast",
      polarizing_probe: "horizon_expansion",
      boundary_test: "uncertainty_reduction",
      uncertainty_reduction: "uncertainty_reduction"
    }[item.selection_mode] || "calibration_anchor";
    const event = await client.query(
      `
        insert into recommendation_events (
          user_key, job_id, opportunity_id, selection_reason, selection_mode,
          predicted_fit_score, predicted_information_gain, predicted_trust_risk,
          final_selection_score, explanation, calibration_test_dimension,
          calibration_probe_type, calibration_pair_key
        )
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        returning id
      `,
      [
        userKey,
        item.job_id,
        opportunityId,
        item.reason_selected,
        eventMode,
        null,
        item.predicted_information_gain,
        null,
        item.predicted_information_gain,
        item.taste_question,
        JSON.stringify(item.probed_dimensions || []),
        item.selection_mode,
        item.contrast_pair_job_id || null
      ]
    );
    await client.query(
      `
        insert into calibration_batch_items (
          batch_id, job_id, recommendation_event_id, rank, selection_mode,
          probed_dimensions, expected_reaction_hypothesis, reason_selected,
          predicted_information_gain, predicted_trust_risk, taste_question,
          contrast_pair_job_id, threshold_check
        )
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,null,$10,$11,$12)
      `,
      [
        batchId,
        item.job_id,
        event.rows[0].id,
        itemRank,
        item.selection_mode,
        JSON.stringify(item.probed_dimensions || []),
        item.expected_reaction_hypothesis,
        item.reason_selected,
        item.predicted_information_gain,
        item.taste_question,
        item.contrast_pair_job_id || null,
        JSON.stringify(item.threshold_check)
      ]
    );
    itemRank += 1;
  }
  const metrics = { batchId, eligibleCount: eligible.length, finalistCount: finalists.length, selectedCount: validated.length, method: noLlm ? "deterministic" : "llm" };
  await finishRun(client, runId, "success", metrics);
  console.log(JSON.stringify(metrics));
} catch (error) {
  await finishRun(client, runId, "error", {}, error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await client.end();
}
