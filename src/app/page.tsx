import { redirect } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { interpretReaction } from "@/lib/reaction-interpretation";
import { memoryPatchesFromInterpretation } from "@/lib/taste-memory";
import { rateJob } from "@/lib/job-rating";
import {
  createEmbedding,
  embeddingModel,
  hashContent,
  interpretationEmbeddingText,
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

async function embedInterpretation(
  interpretationId: string,
  interpretation: {
    reaction: string;
    comment?: string | null;
    positiveSignals: string[];
    negativeSignals: string[];
    openQuestions: string[];
    inferredSummary: string;
  }
) {
  if (!process.env.OPENAI_API_KEY) return;

  const content = interpretationEmbeddingText(interpretation);
  const contentHash = hashContent(content);
  const embedding = await createEmbedding(content);

  await supabase.from("reaction_interpretation_embeddings").upsert({
    interpretation_id: interpretationId,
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
    salary: opportunity.salary,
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

async function rerateOpenQueue(tasteMemory: TasteMemoryForRating[], reactedOpportunityId: string) {
  const { data } = await supabase
    .from("opportunities")
    .select("*")
    .is("last_reaction", null)
    .not("source_url", "is", null)
    .neq("id", reactedOpportunityId)
    .order("created_at", { ascending: false })
    .limit(8);

  for (const opportunity of (data ?? []) as Opportunity[]) {
    await upsertJobRating(opportunity, tasteMemory);
  }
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

  const query = String(formData.get("query") ?? "").trim();
  const location = String(formData.get("location") ?? "").trim();
  const page = Math.max(Number(formData.get("page") ?? 1), 1);
  const limit = Math.min(Math.max(Number(formData.get("limit") ?? 20), 1), 50);
  const salaryMin = String(formData.get("salaryMin") ?? "").trim();
  const country = process.env.ADZUNA_COUNTRY || "us";
  const params = new URLSearchParams({
    app_id: env("ADZUNA_APP_ID"),
    app_key: env("ADZUNA_APP_KEY"),
    results_per_page: String(limit),
    "content-type": "application/json"
  });

  if (query) params.set("what", query);
  if (location) params.set("where", location);
  if (salaryMin) params.set("salary_min", salaryMin);

  const response = await fetch(`https://api.adzuna.com/v1/api/jobs/${country}/search/${page}?${params.toString()}`, {
    headers: { Accept: "application/json" },
    cache: "no-store"
  });

  if (!response.ok) redirect("/?status=import_failed");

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

  const rows =
    payload.results?.filter((job) => Boolean(job.redirect_url)).map((job) => ({
      title: job.title || "Untitled role",
      company: job.company?.display_name || null,
      source_url: job.redirect_url || null,
      raw_description: job.description || "No description provided.",
      summary: (job.description || "No description provided.").slice(0, 280),
      recommended_action: "unreviewed",
      recommendation_reasoning: "Imported from Adzuna for manual reaction.",
      external_source: "adzuna",
      external_id: job.id || job.redirect_url || `${job.company?.display_name}-${job.title}`,
      location: job.location?.display_name || job.location?.area?.join(", ") || null,
      salary: salary(job),
      category: job.category?.label || job.category?.tag || null,
      job_type: [job.contract_time, job.contract_type].filter(Boolean).join(", ") || null,
      published_at: job.created || null,
      normalized: {
        source: "adzuna",
        category: job.category ?? null,
        contractTime: job.contract_time ?? null,
        contractType: job.contract_type ?? null,
        salaryMin: job.salary_min ?? null,
        salaryMax: job.salary_max ?? null,
        location: job.location ?? null
      }
    })) ?? [];

  if (rows.length > 0) {
    await supabase.from("opportunities").upsert(rows, {
      onConflict: "external_source,external_id",
      ignoreDuplicates: true
    });

    try {
      const externalIds = rows.map((row) => row.external_id);
      const { data: importedOpportunities } = await supabase
        .from("opportunities")
        .select("*")
        .eq("external_source", "adzuna")
        .in("external_id", externalIds)
        .limit(20);
      const tasteMemory = await latestTasteMemory();
      for (const opportunity of (importedOpportunities ?? []) as Opportunity[]) {
        await embedOpportunity(opportunity);
        await upsertJobRating(opportunity, tasteMemory);
      }
    } catch (error) {
      console.warn(`Import learning update failed. ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  redirect(`/?status=imported_${rows.length}`);
}

async function addManualJob(formData: FormData) {
  "use server";

  const title = String(formData.get("title") ?? "").trim();
  const company = String(formData.get("company") ?? "").trim();
  const rawDescription = String(formData.get("rawDescription") ?? "").trim();

  if (!title || !rawDescription) redirect("/?status=manual_missing");

  const { data } = await supabase
    .from("opportunities")
    .insert({
      title,
      company: company || null,
      raw_description: rawDescription,
      summary: rawDescription.slice(0, 280),
      recommended_action: "unreviewed",
      recommendation_reasoning: "Added manually for reaction.",
      normalized: { source: "manual" },
      external_source: "manual",
      external_id: crypto.randomUUID()
    })
    .select("*")
    .single();

  if (data) {
    try {
      const tasteMemory = await latestTasteMemory();
      await embedOpportunity(data as Opportunity);
      await upsertJobRating(data as Opportunity, tasteMemory);
    } catch (error) {
      console.warn(`Manual job learning update failed. ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  redirect(data?.id ? `/?job=${data.id}&status=saved` : "/?status=saved");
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

  const { data: event } = await supabase.from("opportunity_events").insert({
    opportunity_id: id,
    event_type: "reaction",
    value,
    metadata: { title, company, sourceUrl, comment: comment || null }
  }).select("id").single();

  await supabase
    .from("opportunities")
    .update({
      last_reaction: value,
      last_reaction_comment: comment || null,
      last_reacted_at: new Date().toISOString()
    })
    .eq("id", id);

  const { data: opportunity } = await supabase
    .from("opportunities")
    .select("*")
    .eq("id", id)
    .single();

  const interpretation = await interpretReaction({
    reaction: value,
    comment,
    title,
    company,
    description: opportunity?.raw_description
  });

  const { data: insertedInterpretation } = await supabase.from("reaction_interpretations").insert({
    opportunity_id: id,
    event_id: event?.id ?? null,
    reaction: value,
    comment: comment || null,
    positive_signals: interpretation.positiveSignals,
    negative_signals: interpretation.negativeSignals,
    open_questions: interpretation.openQuestions,
    inferred_summary: interpretation.inferredSummary,
    confidence: interpretation.confidence,
    provider: interpretation.provider
  }).select("id").single();

  for (const patch of memoryPatchesFromInterpretation({
    reaction: value,
    comment,
    positiveSignals: interpretation.positiveSignals,
    negativeSignals: interpretation.negativeSignals,
    openQuestions: interpretation.openQuestions,
    inferredSummary: interpretation.inferredSummary
  })) {
    await supabase.rpc("upsert_taste_memory", {
      p_signal: patch.signal,
      p_direction: patch.direction,
      p_confidence_delta: patch.confidenceDelta,
      p_latest_evidence: patch.evidence
    });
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

  if (opportunity) {
    try {
      await embedOpportunity(opportunity as Opportunity);
      if (insertedInterpretation?.id) {
        await embedInterpretation(insertedInterpretation.id, {
          reaction: value,
          comment,
          positiveSignals: interpretation.positiveSignals,
          negativeSignals: interpretation.negativeSignals,
          openQuestions: interpretation.openQuestions,
          inferredSummary: interpretation.inferredSummary
        });
      }
      const tasteMemory = await latestTasteMemory();
      await upsertJobRating(opportunity as Opportunity, tasteMemory);
      await rerateOpenQueue(tasteMemory, id);
    } catch (error) {
      console.warn(`Realtime learning update failed. ${error instanceof Error ? error.message : String(error)}`);
    }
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
  const { data } = await supabase
    .from("opportunities")
    .select("*")
    .order("last_reacted_at", { ascending: true, nullsFirst: true })
    .order("created_at", { ascending: false });
  const { data: interpretationsData } = await supabase
    .from("reaction_interpretations")
    .select("*")
    .order("created_at", { ascending: false });
  const { data: ratingsData } = await supabase.from("job_ratings").select("*");
  const { data: correctionsData } = await supabase
    .from("interpretation_corrections")
    .select("*")
    .order("created_at", { ascending: false });
  const { data: calibrationsData } = await supabase.from("rating_calibrations").select("*");
  const { data: tasteMemoryData } = await supabase
    .from("taste_memory")
    .select("*")
    .eq("status", "active")
    .order("confidence", { ascending: false })
    .limit(8);

  const opportunities = (data ?? []) as Opportunity[];
  const interpretations = (interpretationsData ?? []) as ReactionInterpretation[];
  const ratings = (ratingsData ?? []) as JobRating[];
  const corrections = (correctionsData ?? []) as InterpretationCorrection[];
  const calibrations = (calibrationsData ?? []) as RatingCalibration[];
  const tasteMemory = (tasteMemoryData ?? []) as TasteMemory[];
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
  const patterns = summarizePatterns(interpretations);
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
  const learningSummary = summarizeLearning(tasteMemory, calibrations, corrections);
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

      <section className="workspace review-workspace">
        <aside className="source-panel">
          <form action={importJobs}>
            <h2>Import jobs</h2>
            <label>
              Search
              <input name="query" />
            </label>
            <label>
              Location
              <input name="location" />
            </label>
            <div className="form-row">
              <label>
                Page
                <input defaultValue="1" min="1" name="page" type="number" />
              </label>
              <label>
                Limit
                <input defaultValue="20" max="50" min="1" name="limit" type="number" />
              </label>
            </div>
            <label>
              Salary minimum
              <input name="salaryMin" />
            </label>
            <button>Import jobs</button>
          </form>

          <form action={addManualJob}>
            <h2>Paste one</h2>
            <label>
              Role
              <input name="title" required />
            </label>
            <label>
              Company
              <input name="company" />
            </label>
            <label>
              Description
              <textarea name="rawDescription" required rows={8} />
            </label>
            <button>Save pasted job</button>
          </form>
          {params.status ? <p className="status">{statusText(params.status)}</p> : null}
          <section className="patterns-panel">
            <h2>Patterns</h2>
            {patterns.length === 0 ? <p className="muted">React to jobs to start building signal memory.</p> : null}
            {patterns.map((pattern) => (
              <div className="pattern" key={pattern.label}>
                <strong>{pattern.label}</strong>
                <span>{pattern.count} mentions</span>
              </div>
            ))}
          </section>
          <section className="patterns-panel">
            <h2>Taste memory</h2>
            {tasteMemory.length === 0 ? <p className="muted">No durable memory yet.</p> : null}
            {tasteMemory.map((memory) => (
              <div className="pattern" key={memory.id}>
                <strong>{memory.signal}</strong>
                <span>
                  {memory.direction} · {memory.evidence_count} evidence · {Math.round(memory.confidence * 100)}%
                </span>
              </div>
            ))}
          </section>
          <section className="patterns-panel">
            <h2>Learning check</h2>
            {learningSummary.map((item) => (
              <div className="pattern" key={item.label}>
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </div>
            ))}
          </section>
        </aside>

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
              {params.status ? <div className="capture-banner">{statusText(params.status)}</div> : null}
              <div className="review-head">
                <div>
                  <p className="eyebrow">{selected.company || "Opportunity"}</p>
                  <h2>{selected.title}</h2>
                </div>
                <div className={selected.last_reaction ? "action reviewed" : "action"}>
                  {selected.last_reaction ? labelFor(selected.last_reaction) : "Unreviewed"}
                </div>
              </div>

              <div className="meta">
                {selected.location ? <span>{selected.location}</span> : null}
                {selected.category ? <span>{selected.category}</span> : null}
                {selected.job_type ? <span>{selected.job_type}</span> : null}
                {selected.salary ? <span>Adzuna est. comp: {selected.salary}</span> : null}
              </div>

              <p className="summary">{selected.summary}</p>

              <form action={reactToJob} className="quick-reaction">
                <input name="id" type="hidden" value={selected.id} />
                <input name="title" type="hidden" value={selected.title} />
                <input name="company" type="hidden" value={selected.company ?? ""} />
                <input name="sourceUrl" type="hidden" value={selected.source_url ?? ""} />
                <label>
                  Quick note
                  <textarea
                    defaultValue={selected.last_reaction_comment ?? ""}
                    name="comment"
                    placeholder="Optional: one sentence on why"
                    rows={2}
                  />
                </label>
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
                  <h3>Signal pre-rating</h3>
                  <p>
                    Suggested action: <strong>{labelFor(selectedRating.suggested_action)}</strong> ·{" "}
                    {Math.round(selectedRating.confidence * 100)}% confidence
                  </p>
                  <div className="signal-chips">
                    {selectedRating.negative_signals.slice(0, 2).map((signal) => (
                      <span className="signal-chip risk" key={signal}>{signal}</span>
                    ))}
                    {selectedRating.positive_signals.slice(0, 2).map((signal) => (
                      <span className="signal-chip fit" key={signal}>{signal}</span>
                    ))}
                  </div>
                  {selected.last_reaction ? (
                    <div className="calibration">
                      <strong>Calibration</strong>
                      {selectedCalibration ? (
                        <span>
                          Signal suggested {labelFor(selectedCalibration.suggested_action)}. You chose{" "}
                          {labelFor(selectedCalibration.actual_reaction)}. Result:{" "}
                          {calibrationLabel(selectedCalibration.calibration)}.
                        </span>
                      ) : (
                        <span>Pending recalculation from your latest reaction.</span>
                      )}
                    </div>
                  ) : (
                    <p className="muted">Calibration starts after you react.</p>
                  )}
                  <details>
                    <summary>Signal details</summary>
                    <p>{selectedRating.reasoning}</p>
                    <div className="interpretation-grid">
                      <SignalList title="Why it may fit" items={selectedRating.positive_signals} />
                      <SignalList title="Risks" items={selectedRating.negative_signals} />
                      <SignalList title="Check in source JD" items={selectedRating.questions_to_check} />
                    </div>
                    <p className="muted">Powered by: {selectedRating.provider === "openai" ? "OpenAI" : "local heuristic"}</p>
                  </details>
                </section>
              ) : null}

              {selected.source_url ? (
                <a className="source-cta" href={selected.source_url} rel="noreferrer" target="_blank">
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

              {selectedInterpretation ? (
                <section className="interpretation-panel">
                  <h3>Signal interpretation</h3>
                  <p>{selectedInterpretation.inferred_summary}</p>
                  <div className="interpretation-grid">
                    <SignalList title="Positive signals" items={selectedInterpretation.positive_signals} />
                    <SignalList title="Negative signals" items={selectedInterpretation.negative_signals} />
                    <SignalList title="Open questions" items={selectedInterpretation.open_questions} />
                  </div>
                  <p className="muted">Confidence: {Math.round(selectedInterpretation.confidence * 100)}%</p>
                  <p className="muted">Powered by: {selectedInterpretation.provider === "openai" ? "OpenAI" : "local heuristic"}</p>
                  <form action={correctInterpretation} className="correction-form">
                    <input name="interpretationId" type="hidden" value={selectedInterpretation.id} />
                    <input name="opportunityId" type="hidden" value={selected.id} />
                    <label>
                      Correct this interpretation
                      <input name="note" placeholder="Optional note for future learning" />
                    </label>
                    <div className="correction-actions">
                      {correctionOptions.map((option) => (
                        <button key={option.value} name="correction" value={option.value}>
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </form>
                  {selectedCorrections.length > 0 ? (
                    <div className="correction-history">
                      <strong>Correction history</strong>
                      {selectedCorrections.map((correction) => (
                        <span key={correction.id}>
                          {correctionLabel(correction.correction)}
                          {correction.note ? `: ${correction.note}` : ""}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}

              <details className="full-description">
                <summary>{isLikelyTruncated(selected.raw_description) ? "Imported description excerpt" : "Description"}</summary>
                <p className="description">{selected.raw_description}</p>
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
      href={`/?job=${opportunity.id}`}
    >
      <strong>{opportunity.title}</strong>
      <span>{opportunity.company || "Unknown company"}</span>
      <em>
        {opportunity.last_reaction
          ? labelFor(opportunity.last_reaction)
          : rating
            ? `${labelFor(rating.suggested_action)} - ${Math.round(rating.confidence * 100)}%`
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
  if (status === "saved") return "Saved pasted job.";
  if (status === "import_failed") return "Import failed.";
  if (status === "correction_missing") return "Correction was missing required data.";
  return status.replaceAll("_", " ");
}
