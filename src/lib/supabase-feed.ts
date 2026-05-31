import { supabase } from "@/lib/supabase";

type TargetProfileInput = {
  targetCompFloor?: number | null;
  targetLocations?: string | null;
  targetSeniorityFloor?: string | null;
  workMode?: string | null;
  authorization?: string | null;
  preferredRoleFamilies?: string | null;
  excludedFunctions?: string | null;
};

export type SupabaseFeedJob = {
  id: string;
  title: string;
  company_name: string | null;
  location: string | null;
  apply_url: string | null;
  canonical_url: string | null;
  salary_text: string | null;
  salary_min: number | null;
  salary_max: number | null;
  department: string | null;
  employment_type: string | null;
  work_arrangement: string | null;
  role_family: string | null;
  plain_text_description: string | null;
  raw_html_description: string | null;
  role_summary?: string | null;
  candidate_qualifications_summary?: string | null;
  company_summary?: string | null;
  compensation_summary?: string | null;
  location_summary?: string | null;
  why_interesting?: string | null;
  possible_concerns?: string | null;
  job_vibe_check?: Record<string, unknown> | null;
  source_ats: string | null;
  feed_candidate_score: number | null;
  compensation_confidence: string | null;
  location_confidence: string | null;
  seniority_score: number | null;
  source_confidence: string | null;
  work_arrangement_confidence: string | null;
  parsed_at: string | null;
  embedded_at: string | null;
  enriched_at: string | null;
};

const defaultFamilies = [
  "strategy",
  "corp dev",
  "business operations",
  "bizops",
  "operations",
  "strategic finance",
  "chief of staff",
  "product strategy",
  "gm",
  "operator",
  "transformation",
  "platform"
];

function splitList(value?: string | null) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function normalizeTargetProfile(input: TargetProfileInput) {
  const workMode = input.workMode || "";
  let targetLocations = splitList(input.targetLocations);
  if (workMode === "remote") targetLocations = ["Remote US"];
  if (workMode === "hybrid" && targetLocations.length === 0) targetLocations = ["Hybrid NYC", "New York"];
  if (targetLocations.length === 0) targetLocations = ["NYC", "New York", "Remote US", "Hybrid NYC"];
  return {
    target_comp_floor: input.targetCompFloor || 175000,
    target_locations: targetLocations,
    target_seniority_floor: input.targetSeniorityFloor || "senior",
    work_mode: workMode || "any",
    work_authorization: input.authorization || null,
    preferred_role_families: splitList(input.preferredRoleFamilies).length ? splitList(input.preferredRoleFamilies) : defaultFamilies,
    excluded_functions: splitList(input.excludedFunctions).length
      ? splitList(input.excludedFunctions)
      : ["intern", "assistant", "coordinator", "entry level", "junior"],
    source: "user_input"
  };
}

function seniorityFloorScore(value: string) {
  return { entry: 0, mid: 5, senior: 10, lead: 15, director: 20, executive: 25 }[value] ?? 10;
}

function textIncludesAny(text: string, terms: string[]) {
  const lower = text.toLowerCase();
  return terms.some((term) => lower.includes(term.toLowerCase()));
}

function matchesProfile(job: SupabaseFeedJob, profile: ReturnType<typeof normalizeTargetProfile>) {
  const text = [job.title, job.company_name, job.location, job.role_family, job.department, job.plain_text_description]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (textIncludesAny(text, profile.excluded_functions)) return false;
  const salaryMax = job.salary_max ?? job.salary_min ?? 0;
  const compOk = salaryMax >= profile.target_comp_floor || ["high", "medium"].includes(job.compensation_confidence ?? "");
  const geoOk =
    ["high", "medium"].includes(job.location_confidence ?? "") ||
    textIncludesAny(text, profile.target_locations) ||
    (profile.work_mode === "remote" && job.work_arrangement === "remote") ||
    (profile.work_mode === "hybrid" && job.work_arrangement === "hybrid") ||
    (profile.work_mode === "onsite" && job.work_arrangement === "onsite");
  const workOk =
    !profile.work_mode ||
    profile.work_mode === "any" ||
    profile.work_mode === job.work_arrangement ||
    (profile.work_mode === "remote" && job.work_arrangement === "remote") ||
    (profile.work_mode === "hybrid" && job.work_arrangement === "hybrid");
  const seniorityOk = (job.seniority_score ?? 0) >= seniorityFloorScore(profile.target_seniority_floor);
  return compOk && geoOk && workOk && seniorityOk;
}

