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

export const dynamic = "force-dynamic";

type Opportunity = {
  id: string;
  created_at?: string;
  title: string;
  company: string | null;
  source_url: string | null;
  raw_description: string;
  summary: string | null;
  location: string | null;
  salary: string | null;
  category: string | null;
  job_type: string | null;
  last_reaction: string | null;
  last_reaction_comment: string | null;
  last_reacted_at: string | null;
};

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

const reactions = [
  { value: "skip", label: "Skip", tone: "red" },
  { value: "maybe", label: "Maybe", tone: "yellow" },
  { value: "cold_apply", label: "Cold apply", tone: "yellow" },
  { value: "investigate", label: "Investigate", tone: "green" },
  { value: "network_in", label: "Network in", tone: "green" },
  { value: "pursue_hard", label: "Jump on it", tone: "green" }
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
  cold_apply: 2,
  investigate: 3,
  network_in: 4,
  pursue_hard: 5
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
      recommendation_reasoning: "Imported from a Signal pull for manual reaction.",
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
  const comment = String(formData.get("comment") ?? "").trim();
  const title = String(formData.get("title") ?? "");
  const company = String(formData.get("company") ?? "");
  const sourceUrl = String(formData.get("sourceUrl") ?? "");

  if (!id || !value) redirect("/?status=reaction_missing");

  await supabase.from("opportunity_events").insert({
    opportunity_id: id,
    event_type: "reaction",
    value,
    metadata: { title, company, sourceUrl, comment: comment || null }
  });

  await supabase
    .from("opportunities")
    .update({
      last_reaction: value,
      last_reaction_comment: comment || null,
      last_reacted_at: new Date().toISOString()
    })
    .eq("id", id);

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
    { data: pullsData }
  ] = await Promise.all([
    supabase
      .from("opportunities")
      .select(
        "id,created_at,title,company,source_url,raw_description,summary,location,salary,category,job_type,last_reaction,last_reaction_comment,last_reacted_at"
      )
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
      .limit(5)
  ]);

  const opportunities = (data ?? []) as Opportunity[];
  const interpretations = (interpretationsData ?? []) as ReactionInterpretation[];
  const ratings = (ratingsData ?? []) as JobRating[];
  const corrections = (correctionsData ?? []) as InterpretationCorrection[];
  const calibrations = (calibrationsData ?? []) as RatingCalibration[];
  const tasteMemory = (tasteMemoryData ?? []) as TasteMemory[];
  const recentPulls = (pullsData ?? []) as JobPull[];
  const selected = opportunities.find((opportunity) => opportunity.id === params.job) ?? opportunities[0];
  const selectedInterpretation = selected
    ? interpretations.find((interpretation) => interpretation.opportunity_id === selected.id)
    : undefined;
  const selectedRating = selected ? ratings.find((rating) => rating.opportunity_id === selected.id) : undefined;
  const selectedCorrections = selectedInterpretation
    ? corrections.filter((correction) => correction.interpretation_id === selectedInterpretation.id)
    : [];
  const selectedCalibration = selected
    ? calibrations.find((calibration) => calibration.opportunity_id === selected.id)
    : undefined;
  const ratingByOpportunity = new Map(ratings.map((rating) => [rating.opportunity_id, rating]));
  const unreviewed = opportunities
    .filter((opportunity) => !opportunity.last_reaction)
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
  const todos = opportunities.filter((opportunity) => isTodoReaction(opportunity.last_reaction));
  const maybeLater = opportunities.filter((opportunity) => opportunity.last_reaction === "maybe");
  const skipped = opportunities.filter((opportunity) => opportunity.last_reaction === "skip");
  const selectedSummary = selected ? cleanSummary(selected) : null;
  const selectedRatingSignals = selectedRating ? primarySignals(selectedRating) : [];
  const defaultLocation = process.env.SIGNAL_DEFAULT_LOCATION ?? "";
  const defaultSalaryMin = process.env.SIGNAL_DEFAULT_SALARY_MIN ?? "";
  const reviewPayload = opportunities.map((opportunity) => {
    const rating = ratingByOpportunity.get(opportunity.id);
    return {
      id: opportunity.id,
      title: opportunity.title,
      company: opportunity.company || "Opportunity",
      sourceUrl: opportunity.source_url,
      location: opportunity.location,
      category: opportunity.category,
      jobType: opportunity.job_type,
      salary: opportunity.salary,
      salaryBasis: opportunity.salary ? `Imported comp basis: ${opportunity.salary}` : null,
      summary: cleanSummary(opportunity),
      description: opportunity.raw_description,
      descriptionLabel: isLikelyTruncated(opportunity.raw_description) ? "Imported description excerpt" : "Description",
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
  const todoCount = todos.length;

  return (
    <main className="shell">
      <section className="topbar">
        <div>
          <p className="eyebrow">Signal</p>
          <h1>Review real opportunities</h1>
        </div>
        <div className="topbar-metrics">
          <div className="mode">{unreviewedCount} unreviewed</div>
          <div className="mode action-count">{todoCount} to-do</div>
        </div>
      </section>

      <Script
        id="signal-jobs-data"
        strategy="beforeInteractive"
        dangerouslySetInnerHTML={{
          __html: `window.__SIGNAL_JOBS__ = ${JSON.stringify(reviewPayload).replace(/</g, "\\u003c")};`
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
    cold_apply: "Cold apply",
    investigate: "Investigate",
    network_in: "Network in",
    pursue_hard: "Jump on it"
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
    form.querySelectorAll("button").forEach((button) => {
      button.disabled = false;
    });
  };
  const markQueueItem = (id, label) => {
    const item = document.querySelector("[data-job-id='" + CSS.escape(id) + "']");
    if (!item) return;
    item.classList.add("reviewed-inline");
    const state = item.querySelector("em");
    if (state) state.textContent = label;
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
    const meta = document.getElementById("role-meta");
    if (meta) {
      meta.replaceChildren();
      [job.location, job.category, job.jobType, job.salaryBasis]
        .filter(Boolean)
        .forEach((value) => {
          const span = document.createElement("span");
          span.textContent = value;
          meta.appendChild(span);
        });
    }
    const summary = document.getElementById("role-summary");
    if (summary) {
      summary.textContent = job.summary || "";
      summary.hidden = !job.summary;
    }
    setValue("reaction-id", job.id);
    setValue("reaction-title", job.title);
    setValue("reaction-company", job.company);
    setValue("reaction-source-url", job.sourceUrl);
    setValue("reaction-comment", "");
    setText("saved-state", job.reaction ? "Saved as " + job.reactionLabel + ". Click another reaction to overwrite." : "No reaction saved yet.");
    const source = document.getElementById("source-cta");
    if (source && job.sourceUrl) source.href = job.sourceUrl;
    setText("description-label", job.descriptionLabel || "Description");
    setText("description-text", job.description || "");
    if (job.rating) {
      setText("signal-action", job.rating.actionLabel);
      setText("signal-reasoning", job.rating.reasoning || "");
      const chips = document.getElementById("signal-chips");
      if (chips) {
        chips.replaceChildren();
        if (job.rating.signals.length === 0) {
          const empty = document.createElement("span");
          empty.className = "muted";
          empty.textContent = "No sharp signal yet.";
          chips.appendChild(empty);
        }
        job.rating.signals.forEach((signal) => {
          const chip = document.createElement("span");
          chip.className = "signal-chip " + signal.tone;
          chip.textContent = signal.label;
          chips.appendChild(chip);
        });
      }
    }
    document.querySelectorAll("[data-job-id]").forEach((link) => {
      link.classList.toggle("active", link.getAttribute("data-job-id") === job.id);
    });
  };
  document.addEventListener("click", (event) => {
    const reactionButton = event.target.closest(".quick-reaction button[name='reaction']");
    if (reactionButton && reactionButton.form) {
      reactionButton.form.dataset.pendingReaction = reactionButton.value;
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
    const comment = document.getElementById("reaction-comment")?.value || "";
    const metadata = {
      title: document.getElementById("reaction-title")?.value || "",
      company: document.getElementById("reaction-company")?.value || "",
      sourceUrl: document.getElementById("reaction-source-url")?.value || ""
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
    }
    fetch("/api/opportunities/" + encodeURIComponent(id) + "/react", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        value,
        comment,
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
  const initialId = location.hash.startsWith("#job-") ? location.hash.slice(5) : null;
  if (initialId && jobs.has(initialId)) renderJob(jobs.get(initialId));
})();
`
        }}
      />

      <details className="import-drawer" open>
        <summary>New pull</summary>
        <div className="import-grid">
          <form action={importJobs} className="pull-form">
            <h2>Target</h2>
            <label>
              Greenhouse boards
              <textarea
                name="greenhouseBoards"
                placeholder="Optional: one board token per line, e.g. stripe, notion, anthropic"
                rows={3}
              />
            </label>
            <label>
              Role targets
              <textarea
                defaultValue={"strategy\nbusiness operations\ncorporate development"}
                name="roleTargets"
                placeholder="One search target per line; optional when Greenhouse boards are set"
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
              <button disabled type="button">Pull suggestions for me</button>
            </div>
          </form>

          <section className="pull-history">
            <h2>Past pulls</h2>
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
          </section>
        </div>
      </details>

      <section className="workspace review-workspace">

        <aside className="queue">
          <h2>Queue</h2>
          {hiddenDuplicateCount > 0 ? <p className="muted">{hiddenDuplicateCount} duplicate listings hidden.</p> : null}
          {opportunities.length === 0 ? <p className="muted">Import or paste jobs to begin.</p> : null}
          {visibleUnreviewed.length > 0 ? <p className="queue-section">Unreviewed</p> : null}
          {visibleUnreviewed.map((opportunity) => (
            <QueueItem
              key={opportunity.id}
              opportunity={opportunity}
              rating={ratingByOpportunity.get(opportunity.id)}
              selectedId={selected?.id}
            />
          ))}
          {todos.length > 0 ? <p className="queue-section todo-section">To-do</p> : null}
          {todos.map((opportunity) => (
            <QueueItem key={opportunity.id} opportunity={opportunity} selectedId={selected?.id} />
          ))}
          {maybeLater.length + skipped.length > 0 ? (
            <details className="reviewed-drawer">
              <summary>Reviewed archive ({maybeLater.length + skipped.length})</summary>
              {maybeLater.map((opportunity) => (
                <QueueItem key={opportunity.id} opportunity={opportunity} selectedId={selected?.id} />
              ))}
              {skipped.map((opportunity) => (
                <QueueItem key={opportunity.id} opportunity={opportunity} selectedId={selected?.id} />
              ))}
            </details>
          ) : null}
        </aside>

        <section className="review">
          {selected ? (
            <>
              <div className="capture-banner" hidden={!params.status} id="capture-banner">
                {params.status ? statusText(params.status) : ""}
              </div>
              <div className="review-head">
                <div>
                  <p className="eyebrow" id="role-company">{selected.company || "Opportunity"}</p>
                  <h2 id="role-title">{selected.title}</h2>
                </div>
                <div className={selected.last_reaction ? "action reviewed" : "action"} id="role-action">
                  {selected.last_reaction ? labelFor(selected.last_reaction) : "Unreviewed"}
                </div>
              </div>

              <div className="meta" id="role-meta">
                {selected.location ? <span>{selected.location}</span> : null}
                {selected.category ? <span>{selected.category}</span> : null}
                {selected.job_type ? <span>{selected.job_type}</span> : null}
                {selected.salary ? <span>Imported comp basis: {selected.salary}</span> : null}
              </div>

              <p className="summary" id="role-summary" hidden={!selectedSummary}>{selectedSummary}</p>

              <form action={reactToJob} className="quick-reaction">
                <input id="reaction-id" name="id" type="hidden" value={selected.id} />
                <input id="reaction-title" name="title" type="hidden" value={selected.title} />
                <input id="reaction-company" name="company" type="hidden" value={selected.company ?? ""} />
                <input id="reaction-source-url" name="sourceUrl" type="hidden" value={selected.source_url ?? ""} />
                <label>
                  Quick note
                  <textarea
                    defaultValue={selected.last_reaction_comment ?? ""}
                    id="reaction-comment"
                    name="comment"
                    placeholder="Optional: one sentence on why"
                    rows={2}
                  />
                </label>
                <p className="saved-state" id="saved-state">
                  {selected.last_reaction
                    ? `Saved as ${labelFor(selected.last_reaction)}. Click another reaction to overwrite.`
                    : "No reaction saved yet."}
                </p>
                <div className="reaction-grid">
                  {reactions.map((reaction) => (
                    <button className={`reaction ${reaction.tone}`} key={reaction.value} name="reaction" value={reaction.value}>
                      {reaction.label}
                    </button>
                  ))}
                </div>
              </form>

              {selectedRating ? (
                <section className="job-rating-panel">
                  <h3>Signal glance</h3>
                  <div className="signal-call">
                    <strong id="signal-action">{labelFor(selectedRating.suggested_action)}</strong>
                  </div>
                  <p id="signal-reasoning">{selectedRating.reasoning}</p>
                  <div className="signal-chips" id="signal-chips">
                    {selectedRatingSignals.length > 0 ? (
                      selectedRatingSignals.map((signal) => (
                        <span className={`signal-chip ${signal.tone}`} key={`${signal.tone}-${signal.label}`}>
                          {signal.label}
                        </span>
                      ))
                    ) : (
                      <span className="muted">No sharp signal yet.</span>
                    )}
                  </div>
                </section>
              ) : null}

              {selected.source_url ? (
                <a className="source-cta" href={selected.source_url} id="source-cta" rel="noreferrer" target="_blank">
                  Open full JD
                </a>
              ) : (
                <p className="source-warning">No source URL available. This job should not be reviewed.</p>
              )}

              {selected.last_reaction ? (
                <section className="captured-feedback">
                  <h3>Feedback captured</h3>
                  <p>
                    <strong>{labelFor(selected.last_reaction)}</strong>
                    {selected.last_reacted_at ? ` saved ${formatTimestamp(selected.last_reacted_at)}` : " saved"}
                  </p>
                  {selected.last_reaction_comment ? <blockquote>{selected.last_reaction_comment}</blockquote> : null}
                </section>
              ) : null}

              <details className="full-description">
                <summary id="description-label">{isLikelyTruncated(selected.raw_description) ? "Imported description excerpt" : "Description"}</summary>
                <p className="description" id="description-text">{selected.raw_description}</p>
                {selected.source_url && isLikelyTruncated(selected.raw_description) ? (
                  <p className="muted">Use the source link for the complete original listing.</p>
                ) : null}
              </details>
            </>
          ) : (
            <div className="empty">
              <h2>No jobs yet</h2>
              <p>Import from Adzuna or paste a role to start collecting reactions.</p>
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
  return reaction === "cold_apply" || reaction === "investigate" || reaction === "network_in" || reaction === "pursue_hard";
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
  if (value === "overestimated") return "Signal overestimated your interest";
  if (value === "underestimated") return "Signal underestimated your interest";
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
  return trimmed.endsWith("â¦") || trimmed.endsWith("…") || trimmed.length < 1200;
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
  return status.replaceAll("_", " ");
}
