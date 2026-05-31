import { redirect } from "next/navigation";
import Script from "next/script";
import { supabase } from "@/lib/supabase";
import { rateJob } from "@/lib/job-rating";
import {
  createEmbedding,
  embeddingModel,
  hashContent,
  opportunityEmbeddingText
} from "@/lib/embeddings";
import { recordVectorAppReaction } from "@/lib/vector-ingest-bridge";

export const dynamic = "force-dynamic";

type Opportunity = {
  id: string;
  created_at?: string;
  published_at?: string | null;
  title: string;
  company: string | null;
  source_url: string | null;
  raw_description: string;
  summary: string | null;
  location: string | null;
  salary: string | null;
  category: string | null;
  job_type: string | null;
  role_summary?: string | null;
  candidate_qualifications_summary?: string | null;
  company_summary?: string | null;
  compensation_summary?: string | null;
  location_summary?: string | null;
  work_arrangement?: string | null;
  vector_vibe_check?: string | null;
  possible_concerns?: string | null;
  job_vibe_check?: AnyJson | null;
  last_reaction: string | null;
  last_reaction_comment: string | null;
  last_reacted_at: string | null;
  normalized?: { localJobId?: number; card?: Record<string, string | null | undefined> & { jobVibeCheck?: AnyJson } } | null;
  external_source?: string | null;
};

type AnyJson = string | number | boolean | null | AnyJson[] | { [key: string]: AnyJson };

type ReactionInterpretation = {
  id: string;
  opportunity_id: string;
  reaction: string;
  comment: string | null;
  positive_signals: string[];
  negative_signals: string[];
  open_questions: string[];
  inferred_summary: string;
  confidence: number;
  provider: string;
};

type JobRating = {
  opportunity_id: string;
  provider: string;
  suggested_action: string;
  confidence: number;
  reasoning: string;
  positive_signals: string[];
  negative_signals: string[];
  questions_to_check: string[];
};

type InterpretationCorrection = {
  id: string;
  interpretation_id: string;
  opportunity_id: string;
  correction: string;
  note: string | null;
  created_at: string;
};

type RatingCalibration = {
  opportunity_id: string;
  suggested_action: string;
  actual_reaction: string;
  calibration: string;
  provider: string | null;
  rating_confidence: number | null;
  updated_at: string;
};

type TasteMemory = {
  id: string;
  signal: string;
  direction: string;
  evidence_count: number;
  confidence: number;
};

type TasteMemoryForRating = {
  signal: string;
  direction: string;
  confidence: number;
  evidence_count: number;
};

type JobPull = {
  id: string;
  created_at: string;
  role_targets: string[];
  location: string | null;
  salary_min: number | null;
  work_mode: string;
  include_industries: string[];
  exclude_terms: string[];
  note: string | null;
  imported_count: number;
  rejected_count: number;
};

type AtsIngestionRun = {
  id: string;
  created_at: string;
  query: string | null;
  location: string | null;
  metrics: {
    discoveredCandidatesCount?: number;
    matchedCompanyCount?: number;
    hydrateableJobsCount?: number;
    skippedUnsupportedCompany?: number;
    skippedAtsFetchFailed?: number;
    skippedTitleMatchFailed?: number;
    averageJdCharacterCount?: number;
    percentWithFullDescription?: number;
    medianFetchTimeMs?: number;
  };
};

const reactions = [
  { value: "skip", label: "Skip", tone: "red" },
  { value: "save", label: "Save", tone: "yellow" },
  { value: "pursue_now", label: "Pursue now", tone: "green" }
];

const interestOptions = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" }
];

const attainabilityOptions = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" }
];

const reactionTagOptions = [
  { value: "high_ownership", label: "High ownership", sentiment: "positive" },
  { value: "strategic_scope", label: "Strategic scope", sentiment: "positive" },
  { value: "operating_role", label: "Operating role", sentiment: "positive" },
  { value: "strong_upside", label: "Strong upside", sentiment: "positive" },
  { value: "credible_next_step", label: "Credible next step", sentiment: "positive" },
  { value: "aspirational_but_interesting", label: "Aspirational", sentiment: "positive" },
  { value: "too_corporate", label: "Too corporate", sentiment: "negative" },
  { value: "too_advisory", label: "Too advisory", sentiment: "negative" },
  { value: "too_execution_heavy", label: "Too execution-heavy", sentiment: "negative" },
  { value: "not_attainable", label: "Not attainable", sentiment: "negative" },
  { value: "bad_location", label: "Bad location", sentiment: "negative" },
  { value: "comp_unclear", label: "Comp issue", sentiment: "negative" },
  { value: "low_trust_listing", label: "Low trust", sentiment: "negative" },
  { value: "boring", label: "Boring", sentiment: "negative" }
];

const reactionTagGroups = [
  {
    label: "Role",
    tags: [
      "high_ownership",
      "strategic_scope",
      "operating_role",
      "too_advisory",
      "too_execution_heavy",
      "too_ambiguous",
      "too_specialized",
      "low_ownership",
      "boring"
    ]
  },
  {
    label: "Company",
    tags: ["exciting_mission", "too_corporate", "weak_mission_fit"]
  },
  {
    label: "Stats / Fit",
    tags: ["strong_upside", "credible_next_step", "aspirational_but_interesting", "not_attainable", "bad_location"]
  }
];

const tagLabels = new Map(reactionTagOptions.map((tag) => [tag.value, tag.label]));
const tagsByValue = new Map(reactionTagOptions.map((tag) => [tag.value, tag]));
const validReactionTags = new Set(reactionTagOptions.map((tag) => tag.value));

const geographyOptions = [
  { value: "", label: "No preference" },
  { value: "Remote, United States", label: "Remote, United States" },
  { value: "New York, NY", label: "New York, NY" },
  { value: "San Francisco Bay Area, CA", label: "San Francisco Bay Area, CA" },
  { value: "Seattle, WA", label: "Seattle, WA" },
  { value: "Los Angeles, CA", label: "Los Angeles, CA" },
  { value: "Austin, TX", label: "Austin, TX" },
  { value: "Boston, MA", label: "Boston, MA" },
  { value: "Chicago, IL", label: "Chicago, IL" }
];

const compensationOptions = [
  { value: "", label: "No preference" },
  { value: "100000", label: "$100,000+" },
  { value: "125000", label: "$125,000+" },
  { value: "150000", label: "$150,000+" },
  { value: "175000", label: "$175,000+" },
  { value: "200000", label: "$200,000+" },
  { value: "250000", label: "$250,000+" }
];

const correctionOptions = [
  { value: "accurate", label: "Accurate" },
  { value: "too_strong", label: "Too strong" },
  { value: "missing_signal", label: "Missing signal" },
  { value: "wrong", label: "Wrong" }
];

const actionRank: Record<string, number> = {
  skip: 0,
  maybe: 1,
  save: 3,
  cold_apply: 2,
  investigate: 3,
  network_in: 4,
  pursue_hard: 5,
  pursue_now: 5
};

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

function salary(job: {
  salary_min?: number;
  salary_max?: number;
}) {
  if (typeof job.salary_min === "number" && typeof job.salary_max === "number") {
    return `$${Math.round(job.salary_min).toLocaleString()} - $${Math.round(job.salary_max).toLocaleString()}`;
  }
  if (typeof job.salary_min === "number") return `From $${Math.round(job.salary_min).toLocaleString()}`;
  if (typeof job.salary_max === "number") return `Up to $${Math.round(job.salary_max).toLocaleString()}`;
  return null;
}