function diagnosticDimension(job: SupabaseFeedJob) {
  if (job.role_family) return `role_family:${job.role_family}`;
  if (job.work_arrangement && job.work_arrangement !== "unknown") return `work_arrangement:${job.work_arrangement}`;
  if ((job.seniority_score ?? 0) >= 24) return "seniority:executive_scope";
  if ((job.salary_max ?? 0) >= 200000) return "compensation:high_upside";
  return "general_fit";
}

function scoreCalibrationJob(job: SupabaseFeedJob, seenCompanies: Set<string>, seenDimensions: Set<string>) {
  const dimension = diagnosticDimension(job);
  const diversityBonus = seenCompanies.has((job.company_name ?? "").toLowerCase()) ? -12 : 8;
  const infoBonus = seenDimensions.has(dimension) ? -8 : 18;
  const trustRisk =
    100 -
    (job.feed_candidate_score ?? 50) +
    (job.compensation_confidence === "low" ? 12 : 0) +
    (job.location_confidence === "low" ? 12 : 0) +
    (job.work_arrangement_confidence === "low" ? 8 : 0);
  const fit = job.feed_candidate_score ?? 50;
  const informationGain = Math.max(0, Math.min(100, 55 + infoBonus + diversityBonus));
  const final = Math.max(0, Math.min(100, fit * 0.45 + informationGain * 0.45 - trustRisk * 0.15 + 15));
  return { dimension, fit, informationGain, trustRisk: Math.max(0, Math.min(100, trustRisk)), final };
}

export async function saveTargetProfile(profile: ReturnType<typeof normalizeTargetProfile>) {
  await supabase.from("user_target_profiles").upsert(
    {
      user_key: "default",
      profile_json: profile,
      source: "user_input",
      updated_at: new Date().toISOString()
    },
    { onConflict: "user_key" }
  );
}

export async function selectCalibrationFeed(input: TargetProfileInput, limit = 10) {
  const profile = normalizeTargetProfile(input);
  await saveTargetProfile(profile);
  const { data: reacted } = await supabase.from("job_reactions").select("job_id").eq("user_key", "default");
  const reactedIds = new Set((reacted ?? []).map((row) => row.job_id));
  const { data: latestBatch } = await supabase
    .from("calibration_batches")
    .select("id,method,methodology")
    .eq("user_key", "default")
    .eq("status", "success")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestBatch) {
    const { data: batchItems } = await supabase
      .from("calibration_batch_items")
      .select("rank,selection_mode,probed_dimensions,expected_reaction_hypothesis,reason_selected,predicted_fit_score,predicted_information_gain,predicted_trust_risk,jobs(id,title,company_name,location,apply_url,canonical_url,salary_text,salary_min,salary_max,department,employment_type,work_arrangement,role_family,plain_text_description,raw_html_description,role_summary,candidate_qualifications_summary,company_summary,compensation_summary,location_summary,why_interesting,possible_concerns,job_vibe_check,source_ats,feed_candidate_score,compensation_confidence,location_confidence,seniority_score,source_confidence,work_arrangement_confidence,parsed_at,embedded_at,enriched_at)")
      .eq("batch_id", latestBatch.id)
      .order("rank", { ascending: true })
      .limit(limit);
    const batchJobs = (batchItems ?? [])
      .map((item: any) => ({ item, job: item.jobs as SupabaseFeedJob | null }))
      .filter(({ job }) => job && !reactedIds.has(job.id))
      .map(({ item, job }) => ({
        ...job,
        predicted_fit_score: item.predicted_fit_score,
        predicted_information_gain: item.predicted_information_gain,
        predicted_trust_risk: item.predicted_trust_risk,
        final_selection_score: Math.max(
          0,
          Math.min(
            100,
            Number(item.predicted_fit_score ?? 50) * 0.45 +
              Number(item.predicted_information_gain ?? 50) * 0.45 -
              Number(item.predicted_trust_risk ?? 25) * 0.15 +
              15
          )
        ),
        selection_mode:
          item.selection_mode === "anchor" || item.selection_mode === "trust_safe_fit"
            ? "calibration_anchor"
            : item.selection_mode === "contrast"
              ? "diagnostic_contrast"
              : item.selection_mode === "exploration_probe"
                ? "horizon_expansion"
                : "uncertainty_reduction",
        calibration_test_dimension: Array.isArray(item.probed_dimensions) ? item.probed_dimensions.join(", ") : "",
        calibration_probe_type: item.selection_mode,
        calibration_pair_key: item.selection_mode === "contrast" ? JSON.stringify(item.probed_dimensions ?? []) : null,
        selection_reason: item.reason_selected,
        explanation: `${latestBatch.method} calibration batch: ${item.expected_reaction_hypothesis ?? latestBatch.methodology ?? ""}`
      }));
    if (batchJobs.length) return { profile, jobs: batchJobs };
  }
  const { data, error } = await supabase
    .from("jobs")
    .select(
      "id,title,company_name,location,apply_url,canonical_url,salary_text,salary_min,salary_max,department,employment_type,work_arrangement,role_family,plain_text_description,raw_html_description,role_summary,candidate_qualifications_summary,company_summary,compensation_summary,location_summary,why_interesting,possible_concerns,job_vibe_check,source_ats,feed_candidate_score,compensation_confidence,location_confidence,seniority_score,source_confidence,work_arrangement_confidence,parsed_at,embedded_at,enriched_at"
    )
    .eq("feed_ready", true)
    .eq("active", true)
    .order("feed_candidate_score", { ascending: false })
    .limit(300);
  if (error) throw new Error(error.message);
  const pool = ((data ?? []) as SupabaseFeedJob[]).filter((job) => !reactedIds.has(job.id)).filter((job) => matchesProfile(job, profile));
  const selected: Array<SupabaseFeedJob & Record<string, unknown>> = [];
  const seenCompanies = new Set<string>();
  const seenDimensions = new Set<string>();
  for (const job of pool) {
    const scores = scoreCalibrationJob(job, seenCompanies, seenDimensions);
    const index = selected.length;
    const mode = index < 4 ? "calibration_anchor" : seenDimensions.has(scores.dimension) ? "diagnostic_contrast" : "horizon_expansion";
    selected.push({
      ...job,
      predicted_fit_score: scores.fit,
      predicted_information_gain: scores.informationGain,
      predicted_trust_risk: scores.trustRisk,
      final_selection_score: scores.final,
      selection_mode: mode,
      calibration_test_dimension: scores.dimension,
      calibration_probe_type: mode === "calibration_anchor" ? "anchor" : mode === "diagnostic_contrast" ? "contrast" : "exploration_probe",
      calibration_pair_key: mode === "diagnostic_contrast" ? scores.dimension : null,
      selection_reason: `${mode}: testing ${scores.dimension} inside active user thresholds`,
      explanation: "Initial calibration probe selected from precomputed feed-ready Supabase inventory."
    });
    seenCompanies.add((job.company_name ?? "").toLowerCase());
    seenDimensions.add(scores.dimension);
    if (selected.length >= limit) break;
  }
  return { profile, jobs: selected };
}