function listFromForm(value: FormDataEntryValue | null) {
  return String(value ?? "")
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function matchesAny(text: string, terms: string[]) {
  const haystack = text.toLowerCase();
  return terms.some((term) => haystack.includes(term.toLowerCase()));
}

function reactionModelFor(value: string, interest?: string | null, attainability?: string | null) {
  return {
    interest: interest || (value === "skip" ? "low" : "medium"),
    attainability: attainability || (value === "skip" ? "medium" : "medium"),
    verdict: value === "pursue_now" || value === "pursue_hard" ? "pursue_immediately" : value
  };
}

function numericReactionScore(value?: string | null) {
  if (value === "high") return 85;
  if (value === "medium") return 55;
  if (value === "low") return 20;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 50;
}

function substrateVerdict(value: string) {
  if (value === "pursue_now" || value === "pursue_hard") return "pursue";
  if (value === "save") return "save";
  if (value === "skip") return "skip";
  return "unsure";
}

function decodeHtml(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function htmlToText(value?: string | null) {
  return decodeHtml(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function vectorLiteral(values: number[]) {
  return `[${values.join(",")}]`;
}

async function resetTable(table: string, column: string) {
  const { error } = await supabase.from(table).delete().not(column, "is", null);
  if (error) throw new Error(`Could not reset ${table}: ${error.message}`);
}

async function resetOpportunityUserState() {
  const { error } = await supabase
    .from("opportunities")
    .update({
      last_reaction: null,
      last_reaction_comment: null,
      last_reacted_at: null
    })
    .not("id", "is", null);
  if (error) throw new Error(`Could not reset opportunity user state: ${error.message}`);
}

async function resetVectorDatabase() {
  "use server";

  // Reset only user state. Do not delete acquired jobs, embeddings, ratings,
  // hydrated ATS data, pull history, or raw ingestion/cache tables.
  const userStateTables: Array<[string, string]> = [
    ["interpretation_corrections", "id"],
    ["reaction_interpretation_embeddings", "interpretation_id"],
    ["reaction_interpretations", "id"],
    ["rating_calibrations", "opportunity_id"],
    ["opportunity_events", "id"],
    ["taste_memory", "id"],
    ["taste_hypotheses", "id"]
  ];

  try {
    for (const [table, column] of userStateTables) {
      await resetTable(table, column);
    }
    await resetOpportunityUserState();
  } catch (error) {
    console.error(error);
    redirect("/?status=admin_reset_failed");
  }

  redirect("/?status=admin_reset_done");
}

async function embedOpportunity(opportunity: {
  id: string;
  title?: string | null;
  company?: string | null;
  location?: string | null;
  salary?: string | null;
  category?: string | null;
  job_type?: string | null;
  raw_description?: string | null;
}) {
  if (!process.env.OPENAI_API_KEY) return;

  const content = opportunityEmbeddingText({
    title: opportunity.title,
    company: opportunity.company,
    location: opportunity.location,
    salary: opportunity.salary,
    category: opportunity.category,
    jobType: opportunity.job_type,
    description: opportunity.raw_description
  });
  const contentHash = hashContent(content);
  const embedding = await createEmbedding(content);

  await supabase.from("opportunity_embeddings").upsert({
    opportunity_id: opportunity.id,
    model: embeddingModel,
    content_hash: contentHash,
    embedding: vectorLiteral(embedding),
    updated_at: new Date().toISOString()
  });
}

async function latestTasteMemory(limit = 20) {
  const { data } = await supabase
    .from("taste_memory")
    .select("signal, direction, confidence, evidence_count")
    .eq("status", "active")
    .order("confidence", { ascending: false })
    .limit(limit);

  return (data ?? []) as TasteMemoryForRating[];
}

async function upsertJobRating(opportunity: Opportunity, tasteMemory: TasteMemoryForRating[]) {
  const rating = await rateJob({
    title: opportunity.title,
    company: opportunity.company,
    location: opportunity.location,
    salary: null,
    category: opportunity.category,
    jobType: opportunity.job_type,
    description: opportunity.raw_description,
    tasteMemory
  });

  await supabase.from("job_ratings").upsert({
    opportunity_id: opportunity.id,
    provider: rating.provider,
    suggested_action: rating.suggestedAction,
    confidence: rating.confidence,
    reasoning: rating.reasoning,
    positive_signals: rating.positiveSignals,
    negative_signals: rating.negativeSignals,
    questions_to_check: rating.questionsToCheck,
    updated_at: new Date().toISOString()
  });
}

async function nextPrioritizedOpportunityId(reactedOpportunityId: string) {
  const { data: openOpportunities } = await supabase
    .from("opportunities")
    .select("id, created_at")
    .is("last_reaction", null)
    .neq("id", reactedOpportunityId)
    .order("created_at", { ascending: false })
    .limit(20);
  const ids = (openOpportunities ?? []).map((opportunity) => opportunity.id);
  if (ids.length === 0) return null;

  const { data: ratings } = await supabase
    .from("job_ratings")
    .select("opportunity_id, suggested_action, confidence")
    .in("opportunity_id", ids);
  const ratingByOpportunity = new Map((ratings ?? []).map((rating) => [rating.opportunity_id, rating]));

  return [...(openOpportunities ?? [])]
    .sort((a, b) => {
      const aRating = ratingByOpportunity.get(a.id);
      const bRating = ratingByOpportunity.get(b.id);
      const aScore = queueScore(aRating?.suggested_action, aRating?.confidence);
      const bScore = queueScore(bRating?.suggested_action, bRating?.confidence);
      return bScore - aScore || String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""));
    })[0]?.id ?? null;
}

async function importJobs(formData: FormData) {
  "use server";

  const roleTargets = listFromForm(formData.get("roleTargets"));
  const queries = roleTargets.length > 0 ? roleTargets : listFromForm(formData.get("query"));
  const locationInput = String(formData.get("location") ?? "").trim();
  const location = locationInput || (process.env.SIGNAL_DEFAULT_LOCATION ?? "").trim();
  const page = Math.max(Number(formData.get("page") ?? 1), 1);
  const limit = Math.min(Math.max(Number(formData.get("limit") ?? 10), 1), 30);
  const salaryMinInput = String(formData.get("salaryMin") ?? "").trim();
  const salaryMin = salaryMinInput || (process.env.SIGNAL_DEFAULT_SALARY_MIN ?? "").trim();
  const workMode = String(formData.get("workMode") ?? "any");
  const includeIndustries = listFromForm(formData.get("includeIndustries"));
  const excludeTerms = listFromForm(formData.get("excludeTerms"));
  const pullNote = String(formData.get("pullNote") ?? "").trim();
  const greenhouseBoards = listFromForm(formData.get("greenhouseBoards"));
  const source = greenhouseBoards.length > 0 ? "greenhouse" : "adzuna";
  const country = process.env.ADZUNA_COUNTRY || "us";

  if (queries.length === 0 && greenhouseBoards.length === 0) redirect("/?status=pull_missing_targets");

  const { data: pull } = await supabase.from("job_pulls").insert({
    source,
    role_targets: queries,
    location: location || null,
    salary_min: salaryMin ? Number(salaryMin) : null,
    work_mode: workMode,
    include_industries: includeIndustries,
    exclude_terms: excludeTerms,
    note: pullNote || null,
    page,
    limit_per_target: limit,
    criteria: {
      country,
      source,
      greenhouseBoards,
      roleTargets: queries,
      location: location || null,
      salaryMin: salaryMin || null,
      workMode,
      includeIndustries,
      excludeTerms,
      note: pullNote || null
    }
  }).select("id").single();

  if (!pull?.id) redirect("/?status=pull_failed");

  const allJobs: Array<{
    id?: string;
    title?: string;
    company?: { display_name?: string };
    location?: { display_name?: string; area?: string[] };
    redirect_url?: string;
    description?: string;
    category?: { label?: string; tag?: string };
    contract_time?: string;
    contract_type?: string;
    salary_min?: number;
    salary_max?: number;
    created?: string;
    target?: string;
    greenhouse_board?: string;
    greenhouse_departments?: Array<{ name?: string }>;
    greenhouse_offices?: Array<{ name?: string; location?: string }>;
    greenhouse_content?: string;
    greenhouse_absolute_url?: string;
    greenhouse_updated_at?: string;
  }> = [];

  if (greenhouseBoards.length > 0) {
    for (const board of greenhouseBoards) {
      const response = await fetch(
        `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs?content=true`,
        {
          headers: { Accept: "application/json" },
          cache: "no-store"
        }
      );

      if (!response.ok) continue;

      const payload = (await response.json()) as {
        jobs?: Array<{
          id?: number;
          title?: string;
          location?: { name?: string };
          absolute_url?: string;
          content?: string;
          updated_at?: string;
          departments?: Array<{ name?: string }>;
          offices?: Array<{ name?: string; location?: string }>;
          metadata?: unknown;
        }>;
      };

      allJobs.push(
        ...((payload.jobs ?? []).map((job) => ({
          id: job.id ? String(job.id) : undefined,
          title: job.title,
          company: { display_name: board },
          location: { display_name: job.location?.name },
          redirect_url: job.absolute_url,
          description: htmlToText(job.content),
          category: { label: job.departments?.map((department) => department.name).filter(Boolean).join(", ") },
          created: job.updated_at,
          target: board,
          greenhouse_board: board,
          greenhouse_departments: job.departments,
          greenhouse_offices: job.offices,
          greenhouse_content: job.content,
          greenhouse_absolute_url: job.absolute_url,
          greenhouse_updated_at: job.updated_at
        })))
      );
    }
  } else {
    for (const query of queries) {
      const params = new URLSearchParams({
        app_id: env("ADZUNA_APP_ID"),
        app_key: env("ADZUNA_APP_KEY"),
        results_per_page: String(limit),
        "content-type": "application/json"
      });

      params.set("what", query);
      if (location) params.set("where", location);
      if (salaryMin) params.set("salary_min", salaryMin);

      const response = await fetch(`https://api.adzuna.com/v1/api/jobs/${country}/search/${page}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        cache: "no-store"
      });

      if (!response.ok) continue;

      const payload = (await response.json()) as {
        results?: Array<{
          id?: string;
          title?: string;
          company?: { display_name?: string };
          location?: { display_name?: string; area?: string[] };
          redirect_url?: string;
          description?: string;
          category?: { label?: string; tag?: string };
          contract_time?: string;
          contract_type?: string;
          salary_min?: number;
          salary_max?: number;
          created?: string;
        }>;
      };

      allJobs.push(...((payload.results ?? []).map((job) => ({ ...job, target: query }))));
    }
  }

  let rejectedCount = 0;
  const seen = new Set<string>();
  const rows = allJobs.flatMap((job) => {
    const sourceUrl = job.redirect_url || null;
    const externalId = job.id || sourceUrl || `${job.company?.display_name}-${job.title}`;
    const externalSource = job.greenhouse_board ? `greenhouse:${job.greenhouse_board}` : "adzuna";
    const text = [
      job.title,
      job.company?.display_name,
      job.description,
      job.category?.label,
      job.category?.tag,
      job.location?.display_name,
      job.contract_time,
      job.contract_type
    ].filter(Boolean).join(" ");
    const dedupeKey = `${externalSource}::${externalId}`;
    const industryText = [job.category?.label, job.category?.tag, job.description].filter(Boolean).join(" ");

    if (!sourceUrl || seen.has(dedupeKey)) {
      rejectedCount += 1;
      return [];
    }
    seen.add(dedupeKey);

    if (excludeTerms.length > 0 && matchesAny(text, excludeTerms)) {
      rejectedCount += 1;
      return [];
    }
    if (includeIndustries.length > 0 && !matchesAny(industryText, includeIndustries)) {
      rejectedCount += 1;
      return [];
    }
    if (workMode === "remote" && !matchesAny(text, ["remote"])) {
      rejectedCount += 1;
      return [];
    }
    if (workMode === "hybrid" && !matchesAny(text, ["hybrid", "remote"])) {
      rejectedCount += 1;
      return [];
    }

    return [{
      title: job.title || "Untitled role",
      company: job.company?.display_name || null,
      source_url: sourceUrl,
      raw_description: job.description || "No description provided.",
      summary: (job.description || "No description provided.").slice(0, 280),
      recommended_action: "unreviewed",
      recommendation_reasoning: "Imported by Tangent for feed reaction.",
      external_source: externalSource,
      external_id: externalId,
      location: job.location?.display_name || job.location?.area?.join(", ") || null,
      salary: salary(job),
      category: job.category?.label || job.category?.tag || null,
      job_type: [job.contract_time, job.contract_type].filter(Boolean).join(", ") || null,
      published_at: job.created || null,
      normalized: {
        source: job.greenhouse_board ? "greenhouse" : "adzuna",
        pullId: pull.id,
        matchedTarget: job.target ?? null,
        boardToken: job.greenhouse_board ?? null,
        departments: job.greenhouse_departments ?? null,
        offices: job.greenhouse_offices ?? null,
        sourceContentHtml: job.greenhouse_content ?? null,
        sourceUpdatedAt: job.greenhouse_updated_at ?? null,
        category: job.category ?? null,
        contractTime: job.contract_time ?? null,
        contractType: job.contract_type ?? null,
        salaryMin: job.salary_min ?? null,
        salaryMax: job.salary_max ?? null,
        location: job.location ?? null
      }
    }];
  });

  if (rows.length > 0) {
    await supabase.from("opportunities").upsert(rows, {
      onConflict: "external_source,external_id",
      ignoreDuplicates: true
    });

    try {
      const externalSources = [...new Set(rows.map((row) => row.external_source))];
      let importedOpportunities: Opportunity[] = [];
      for (const externalSource of externalSources) {
        const idsForSource = rows
          .filter((row) => row.external_source === externalSource)
          .map((row) => row.external_id);
        const { data: sourceOpportunities } = await supabase
          .from("opportunities")
          .select("*")
          .eq("external_source", externalSource)
          .in("external_id", idsForSource)
          .limit(100);
        importedOpportunities = [...importedOpportunities, ...((sourceOpportunities ?? []) as Opportunity[])];
      }
      await supabase.from("job_pull_items").upsert(
        (importedOpportunities ?? []).map((opportunity) => ({
          pull_id: pull.id,
          opportunity_id: opportunity.id
        }))
      );
      const tasteMemory = await latestTasteMemory();
      for (const opportunity of (importedOpportunities ?? []) as Opportunity[]) {
        await embedOpportunity(opportunity);
        await upsertJobRating(opportunity, tasteMemory);
      }
    } catch (error) {
      console.warn(`Import learning update failed. ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await supabase
    .from("job_pulls")
    .update({
      imported_count: rows.length,
      rejected_count: rejectedCount
    })
    .eq("id", pull.id);

  redirect(`/?status=imported_${rows.length}`);
}

async function reactToJob(formData: FormData) {
  "use server";

  const id = String(formData.get("id") ?? "");
  const value = String(formData.get("reaction") ?? "");
  const interest = String(formData.get("interest") ?? "");
  const attainability = String(formData.get("attainability") ?? "");
  const tags = String(formData.get("tags") ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => validReactionTags.has(tag))
    .filter(Boolean);
  const comment = String(formData.get("comment") ?? "").trim();
  const title = String(formData.get("title") ?? "");
  const company = String(formData.get("company") ?? "");
  const sourceUrl = String(formData.get("sourceUrl") ?? "");
  const localJobId = Number(formData.get("localJobId") ?? "");

  if (!id || !value) redirect("/?status=reaction_missing");

  await supabase.from("opportunity_events").insert({
    opportunity_id: id,
    event_type: "reaction",
    value,
    metadata: {
      title,
      company,
      sourceUrl,
      comment: comment || null,
      tags,
      tagLabels: tags.map((tag) => tagLabels.get(tag) ?? tag),
      reactionModel: reactionModelFor(value, interest, attainability)
    }
  });

  await supabase
    .from("opportunities")
    .update({
      last_reaction: value,
      last_reaction_comment: comment || null,
      last_reacted_at: new Date().toISOString()
    })
    .eq("id", id);

  if (Number.isFinite(localJobId) && localJobId > 0) {
    try {
      await recordVectorAppReaction({
        localJobId,
        interest: numericReactionScore(interest),
        attainability: numericReactionScore(attainability),
        verdict: substrateVerdict(value),
        tags,
        comment: comment || null
      });
    } catch (error) {
      console.warn(`Tangent taste reaction mirror failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const { data: rating } = await supabase
    .from("job_ratings")
    .select("suggested_action, provider, confidence")
    .eq("opportunity_id", id)
    .maybeSingle();

  if (rating?.suggested_action) {
    await supabase.from("rating_calibrations").upsert({
      opportunity_id: id,
      suggested_action: rating.suggested_action,
      actual_reaction: value,
      calibration: calibrationFor(rating.suggested_action, value),
      provider: rating.provider ?? null,
      rating_confidence: rating.confidence ?? null,
      updated_at: new Date().toISOString()
    });
  }

  const nextId = await nextPrioritizedOpportunityId(id);

  redirect(`/?job=${nextId ?? id}&status=reacted_${value}`);
}

async function correctInterpretation(formData: FormData) {
  "use server";

  const interpretationId = String(formData.get("interpretationId") ?? "");
  const opportunityId = String(formData.get("opportunityId") ?? "");
  const correction = String(formData.get("correction") ?? "");
  const note = String(formData.get("note") ?? "").trim();

  if (!interpretationId || !opportunityId || !correctionOptions.some((option) => option.value === correction)) {
    redirect(opportunityId ? `/?job=${opportunityId}&status=correction_missing` : "/?status=correction_missing");
  }

  await supabase.from("interpretation_corrections").insert({
    interpretation_id: interpretationId,
    opportunity_id: opportunityId,
    correction,
    note: note || null
  });

  redirect(`/?job=${opportunityId}&status=corrected_${correction}`);
}

export default async function Home({
  searchParams
}: {
  searchParams: Promise<{ job?: string; status?: string }>;
}) {
  const params = await searchParams;
  const [
    { data },
    { data: interpretationsData },
    { data: ratingsData },
    { data: correctionsData },
    { data: calibrationsData },
    { data: tasteMemoryData },
    { data: pullsData },
    { data: atsRunsData }
  ] = await Promise.all([
    supabase
      .from("opportunities")
      .select(
        "id,created_at,published_at,title,company,source_url,raw_description,summary,location,salary,category,job_type,role_summary,candidate_qualifications_summary,company_summary,compensation_summary,location_summary,work_arrangement,vector_vibe_check,possible_concerns,job_vibe_check,last_reaction,last_reaction_comment,last_reacted_at,normalized,external_source"
      )
      .in("external_source", ["supabase_jobs", "vector_ingest"])
      .order("last_reacted_at", { ascending: true, nullsFirst: true })
      .order("created_at", { ascending: false }),
    supabase
      .from("reaction_interpretations")
      .select(
        "id,opportunity_id,reaction,comment,positive_signals,negative_signals,open_questions,inferred_summary,confidence,provider"
      )
      .order("created_at", { ascending: false }),
    supabase
      .from("job_ratings")
      .select("opportunity_id,provider,suggested_action,confidence,reasoning,positive_signals,negative_signals,questions_to_check"),
    supabase
      .from("interpretation_corrections")
      .select("id,interpretation_id,opportunity_id,correction,note,created_at")
      .order("created_at", { ascending: false }),
    supabase
      .from("rating_calibrations")
      .select("opportunity_id,suggested_action,actual_reaction,calibration,provider,rating_confidence,updated_at"),
    supabase
      .from("taste_memory")
      .select("id,signal,direction,evidence_count,confidence")
      .eq("status", "active")
      .order("confidence", { ascending: false })
      .limit(8),
    supabase
      .from("job_pulls")
      .select("id,created_at,role_targets,location,salary_min,work_mode,include_industries,exclude_terms,note,imported_count,rejected_count")
      .order("created_at", { ascending: false })
      .limit(5),
    supabase
      .from("ats_ingestion_runs")
      .select("id,created_at,query,location,metrics")
      .order("created_at", { ascending: false })
      .limit(5)
  ]);

  const opportunities = (data ?? []) as Opportunity[];
  const interpretations = (interpretationsData ?? []) as ReactionInterpretation[];
  const ratings = (ratingsData ?? []) as JobRating[];
  const corrections = (correctionsData ?? []) as InterpretationCorrection[];
  const calibrations = (calibrationsData ?? []) as RatingCalibration[];
  const tasteMemory = (tasteMemoryData ?? []) as TasteMemory[];
  const recentPulls = (pullsData ?? []) as JobPull[];
  const recentAtsRuns = (atsRunsData ?? []) as AtsIngestionRun[];
  const ratingByOpportunity = new Map(ratings.map((rating) => [rating.opportunity_id, rating]));
  const unreviewed = opportunities
    .filter((opportunity) => !opportunity.last_reaction)
    .filter((opportunity) => opportunity.external_source !== "supabase_jobs" || isUsableCard(opportunity))
    .sort((a, b) => {
      const aRating = ratingByOpportunity.get(a.id);
      const bRating = ratingByOpportunity.get(b.id);
      return (
        queueScore(bRating?.suggested_action, bRating?.confidence) -
          queueScore(aRating?.suggested_action, aRating?.confidence) ||
        String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""))
      );
    });
  const visibleUnreviewed = dedupeOpportunities(unreviewed);
  const hiddenDuplicateCount = unreviewed.length - visibleUnreviewed.length;
  const selected = visibleUnreviewed.find((opportunity) => opportunity.id === params.job) ?? visibleUnreviewed[0];
  const defaultLocation = process.env.SIGNAL_DEFAULT_LOCATION ?? "";
  const defaultSalaryMin = process.env.SIGNAL_DEFAULT_SALARY_MIN ?? "";
  const defaultGeography = geographyOptions.some((option) => option.value === defaultLocation) ? defaultLocation : "";
  const defaultCompensation = compensationOptions.some((option) => option.value === defaultSalaryMin) ? defaultSalaryMin : "";
  const reviewPayload = visibleUnreviewed.map((opportunity) => {
    const rating = ratingByOpportunity.get(opportunity.id);
    const card = cardFields(opportunity);
    return {
      id: opportunity.id,
      title: opportunity.title,
      company: opportunity.company || "Opportunity",
      sourceUrl: opportunity.source_url,
      location: opportunity.location,
      category: opportunity.category,
      jobType: opportunity.job_type,
      salary: opportunity.salary,
      posted: opportunity.published_at ? formatDate(opportunity.published_at) : formatDate(opportunity.created_at),
      summary: card.roleSummary,
      description: opportunity.raw_description,
      roleSummary: card.roleSummary,
      candidateQualificationsSummary: card.candidateQualificationsSummary,
      companySummary: card.companySummary,
      compensationSummary: card.compensationSummary,
      locationSummary: card.locationSummary,
      workArrangement: card.workArrangement,
      vectorVibeCheck: card.vectorVibeCheck,
      jobVibeCheck: card.jobVibeCheck,
      possibleConcerns: card.possibleConcerns,
      companyContext: card.companySummary,
      reaction: opportunity.last_reaction,
      reactionLabel: opportunity.last_reaction ? labelFor(opportunity.last_reaction) : "Unreviewed",
      rating: rating
        ? {
            action: rating.suggested_action,
            actionLabel: labelFor(rating.suggested_action),
            reasoning: rating.reasoning,
            signals: primarySignals(rating)
          }
        : null
    };
  });
  const unreviewedCount = unreviewed.length;
  const reviewedCount = opportunities.length - unreviewed.length;
  const latestAtsRun = recentAtsRuns[0];

  return (
    <main className="shell">
      <section className="topbar">
        <div>
          <p className="eyebrow">Tangent</p>
          <h1>Opportunity feed</h1>
        </div>
        <div className="topbar-metrics">
          <button className="topbar-action" form="threshold-form">Suggest jobs for me</button>
          <div className="mode" id="unreviewed-count">{unreviewedCount} to explore</div>
          <div className="mode action-count" id="reviewed-count">{reviewedCount} reviewed</div>
        </div>
      </section>

      {params.status ? <div className="capture-banner global-status">{statusText(params.status)}</div> : null}

      <details className="admin-console">
        <summary>Admin console</summary>
        <div className="admin-panel">
          <div>
            <h2>Reset user state</h2>
            <p className="muted">
              Clears reactions, preference learning, calibrations, and reaction analysis. Keeps job inventory,
              embeddings, ratings, hydration results, pull history, and raw ingestion cache.
            </p>
          </div>
          <button className="danger-action" id="open-reset-confirm" type="button">Reset user</button>
        </div>
      </details>

      <dialog className="reset-dialog" id="reset-confirm-dialog">
        <form action={resetVectorDatabase} className="reset-dialog-card">
          <h2>Forget user interactions?</h2>
          <p>
            This makes Tangent behave like the user never interacted: reactions, reaction events, preference memory,
            corrections, and calibrations are cleared. Cached jobs and expensive derived job data are preserved.
          </p>
          <div className="reset-dialog-actions">
            <button id="cancel-reset" type="button">Cancel</button>
            <button className="danger-action" type="submit">Yes, reset user</button>
          </div>
        </form>
      </dialog>

      <Script
        id="signal-jobs-data"
        strategy="beforeInteractive"
        dangerouslySetInnerHTML={{
          __html: `window.__SIGNAL_JOBS__ = ${JSON.stringify(reviewPayload).replace(/</g, "\\u003c")};`
        }}
      />
      <Script
        id="threshold-formatting"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
(() => {
  const initThresholdForm = () => {
    const form = document.getElementById("threshold-form");
    if (!form) return false;
    const fields = ["location", "salaryMin", "workMode", "authorization"];
    fields.forEach((name) => {
      const element = form.querySelector("[name='" + name + "']");
      const stored = localStorage.getItem("tangent.threshold." + name);
      if (element && stored !== null) element.value = stored;
    });
    form.addEventListener("submit", () => {
      fields.forEach((name) => {
        const element = form.querySelector("[name='" + name + "']");
        if (!element) return;
        localStorage.setItem("tangent.threshold." + name, element.value || "");
      });
    });
    return true;
  };
  if (!initThresholdForm()) {
    document.addEventListener("DOMContentLoaded", initThresholdForm, { once: true });
    setTimeout(initThresholdForm, 250);
  }
})();
`
        }}
      />
      <Script
        id="admin-reset-console"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
(() => {
  const dialog = document.getElementById("reset-confirm-dialog");
  const open = document.getElementById("open-reset-confirm");
  const cancel = document.getElementById("cancel-reset");
  if (!dialog || !open || !cancel) return;
  open.addEventListener("click", () => {
    if (typeof dialog.showModal === "function") dialog.showModal();
  });
  cancel.addEventListener("click", () => {
    if (typeof dialog.close === "function") dialog.close();
  });
})();
          `
        }}
      />

      <Script
        id="signal-job-switcher"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
(() => {
  const jobList = window.__SIGNAL_JOBS__ || [];
  const jobs = new Map(jobList.map((job) => [job.id, job]));
  const savingIds = new Set();
  const reactionLabels = {
    skip: "Skip",
    maybe: "Maybe",
    save: "Save",
    cold_apply: "Cold apply",
    investigate: "Investigate",
    network_in: "Network in",
    pursue_hard: "Jump on it",
    pursue_now: "Pursue now"
  };
  const setText = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.textContent = value || "";
  };
  const setValue = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.value = value || "";
  };
  const resetReactionForm = () => {
    const form = document.querySelector(".quick-reaction");
    if (!form) return;
    form.classList.remove("is-saving");
    delete form.dataset.pendingReaction;
    setValue("reaction-interest", "");
    setValue("reaction-attainability", "");
    setValue("reaction-tags", "");
    form.querySelectorAll(".score-option, .reaction, .tag-option").forEach((button) => {
      button.classList.remove("selected");
    });
    form.querySelectorAll("button").forEach((button) => {
      button.disabled = false;
    });
  };
  const markQueueItem = (id, label) => {
    const item = document.querySelector("[data-job-id='" + CSS.escape(id) + "']");
    if (!item) return;
    item.remove();
    const unreviewedCount = document.getElementById("unreviewed-count");
    if (unreviewedCount) {
      const count = document.querySelectorAll("[data-job-id]").length;
      unreviewedCount.textContent = count + " to explore";
    }
    const reviewedCount = document.getElementById("reviewed-count");
    if (reviewedCount) {
      const current = Number((reviewedCount.textContent || "").match(/\\d+/)?.[0] || 0);
      reviewedCount.textContent = current + 1 + " reviewed";
    }
  };
  const nextUnreviewedJob = (id) => {
    const currentIndex = Math.max(jobList.findIndex((job) => job.id === id), 0);
    const candidates = [...jobList.slice(currentIndex + 1), ...jobList.slice(0, currentIndex)];
    return candidates.find((job) => !job.reaction && job.id !== id) || null;
  };
  const renderJob = (job) => {
    if (!job) return;
    resetReactionForm();
    setText("role-company", job.company || "Opportunity");
    setText("role-title", job.title);
    const action = document.getElementById("role-action");
    if (action) {
      action.textContent = job.reactionLabel || "Unreviewed";
      action.className = job.reaction ? "action reviewed" : "action";
    }
    setValue("reaction-id", job.id);
    setValue("reaction-title", job.title);
    setValue("reaction-company", job.company);
    setValue("reaction-source-url", job.sourceUrl);
    setText("card-title", job.title);
    setText("card-company", job.company || "Unknown company");
    setText("card-geo", job.locationSummary || job.location || "Unknown");
    setText("card-comp", job.compensationSummary || job.salary || "Compensation not visible");
    setText("card-work", job.workArrangement || "unknown");
    setText("card-posted", job.posted || "Unknown");
    setText("role-summary-card", job.roleSummary || "Role summary unavailable.");
    setText("qualifications-summary-card", job.candidateQualificationsSummary || "Candidate qualifications unavailable from the parsed posting.");
    setText("company-summary-card", job.companySummary || "Company summary unavailable.");
    setText("vibe-check-card", job.vectorVibeCheck || "coming soon");
    setText("concerns-card", job.possibleConcerns || "No specific concerns surfaced yet.");
    setText("full-posting-card", job.description || "No full posting available yet.");
    setText("saved-state", job.reaction ? "Saved as " + job.reactionLabel + ". Click another reaction to overwrite." : "No reaction saved yet.");
    document.querySelectorAll("[data-job-id]").forEach((link) => {
      link.classList.toggle("active", link.getAttribute("data-job-id") === job.id);
    });
  };
  const saveQuickReaction = (form, value) => {
    const id = document.getElementById("reaction-id")?.value || "";
    if (!id || !value) return;
    if (savingIds.has(id)) return;
    savingIds.add(id);
    const label = reactionLabels[value] || "reaction";
    const comment = "";
    const interest = document.getElementById("reaction-interest")?.value || "";
    const attainability = document.getElementById("reaction-attainability")?.value || "";
    const tags = (document.getElementById("reaction-tags")?.value || "").split(",").filter(Boolean);
    const metadata = {
      title: document.getElementById("reaction-title")?.value || "",
      company: document.getElementById("reaction-company")?.value || "",
      sourceUrl: document.getElementById("reaction-source-url")?.value || "",
      interest,
      attainability,
      tags
    };
    const currentJob = jobs.get(id);
    if (currentJob) {
      currentJob.reaction = value;
      currentJob.reactionLabel = label;
    }
    const banner = document.getElementById("capture-banner");
    if (banner) {
      banner.hidden = false;
      banner.textContent = "Saved " + label + ". Moving on...";
    }
    const action = document.getElementById("role-action");
    if (action) {
      action.textContent = label;
      action.className = "action reviewed";
    }
    setText("saved-state", "Saved as " + label + ". Moving on...");
    markQueueItem(id, label);
    form.classList.add("is-saving");
    form.querySelectorAll("button").forEach((button) => {
      button.disabled = true;
    });
    const nextJob = nextUnreviewedJob(id);
    if (nextJob) {
      history.replaceState(null, "", "#job-" + nextJob.id);
      renderJob(nextJob);
    } else {
      const modal = document.getElementById("batch-feedback");
      if (modal) modal.hidden = false;
    }
    fetch("/api/opportunities/" + encodeURIComponent(id) + "/react", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        value,
        comment,
        interest,
        attainability,
        tags,
        metadata
      }),
      keepalive: true
    }).then((response) => {
      if (!response.ok) throw new Error("Reaction save failed");
      savingIds.delete(id);
    }).catch(() => {
      savingIds.delete(id);
      const failedBanner = document.getElementById("capture-banner");
      if (failedBanner) {
        failedBanner.hidden = false;
        failedBanner.textContent = "Save failed. Try that reaction again.";
      }
      if (currentJob) {
        currentJob.reaction = null;
        currentJob.reactionLabel = "Unreviewed";
      }
    });
  };
  document.addEventListener("click", (event) => {
    const scoreButton = event.target.closest(".score-option");
    if (scoreButton) {
      const field = scoreButton.getAttribute("data-score-field");
      const value = scoreButton.getAttribute("data-score-value") || "";
      const inputId = field === "interest" ? "reaction-interest" : "reaction-attainability";
      setValue(inputId, value);
      scoreButton.parentElement?.querySelectorAll(".score-option").forEach((button) => {
        button.classList.toggle("selected", button === scoreButton);
      });
      return;
    }
    const infoTab = event.target.closest("[data-info-tab]");
    if (infoTab) {
      const target = infoTab.getAttribute("data-info-tab");
      document.querySelectorAll("[data-info-tab]").forEach((button) => {
        button.classList.toggle("selected", button === infoTab);
      });
      document.querySelectorAll("[data-info-panel]").forEach((panel) => {
        panel.hidden = panel.getAttribute("data-info-panel") !== target;
      });
      return;
    }
    const tagButton = event.target.closest("[data-reaction-tag]");
    if (tagButton) {
      const value = tagButton.getAttribute("data-reaction-tag") || "";
      const input = document.getElementById("reaction-tags");
      const current = new Set((input?.value || "").split(",").filter(Boolean));
      if (current.has(value)) current.delete(value);
      else current.add(value);
      if (input) input.value = [...current].join(",");
      tagButton.classList.toggle("selected", current.has(value));
      return;
    }
    const reactionButton = event.target.closest(".quick-reaction button[name='reaction']");
    if (reactionButton && reactionButton.form) {
      event.preventDefault();
      reactionButton.form.dataset.pendingReaction = reactionButton.value;
      reactionButton.form.querySelectorAll(".reaction").forEach((button) => {
        button.classList.toggle("selected", button === reactionButton);
      });
      saveQuickReaction(reactionButton.form, reactionButton.value);
      return;
    }
    const link = event.target.closest("[data-job-id]");
    if (!link) return;
    const job = jobs.get(link.getAttribute("data-job-id"));
    if (!job) return;
    event.preventDefault();
    history.replaceState(null, "", "#job-" + job.id);
    renderJob(job);
  });
  document.addEventListener("submit", (event) => {
    const experimentForm = event.target.closest(".ats-experiment-form");
    if (experimentForm) {
      event.preventDefault();
      const status = document.getElementById("ats-experiment-status");
      const button = experimentForm.querySelector("button[type='submit'], button:not([type])");
      if (status) {
        status.hidden = false;
        status.textContent = "Updating your feed...";
      }
      if (button) {
        button.disabled = true;
        button.textContent = "Running...";
      }
      const formData = new FormData(experimentForm);
      fetch("/api/ingest/ats-experiment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: formData.get("query") || "",
          location: formData.get("location") || "",
          limit: Number(formData.get("limit") || 50),
          targetBatchSize: Number(formData.get("targetBatchSize") || 5),
          salaryMin: String(formData.get("salaryMin") || "").replace(/\\D/g, ""),
          workMode: formData.get("workMode") || "",
          authorization: formData.get("authorization") || ""
        })
      }).then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Could not build the feed");
        const metrics = payload.metrics || {};
        if (status) {
          status.textContent =
            "Found " + (metrics.hydrateableJobsCount || 0) +
            " starting opportunities. Reloading...";
        }
        location.reload();
      }).catch((error) => {
        if (status) status.textContent = error.message || "Could not build the feed.";
        if (button) {
          button.disabled = false;
          button.textContent = "Suggest jobs";
        }
      });
      return;
    }

    const pullForm = event.target.closest(".pull-form");
    if (pullForm) {
      const status = document.getElementById("pull-status");
      const button = pullForm.querySelector("button[type='submit'], button:not([type])");
      if (status) {
        status.hidden = false;
        status.textContent = "Pulling jobs...";
      }
      if (button) {
        button.disabled = true;
        button.textContent = "Pulling...";
      }
      pullForm.classList.add("is-pulling");
      return;
    }

    const form = event.target.closest(".quick-reaction");
    if (!form) return;
    event.preventDefault();
    const id = document.getElementById("reaction-id")?.value || "";
    const value = form.dataset.pendingReaction || "";
    if (!id || !value) return;
    if (savingIds.has(id)) return;
    savingIds.add(id);
    const label = reactionLabels[value] || "reaction";
    const comment = "";
    const interest = document.getElementById("reaction-interest")?.value || "";
    const attainability = document.getElementById("reaction-attainability")?.value || "";
    const tags = (document.getElementById("reaction-tags")?.value || "").split(",").filter(Boolean);
    const metadata = {
      title: document.getElementById("reaction-title")?.value || "",
      company: document.getElementById("reaction-company")?.value || "",
      sourceUrl: document.getElementById("reaction-source-url")?.value || "",
      interest,
      attainability,
      tags
    };
    const currentJob = jobs.get(id);
    if (currentJob) {
      currentJob.reaction = value;
      currentJob.reactionLabel = label;
    }
    const banner = document.getElementById("capture-banner");
    if (banner) {
      banner.hidden = false;
      banner.textContent = "Saved " + label + ". Moving on...";
    }
    const action = document.getElementById("role-action");
    if (action) {
      action.textContent = label;
      action.className = "action reviewed";
    }
    setText("saved-state", "Saved as " + label + ". Click another reaction to overwrite.");
    markQueueItem(id, label);
    form.classList.add("is-saving");
    form.querySelectorAll("button").forEach((button) => {
      button.disabled = true;
    });
    const nextJob = nextUnreviewedJob(id);
    if (nextJob) {
      history.replaceState(null, "", "#job-" + nextJob.id);
      renderJob(nextJob);
    } else {
      const modal = document.getElementById("batch-feedback");
      if (modal) modal.hidden = false;
    }
    fetch("/api/opportunities/" + encodeURIComponent(id) + "/react", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        value,
        comment,
        interest,
        attainability,
        tags,
        metadata
      }),
      keepalive: true
    }).then((response) => {
      if (!response.ok) throw new Error("Reaction save failed");
      savingIds.delete(id);
    }).catch(() => {
      savingIds.delete(id);
      const failedBanner = document.getElementById("capture-banner");
      if (failedBanner) {
        failedBanner.hidden = false;
        failedBanner.textContent = "Save failed. Try that reaction again.";
      }
      if (currentJob) {
        currentJob.reaction = null;
        currentJob.reactionLabel = "Unreviewed";
      }
      markQueueItem(id, "Save failed");
    });
  });
  document.addEventListener("click", (event) => {
    const close = event.target.closest("[data-batch-feedback-close]");
    if (close) {
      const modal = document.getElementById("batch-feedback");
      if (modal) modal.hidden = true;
    }
    const save = event.target.closest("[data-batch-feedback-save]");
    if (save) {
      const comment = document.getElementById("batch-feedback-comment")?.value || "";
      const selected = document.querySelector("[name='batch-feedback-verdict'].selected");
      const verdict = selected?.getAttribute("data-verdict");
      if (!verdict) return;
      fetch("/api/calibration-feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verdict, comment })
      }).finally(() => {
        localStorage.setItem("tangent.batchFeedback.latest", JSON.stringify({
          verdict,
          comment,
          savedAt: new Date().toISOString()
        }));
        const modal = document.getElementById("batch-feedback");
        if (modal) modal.hidden = true;
      });
    }
    const verdict = event.target.closest("[data-verdict]");
    if (verdict) {
      document.querySelectorAll("[name='batch-feedback-verdict']").forEach((button) => button.classList.remove("selected"));
      verdict.classList.add("selected");
    }
  });
  const initialId = location.hash.startsWith("#job-") ? location.hash.slice(5) : null;
  if (initialId && jobs.has(initialId)) renderJob(jobs.get(initialId));
})();
`
        }}
      />

      <section className="start-panel">
        <form className="ats-experiment-form threshold-form" id="threshold-form">
          <div className="threshold-head">
            <h2>Set your boundaries</h2>
            <p className="muted">Every field is optional. Blank means no preference.</p>
          </div>
          <input name="query" type="hidden" value="strategy business operations" />
          <input name="limit" type="hidden" value="50" />
          <input name="targetBatchSize" type="hidden" value="10" />
          <div className="form-row">
            <label>
              Geography
              <select defaultValue={defaultGeography} name="location">
                {geographyOptions.map((option) => (
                  <option key={option.label} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label>
              Minimum compensation
              <select defaultValue={defaultCompensation} name="salaryMin">
                {compensationOptions.map((option) => (
                  <option key={option.label} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label>
              Remote preference
              <select defaultValue="" name="workMode">
                <option value="">No preference</option>
                <option value="remote">Remote only</option>
                <option value="hybrid">Hybrid only</option>
                <option value="onsite">In-person only</option>
              </select>
            </label>
            <label>
              Work authorization
              <select defaultValue="" name="authorization">
                <option value="">No preference / Don't know</option>
                <option value="authorized_us">I am authorized to work in the U.S.</option>
                <option value="needs_sponsorship">I need visa sponsorship</option>
                <option value="no_us_authorization">I am not seeking U.S.-based roles</option>
              </select>
            </label>
          </div>
          <p className="pull-status" hidden id="ats-experiment-status">Updating your feed...</p>
          <button>Suggest jobs</button>
        </form>
      </section>

      <section className="batch-feedback-modal" hidden id="batch-feedback">
        <div className="batch-feedback-card">
          <h2>Batch complete</h2>
          <p className="muted">How did this calibration batch feel?</p>
          <div className="batch-feedback-options">
            <button data-verdict="good_batch" name="batch-feedback-verdict" type="button">Good batch</button>
            <button data-verdict="too_random" name="batch-feedback-verdict" type="button">Too random</button>
            <button data-verdict="too_repetitive" name="batch-feedback-verdict" type="button">Too repetitive</button>
            <button data-verdict="too_safe" name="batch-feedback-verdict" type="button">Too safe</button>
            <button data-verdict="too_unrealistic" name="batch-feedback-verdict" type="button">Too unrealistic</button>
            <button data-verdict="wrong_constraints" name="batch-feedback-verdict" type="button">Wrong constraints</button>
          </div>
          <textarea id="batch-feedback-comment" placeholder="Optional comment" rows={3} />
          <div className="batch-feedback-actions">
            <button data-batch-feedback-close type="button">Skip</button>
            <button data-batch-feedback-save type="button">Save feedback</button>
          </div>
        </div>
      </section>

      {false ? (
      <details className="import-drawer">
        <summary>Source lab</summary>
        <div className="import-grid">
          <form action={importJobs} className="pull-form">
            <h2>Find active hiring</h2>
            <label>
              Official Greenhouse boards
              <textarea
                name="greenhouseBoards"
                placeholder="One board token per line, e.g. stripe, notion, anthropic"
                rows={3}
              />
            </label>
            <label>
              Discovery targets
              <textarea
                defaultValue={"strategy\nbusiness operations\ncorporate development"}
                name="roleTargets"
                placeholder="Cheap discovery terms; official JDs are preferred before showing"
                rows={4}
              />
            </label>
            <div className="form-row">
              <label>
                Location
                <input defaultValue={defaultLocation} name="location" placeholder="Use one geo while training" />
              </label>
              <label>
                Minimum comp
                <input defaultValue={defaultSalaryMin} name="salaryMin" placeholder="e.g. 175000" />
              </label>
            </div>
            <label>
              Work mode
              <select defaultValue="any" name="workMode">
                <option value="any">Any</option>
                <option value="remote">Remote only</option>
                <option value="hybrid">Hybrid or remote</option>
                <option value="onsite">On-site okay</option>
              </select>
            </label>
            <label>
              Industry focus
              <textarea name="includeIndustries" placeholder="Optional: software, fintech, AI" rows={2} />
            </label>
            <label>
              Hard excludes
              <textarea
                defaultValue={"staffing agency\ntemporary\nhourly\nassistant"}
                name="excludeTerms"
                placeholder="One term per line"
                rows={4}
              />
            </label>
            <label>
              Pull note
              <textarea
                name="pullNote"
                placeholder="Optional: what are you trying to learn or avoid in this batch?"
                rows={2}
              />
            </label>
            <div className="form-row">
              <label>
                Page
                <input defaultValue="1" min="1" name="page" type="number" />
              </label>
              <label>
                Per target
                <input defaultValue="10" max="30" min="1" name="limit" type="number" />
              </label>
            </div>
            <p className="pull-status" hidden id="pull-status">Pulling jobs...</p>
            <div className="pull-actions">
              <button>Pull jobs</button>
              <button disabled type="button">Suggest sources</button>
            </div>
          </form>

          <section className="pull-history">
            <h2>Recent source work</h2>
            {recentPulls.length === 0 ? <p className="muted">No pull history yet.</p> : null}
            {recentPulls.map((pull) => (
              <div className="pull-row" key={pull.id}>
                <strong>{pull.role_targets.join(", ") || "Untitled pull"}</strong>
                <span>
                  {pull.location || "Any geo"} · {pull.salary_min ? `$${pull.salary_min.toLocaleString()}+` : "No comp floor"} ·{" "}
                  {pull.work_mode}
                </span>
                {pull.note ? <span>{pull.note}</span> : null}
                <span>{pull.imported_count} imported, {pull.rejected_count} filtered out</span>
              </div>
            ))}

            <form className="ats-experiment-form">
              <h2>Hydrate from official ATS</h2>
              <label>
                Discovery query
                <input defaultValue="strategy business operations" name="query" />
              </label>
              <label>
                Location
                <input defaultValue={defaultLocation} name="location" />
              </label>
              <label>
                Discovery limit
                <input defaultValue="25" max="50" min="1" name="limit" type="number" />
              </label>
              <p className="pull-status" hidden id="ats-experiment-status">Running ATS hydration...</p>
              <button>Run ATS hydration</button>
            </form>

            <section className="ats-debug">
              <h2>Hydration metrics</h2>
              {!latestAtsRun ? <p className="muted">No ATS experiment runs yet.</p> : null}
              {latestAtsRun ? (
                <div className="pull-row">
                  <strong>{latestAtsRun.query || "Untitled discovery"}</strong>
                  <span>{latestAtsRun.location || "Any geo"} · {formatTimestamp(latestAtsRun.created_at)}</span>
                  <span>
                    {latestAtsRun.metrics.discoveredCandidatesCount ?? 0} discovered,{" "}
                    {latestAtsRun.metrics.matchedCompanyCount ?? 0} company matches,{" "}
                    {latestAtsRun.metrics.hydrateableJobsCount ?? 0} hydrated
                  </span>
                  <span>
                    Unsupported {latestAtsRun.metrics.skippedUnsupportedCompany ?? 0} · ATS failed{" "}
                    {latestAtsRun.metrics.skippedAtsFetchFailed ?? 0} · title failed{" "}
                    {latestAtsRun.metrics.skippedTitleMatchFailed ?? 0}
                  </span>
                  <span>
                    Avg JD {latestAtsRun.metrics.averageJdCharacterCount ?? 0} chars · full{" "}
                    {latestAtsRun.metrics.percentWithFullDescription ?? 0}% · median fetch{" "}
                    {latestAtsRun.metrics.medianFetchTimeMs ?? 0}ms
                  </span>
                </div>
              ) : null}
            </section>
          </section>
        </div>
      </details>

      ) : null}

      <section className="workspace review-workspace">

        <aside className="queue">
          <h2>Next up</h2>
          {hiddenDuplicateCount > 0 ? <p className="muted">{hiddenDuplicateCount} duplicate listings hidden.</p> : null}
          {visibleUnreviewed.length === 0 ? <p className="muted">Set your boundaries to start a fresh feed.</p> : null}
          {visibleUnreviewed.length > 0 ? <p className="queue-section">Learning feed</p> : null}
          {visibleUnreviewed.map((opportunity) => (
            <QueueItem
              key={opportunity.id}
              opportunity={opportunity}
              rating={ratingByOpportunity.get(opportunity.id)}
              selectedId={selected?.id}
            />
          ))}
        </aside>

        <section className="review">
          {selected ? (
            <>
              <div className="capture-banner" hidden={!params.status} id="capture-banner">
                {params.status ? statusText(params.status) : ""}
              </div>
              <div className="review-head">
                <div>
                  <h2 id="role-title">{selected.title}</h2>
                </div>
                <div className={selected.last_reaction ? "action reviewed" : "action"} id="role-action">
                  {selected.last_reaction ? labelFor(selected.last_reaction) : "Unreviewed"}
                </div>
              </div>

              <section className="baseball-card compact-stats" aria-label="Job stats">
                <dl>
                  <div>
                    <dt>Company</dt>
                    <dd id="card-company">{selected.company || "Unknown company"}</dd>
                  </div>
                  <div>
                    <dt>Geo</dt>
                    <dd id="card-geo">{cardFields(selected).locationSummary || selected.location || "Unknown"}</dd>
                  </div>
                  <div>
                    <dt>Comp</dt>
                    <dd id="card-comp">{cardFields(selected).compensationSummary || "Compensation not visible"}</dd>
                  </div>
                  <div>
                    <dt>Work</dt>
                    <dd id="card-work">{cardFields(selected).workArrangement || "unknown"}</dd>
                  </div>
                  <div>
                    <dt>Posted</dt>
                    <dd id="card-posted">{selected.published_at ? formatDate(selected.published_at) : formatDate(selected.created_at)}</dd>
                  </div>
                </dl>
              </section>

              <form action={reactToJob} className="quick-reaction">
                <input id="reaction-id" name="id" type="hidden" value={selected.id} />
                <input id="reaction-title" name="title" type="hidden" value={selected.title} />
                <input id="reaction-company" name="company" type="hidden" value={selected.company ?? ""} />
                <input id="reaction-source-url" name="sourceUrl" type="hidden" value={selected.source_url ?? ""} />
                <input name="localJobId" type="hidden" value={selected.normalized?.localJobId ?? ""} />
                <input id="reaction-interest" name="interest" type="hidden" value="" />
                <input id="reaction-attainability" name="attainability" type="hidden" value="" />
                <input id="reaction-tags" name="tags" type="hidden" value="" />
                <div className="reaction-board">
                  {reactionTagGroups
                    .map((group) => (
                      <fieldset className="reaction-column" key={group.label}>
                        <legend>{group.label}</legend>
                        <div className="tag-grid">
                          {group.tags.map((tagKey) => {
                            const tag = tagsByValue.get(tagKey);
                            if (!tag) return null;
                            return (
                              <button
                                className={`tag-option ${tag.sentiment}`}
                                data-reaction-tag={tag.value}
                                key={tag.value}
                                type="button"
                              >
                                {tag.label}
                              </button>
                            );
                          })}
                        </div>
                      </fieldset>
                    ))}
                </div>
                <div className="reaction-axes">
                  <fieldset className="interest-axis">
                    <legend>Interest</legend>
                    <div className="score-grid">
                      {interestOptions.map((option) => (
                        <button
                          className="score-option"
                          data-score-field="interest"
                          data-score-value={option.value}
                          key={option.value}
                          type="button"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="attainability-axis">
                    <legend>Attainability</legend>
                    <div className="score-grid">
                      {attainabilityOptions.map((option) => (
                        <button
                          className="score-option"
                          data-score-field="attainability"
                          data-score-value={option.value}
                          key={option.value}
                          type="button"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <fieldset className="verdict-column">
                  <legend>Verdict</legend>
                  <div className="reaction-grid">
                    {reactions.map((reaction) => (
                      <button className={`reaction ${reaction.tone}`} key={reaction.value} name="reaction" value={reaction.value}>
                        {reaction.label}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <p className="saved-state" id="saved-state">
                  {selected.last_reaction
                    ? `Saved as ${labelFor(selected.last_reaction)}. Click another reaction to overwrite.`
                    : "No reaction saved yet."}
                </p>
              </form>

              <section className="learn-more">
                <div className="info-tabs" aria-label="Opportunity details">
                  <button className="selected" data-info-tab="posting" type="button">Role description</button>
                  <button data-info-tab="qualifications" type="button">Candidate qualifications</button>
                  <button data-info-tab="company" type="button">Company context</button>
                  <button data-info-tab="vibe" type="button">Tangent Vibe Check</button>
                  <button data-info-tab="full-posting" type="button">Full JD</button>
                </div>
                <article className="info-panel" data-info-panel="posting">
                  <h3>Role description</h3>
                  <p className="description" id="role-summary-card">{cardFields(selected).roleSummary || "Role summary unavailable."}</p>
                </article>
                <article className="info-panel" data-info-panel="qualifications" hidden>
                  <h3>Candidate qualifications</h3>
                  <p className="description" id="qualifications-summary-card">
                    {cardFields(selected).candidateQualificationsSummary || "Candidate qualifications unavailable from the parsed posting."}
                  </p>
                </article>
                <article className="info-panel" data-info-panel="company" hidden>
                  <h3>Company description</h3>
                  <p className="description" id="company-summary-card">{cardFields(selected).companySummary || "Company summary unavailable."}</p>
                </article>
                <article className="info-panel" data-info-panel="vibe" hidden>
                  <h3>Tangent Vibe Check</h3>
                  <p className="description" id="vibe-check-card">{cardFields(selected).vectorVibeCheck || "coming soon"}</p>
                  <h3>Possible concerns</h3>
                  <p className="description" id="concerns-card">{cardFields(selected).possibleConcerns || "No specific concerns surfaced yet."}</p>
                </article>
                <article className="info-panel" data-info-panel="full-posting" hidden>
                  {selected.source_url ? (
                    <p>
                      <a className="source-link" href={selected.source_url} rel="noreferrer" target="_blank">
                        Open original posting
                      </a>
                    </p>
                  ) : (
                    <p className="muted">No source link is available for this posting.</p>
                  )}
                  <details className="raw-jd">
                    <summary>Show cached full JD text</summary>
                    <p className="description" id="full-posting-card">{selected.raw_description}</p>
                  </details>
                </article>
              </section>
            </>
          ) : (
            <div className="empty">
              <h2>No fresh opportunities yet</h2>
              <p>Set your threshold constraints above to start a fresh feed.</p>
            </div>
          )}
        </section>
      </section>
    </main>
  );
}

function labelFor(value: string) {
  return reactions.find((reaction) => reaction.value === value)?.label ?? value;
}

function primarySignals(rating: JobRating) {
  const preferred = (rating.suggested_action === "skip" ? rating.negative_signals : rating.positive_signals).filter(
    (signal) => !isCompSignal(signal)
  );
  const fallback = (rating.suggested_action === "skip" ? rating.positive_signals : rating.negative_signals).filter(
    (signal) => !isCompSignal(signal)
  );
  return [...preferred.map((label) => ({ label, tone: rating.suggested_action === "skip" ? "risk" : "fit" })),
    ...fallback.map((label) => ({ label, tone: rating.suggested_action === "skip" ? "fit" : "risk" }))]
    .slice(0, 3)
    .map((signal) => ({ ...signal, label: shortenSignal(signal.label) }));
}

function isCompSignal(signal: string) {
  return /\b(comp|compensation|salary|pay|wage|range)\b/i.test(signal);
}

function shortenSignal(signal: string) {
  const cleaned = signal.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > 52 ? `${cleaned.slice(0, 49).trim()}...` : cleaned;
}

function cleanSummary(opportunity: Opportunity) {
  const raw = (opportunity.summary || opportunity.raw_description || "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  let cleaned = raw.replace(/^job role:\s*/i, "");
  const stripKnownPrefix = () => {
    for (const prefix of [opportunity.title, opportunity.company].filter(Boolean) as string[]) {
      if (cleaned.toLowerCase().startsWith(prefix.toLowerCase())) {
        cleaned = cleaned.slice(prefix.length).trim();
      }
    }
  };
  stripKnownPrefix();

  cleaned = cleaned
    .replace(/^.{0,140}?location:\s*/i, "Location: ")
    .replace(/^location:\s*[^.]{0,160}?(?=(who|about|the role|job description|$))/i, "")
    .replace(/^[-,:\s]+/, "")
    .replace(/\b(full_time|part_time|contract|permanent)\b/gi, "")
    .replace(/\$\d[\d,]*(?:\s*-\s*\$?\d[\d,]*)?/g, "")
    .replace(/\bsource\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  stripKnownPrefix();

  if (!cleaned || cleaned.length < 40) return null;
  if (!/[.!?]$/.test(cleaned)) cleaned = `${cleaned.replace(/\.*$/, "")}...`;
  return cleaned.length > 240 ? `${cleaned.slice(0, 237).trim()}...` : cleaned;
}

function cardFields(opportunity: Opportunity) {
  const card = opportunity.normalized?.card ?? {};
  const vibeObject = opportunity.job_vibe_check || card.jobVibeCheck || null;
  const roleSummary = cleanVisibleSummary(opportunity.role_summary || card.roleSummary || cleanSummary(opportunity));
  const companySummary =
    cleanVisibleSummary(opportunity.company_summary || card.companySummary) ||
    (opportunity.company ? "Company summary unavailable from the available job text." : "Company summary unavailable.");
  const candidateQualificationsSummary =
    cleanVisibleSummary(opportunity.candidate_qualifications_summary || card.candidateQualificationsSummary) ||
    "Candidate qualifications unavailable from the parsed posting.";
  const compensationSummary =
    safeCompensationSummary(opportunity.compensation_summary) ||
    safeCompensationSummary(card.compensationSummary) ||
    (opportunity.salary ? `Compensation unclear: ${opportunity.salary}` : "Compensation not visible");
  const locationSummary = opportunity.location_summary || card.locationSummary || opportunity.location || "Location not visible";
  const workArrangement = opportunity.work_arrangement || card.workArrangement || "unknown";
  return {
    roleSummary,
    candidateQualificationsSummary,
    companySummary,
    compensationSummary,
    locationSummary,
    workArrangement,
    jobVibeCheck: vibeObject,
    vectorVibeCheck: formatJobCentricVibeCheck(vibeObject) || opportunity.vector_vibe_check || card.vectorVibeCheck || "coming soon",
    possibleConcerns: opportunity.possible_concerns || card.possibleConcerns || null
  };
}

function formatJobCentricVibeCheck(value: AnyJson | undefined | null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, any>;
  const signals = Array.isArray(record.strongest_signals) ? record.strongest_signals : [];
  const lines = signals
    .map((signal) => {
      if (!signal || typeof signal !== "object") return null;
      const label = String(signal.label || signal.key || "Signal");
      const text = String(signal.signal || "").trim();
      const confidence = Number(signal.confidence || 0);
      if (!text || text === "Unclear from the posting.") return null;
      if (confidence && confidence < 40) return null;
      return compactVibeLine(label, text);
    })
    .filter(Boolean)
    .slice(0, 2);
  const summary = cleanVisibleSummary(typeof record.summary === "string" ? record.summary : "") || "";
  const shortSummary =
    /job-centric qualitative|calibrating interest/i.test(summary)
      ? ""
      : summary && summary.length > 120
        ? `${summary.slice(0, 117).trim()}...`
        : summary;
  if (!shortSummary && lines.length === 0) return null;
  return [shortSummary, ...lines].filter(Boolean).join("\n");
}

function compactVibeLine(label: string, text: string) {
  const cleaned = text
    .replace(/^posting signals\s+/i, "")
    .replace(/^the posting signals\s+/i, "")
    .replace(/^posting includes\s+/i, "includes ")
    .replace(/^posting mentions\s+/i, "mentions ")
    .replace(/\.$/, "")
    .trim();
  const line = `• ${label}: ${cleaned}`;
  return line.length > 110 ? `${line.slice(0, 107).trim()}...` : line;
}

function cleanVisibleSummary(value?: string | null) {
  const text = String(value || "")
    .replace(/\\"/g, '"')
    .replace(/\\n/g, " ")
    .replace(/([?!])(?=[A-Z])/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (looksLikeBadCardText(text)) return null;
  const midpoint = Math.floor(text.length / 2);
  const left = text.slice(0, midpoint).trim();
  const right = text.slice(midpoint).trim();
  if (left.length > 80 && right.startsWith(left.slice(0, Math.min(left.length, 140)))) return right;
  const sentences = text.split(/(?<=[.!?])\s+/);
  const seen = new Set<string>();
  const deduped = [];
  for (const sentence of sentences) {
    const key = sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    if (looksLikeBadCardText(sentence)) continue;
    seen.add(key);
    deduped.push(sentence);
  }
  const cleaned = deduped.join(" ").trim();
  return cleaned && !looksLikeBadCardText(cleaned) ? cleaned : null;
}

function looksLikeBadCardText(value?: string | null) {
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
    lower.includes("replying to existing conversations") ||
    lower.includes("cookie settings") ||
    lower.includes("job alert created") ||
    lower.includes("sign in to")
  );
}

function safeCompensationSummary(value?: string | null) {
  const text = String(value || "").trim();
  if (!text) return null;
  if (/\$?\s*999[,\s]?000|\$?\s*999k/i.test(text)) return "Compensation unclear";
  if (/\b401\s*\(?k\)?\b/i.test(text) && !/\$\s*\d[\d,]*(?:\s*[–-]\s*\$?\s*\d[\d,]*)/.test(text)) return null;
  return text;
}

function isUsableCard(opportunity: Opportunity) {
  const card = cardFields(opportunity);
  return Boolean(
    card.roleSummary &&
      card.candidateQualificationsSummary &&
      card.companySummary &&
      card.compensationSummary &&
      card.locationSummary &&
      card.workArrangement &&
      card.workArrangement !== "unknown"
  );
}

function companyContext(opportunity: Opportunity) {
  const pieces = [
    opportunity.company ? `${opportunity.company} is the company behind this role.` : "Company context is not available yet.",
    opportunity.category ? `Team or department: ${opportunity.category}.` : null,
    opportunity.job_type ? `Role type: ${opportunity.job_type}.` : null
  ].filter(Boolean);

  return pieces.join(" ");
}

function formatDate(value?: string | null) {
  if (!value) return "Unknown";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(new Date(value));
}

function dedupeOpportunities(opportunities: Opportunity[]) {
  const seen = new Set<string>();
  return opportunities.filter((opportunity) => {
    const key = `${opportunity.title.trim().toLowerCase()}::${(opportunity.company ?? "").trim().toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function QueueItem({
  opportunity,
  rating,
  selectedId
}: {
  opportunity: Opportunity;
  rating?: JobRating;
  selectedId?: string;
}) {
  return (
    <a
      className={opportunity.id === selectedId ? "queue-item active" : "queue-item"}
      data-job-id={opportunity.id}
      href={`#job-${opportunity.id}`}
    >
      <strong>{opportunity.title}</strong>
      <span>{opportunity.company || "Unknown company"}</span>
      <em>
        {opportunity.last_reaction
          ? labelFor(opportunity.last_reaction)
          : rating
            ? labelFor(rating.suggested_action)
            : "Unreviewed"}
      </em>
    </a>
  );
}

function isTodoReaction(reaction: string | null) {
  return (
    reaction === "save" ||
    reaction === "pursue_now" ||
    reaction === "cold_apply" ||
    reaction === "investigate" ||
    reaction === "network_in" ||
    reaction === "pursue_hard"
  );
}

function queueScore(suggestedAction?: string | null, confidence?: number | null) {
  if (!suggestedAction) return 0;
  return (actionRank[suggestedAction] ?? 0) * 100 + Math.round((confidence ?? 0) * 100);
}

function calibrationFor(suggestedAction: string, actualReaction: string) {
  const suggested = actionRank[suggestedAction];
  const actual = actionRank[actualReaction];
  if (suggested === undefined || actual === undefined) return "different";
  if (suggested === actual) return "matched";
  return suggested > actual ? "overestimated" : "underestimated";
}

function calibrationLabel(value: string) {
  if (value === "matched") return "matched";
  if (value === "overestimated") return "Tangent overestimated your interest";
  if (value === "underestimated") return "Tangent underestimated your interest";
  return "different axis";
}

function correctionLabel(value: string) {
  return correctionOptions.find((option) => option.value === value)?.label ?? value.replaceAll("_", " ");
}

function summarizeLearning(
  tasteMemory: TasteMemory[],
  calibrations: RatingCalibration[],
  corrections: InterpretationCorrection[]
) {
  const strongestPositive = tasteMemory.find((memory) => memory.direction === "positive");
  const strongestNegative = tasteMemory.find((memory) => memory.direction === "negative");
  const overestimated = calibrations.filter((calibration) => calibration.calibration === "overestimated").length;
  const underestimated = calibrations.filter((calibration) => calibration.calibration === "underestimated").length;
  const matched = calibrations.filter((calibration) => calibration.calibration === "matched").length;

  return [
    {
      label: "Likely pull",
      detail: strongestPositive
        ? `${strongestPositive.signal} (${Math.round(strongestPositive.confidence * 100)}% confidence)`
        : "Not enough positive signal yet."
    },
    {
      label: "Likely friction",
      detail: strongestNegative
        ? `${strongestNegative.signal} (${Math.round(strongestNegative.confidence * 100)}% confidence)`
        : "Not enough negative signal yet."
    },
    {
      label: "Calibration",
      detail:
        calibrations.length > 0
          ? `${matched} matched, ${overestimated} overestimated, ${underestimated} underestimated.`
          : "No reviewed rated jobs yet."
    },
    {
      label: "User corrections",
      detail: corrections.length > 0 ? `${corrections.length} interpretation corrections captured.` : "No corrections yet."
    }
  ];
}

function SignalList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h4>{title}</h4>
      {items.length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function summarizePatterns(interpretations: ReactionInterpretation[]) {
  const counts = new Map<string, number>();
  for (const interpretation of interpretations) {
    for (const signal of [...interpretation.positive_signals, ...interpretation.negative_signals]) {
      counts.set(signal, (counts.get(signal) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 8);
}

function isLikelyTruncated(text: string) {
  const trimmed = text.trim();
  return trimmed.endsWith("\u00e2\u0080\u00a6") || trimmed.endsWith("\u2026") || trimmed.length < 1200;
}

function formatTimestamp(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "short",
    timeStyle: "short"
  }).format(new Date(value));
}

function statusText(status: string) {
  if (status.startsWith("imported_")) return `Imported ${status.replace("imported_", "")} jobs.`;
  if (status.startsWith("reacted_")) return `Saved: ${labelFor(status.replace("reacted_", ""))}.`;
  if (status.startsWith("corrected_")) return `Correction saved: ${correctionLabel(status.replace("corrected_", ""))}.`;
  if (status === "pull_missing_targets") return "Add at least one role target before pulling jobs.";
  if (status === "pull_failed") return "Could not save this pull.";
  if (status === "import_failed") return "Import failed.";
  if (status === "correction_missing") return "Correction was missing required data.";
  if (status === "admin_reset_done") return "User state reset complete. Cached jobs and generated job intelligence were preserved.";
  if (status === "admin_reset_failed") return "User reset failed. Check the server console for the failing table.";
  return status.replaceAll("_", " ");
}
