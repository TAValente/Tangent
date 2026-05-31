import Link from "next/link";
import Script from "next/script";
import { fetchVectorAdminReport } from "@/lib/vector-ingest-bridge";
import { supabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

type AnyRow = Record<string, any>;

async function supabaseCount(table: string, filters?: (query: any) => any) {
  try {
    let query = supabase.from(table).select("*", { count: "exact", head: true });
    if (filters) query = filters(query);
    const { count, error } = await query;
    if (error) return { value: null, error: error.message };
    return { value: count ?? 0, error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function supabaseMaybeLatest(table: string, columns: string, orderBy = "created_at") {
  try {
    const { data, error } = await supabase.from(table).select(columns).order(orderBy, { ascending: false }).limit(1).maybeSingle();
    if (error) return { value: null, error: error.message };
    return { value: data, error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function supabaseRows(table: string, columns: string, options?: { orderBy?: string; limit?: number }) {
  try {
    let query = supabase.from(table).select(columns);
    if (options?.orderBy) query = query.order(options.orderBy, { ascending: false });
    if (options?.limit) query = query.limit(options.limit);
    const { data, error } = await query;
    if (error) return { value: null, error: error.message };
    return { value: data ?? [], error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function appDbPipelineMetrics() {
  const jobs = await supabaseCount("jobs");
  const feedReadyJobs = await supabaseCount("jobs", (q) => q.eq("feed_ready", true));
  const rawRecords = await supabaseCount("job_raw_records");
  const completedQueries = await supabaseCount("job_search_queries", (q) => q.eq("source", "serpapi_google_jobs").eq("status", "success"));
  const cheapPassed = await supabaseCount("jobs", (q) => q.eq("cheap_filter_status", "passed"));
  const enrichmentCandidates = await supabaseCount("jobs", (q) => q.eq("enrichment_candidate_status", "candidate"));
  const parsedJobs = await supabaseCount("jobs", (q) => q.not("enriched_at", "is", null));
  const feedReadyWithRoleSummary = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).not("role_summary", "is", null));
  const feedReadyMissingRoleSummary = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).is("role_summary", null));
  const feedReadyWithCompanySummary = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).not("company_summary", "is", null));
  const feedReadyMissingCompanySummary = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).is("company_summary", null));
  const reliableCompJobs = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).in("compensation_confidence", ["high", "medium"]).not("compensation_summary", "is", null));
  const unreliableCompJobs = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).or("compensation_confidence.eq.low,compensation_summary.is.null"));
  const unknownWorkArrangementJobs = await supabaseCount("jobs", (q) => q.eq("feed_ready", true).eq("work_arrangement", "unknown"));
  const parseCacheHits = await supabaseCount("paid_compute_runs", (q) => q.eq("compute_type", "jd_parse").eq("status", "skipped_cache_hit"));
  const parseFailures = await supabaseCount("paid_compute_runs", (q) => q.eq("compute_type", "jd_parse").eq("status", "error"));
  const hydrationFailures = await supabaseCount("jobs", (q) => q.eq("hydration_status", "error"));
  const calibrationBatches = await supabaseCount("calibration_batches");
  const vectorOpportunities = await supabaseCount("opportunities", (q) => q.in("external_source", ["supabase_jobs", "vector_ingest"]));
  const embeddings = await supabaseCount("job_embeddings");
  const opportunityEmbeddings = await supabaseCount("opportunity_embeddings");
  const latestEmbedding = await supabaseMaybeLatest("job_embeddings", "job_id,model,created_at", "created_at");
  const latestImportRun = await supabaseMaybeLatest("ats_ingestion_runs", "id,created_at,source,query,location,metrics");
  const latestPipelineRun = await supabaseMaybeLatest("inventory_pipeline_runs", "id,stage,status,started_at,finished_at,metrics,error_message", "started_at");
  const latestCalibrationBatch = await supabaseMaybeLatest(
    "calibration_batches",
    "id,method,model,prompt_version,methodology,methodology_summary,batch_methodology_notes,candidate_count,eligible_count,finalist_count,selected_count,rejected_finalists,inventory_warnings,estimated_input_tokens,estimated_output_tokens,estimated_cost_usd,hard_thresholds_respected,target_profile,status,created_at",
    "created_at"
  );
  let latestCalibrationItems = { value: [] as AnyRow[], error: null as string | null };
  let latestCalibrationFinalists = { value: [] as AnyRow[], error: null as string | null };
  let latestBatchFeedback = { value: [] as AnyRow[], error: null as string | null };
  const latestBatch = latestCalibrationBatch.value as AnyRow | null;
  if (latestBatch?.id) {
    const { data: itemData, error: itemError } = await supabase
      .from("calibration_batch_items")
      .select("rank,selection_mode,taste_question,probed_dimensions,expected_reaction_hypothesis,reason_selected,predicted_information_gain,contrast_pair_job_id,threshold_check,jobs(id,title,company_name,location,role_family,work_arrangement,compensation_confidence,location_confidence,source_confidence)")
      .eq("batch_id", latestBatch.id)
      .order("rank", { ascending: true });
    latestCalibrationItems = { value: itemData ?? [], error: itemError?.message ?? null };
    const { data: finalistData, error: finalistError } = await supabase
      .from("calibration_batch_finalists")
      .select("rank,selected,finalist_reason,rejection_reason,finalist_metadata,jobs(id,title,company_name,role_family,work_arrangement)")
      .eq("batch_id", latestBatch.id)
      .order("rank", { ascending: true })
      .limit(80);
    latestCalibrationFinalists = { value: finalistData ?? [], error: finalistError?.message ?? null };
    const { data: feedbackData, error: feedbackError } = await supabase
      .from("calibration_batch_feedback")
      .select("verdict,comment,created_at")
      .eq("batch_id", latestBatch.id)
      .order("created_at", { ascending: false })
      .limit(10);
    latestBatchFeedback = { value: feedbackData ?? [], error: feedbackError?.message ?? null };
  }
  const readinessBreakdowns = await supabaseRows("jobs", "feed_ready,work_arrangement,role_family,parsed_seniority,salary_max,salary_min,location,compensation_confidence", { limit: 5000 });
  const jobsWithEmbeddings =
    jobs.value === null || embeddings.value === null
      ? null
      : Math.min(jobs.value, embeddings.value);
  return {
    source: "Supabase canonical DB",
    jobs,
    feedReadyJobs,
    rawRecords,
    completedQueries,
    cheapPassed,
    enrichmentCandidates,
    parsedJobs,
    feedReadyWithRoleSummary,
    feedReadyMissingRoleSummary,
    feedReadyWithCompanySummary,
    feedReadyMissingCompanySummary,
    reliableCompJobs,
    unreliableCompJobs,
    unknownWorkArrangementJobs,
    parseCacheHits,
    parseFailures,
    hydrationFailures,
    calibrationBatches,
    vectorOpportunities,
    embeddings,
    opportunityEmbeddings,
    jobsWithEmbeddings,
    jobsMissingEmbeddings:
      jobs.value === null || jobsWithEmbeddings === null
        ? null
        : Math.max(0, jobs.value - jobsWithEmbeddings),
    latestEmbedding,
    latestImportRun,
    latestPipelineRun,
    latestCalibrationBatch,
    latestCalibrationItems,
    latestCalibrationFinalists,
    latestBatchFeedback,
    readinessBreakdowns
  };
}

function readinessSummary(rows: AnyRow[] | null) {
  const summary: Record<string, number> = {
    "feed_ready_100k": 0,
    "feed_ready_150k": 0,
    "feed_ready_200k": 0,
    remote: 0,
    hybrid: 0,
    onsite: 0,
    unknown_work: 0
  };
  const byFamily: Record<string, number> = {};
  const bySeniority: Record<string, number> = {};
  for (const row of rows ?? []) {
    if (!row.feed_ready) continue;
    const salary = Number(row.salary_max ?? row.salary_min ?? 0);
    if (salary >= 100000 || row.compensation_confidence === "high") summary.feed_ready_100k += 1;
    if (salary >= 150000 || row.compensation_confidence === "high") summary.feed_ready_150k += 1;
    if (salary >= 200000) summary.feed_ready_200k += 1;
    const work = row.work_arrangement || "unknown";
    summary[work === "unknown" ? "unknown_work" : work] = (summary[work === "unknown" ? "unknown_work" : work] ?? 0) + 1;
    const family = row.role_family || "unknown";
    const seniority = row.parsed_seniority || "unknown";
    byFamily[family] = (byFamily[family] ?? 0) + 1;
    bySeniority[seniority] = (bySeniority[seniority] ?? 0) + 1;
  }
  const list = (obj: Record<string, number>) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([source, count]) => ({ source, count }));
  return { summary, byFamily: list(byFamily), bySeniority: list(bySeniority) };
}

function fmt(value: any) {
  if (value === null || value === undefined || value === "") return "unknown";
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(1);
  return String(value);
}

function pct(value: any) {
  return value === null || value === undefined ? "unknown" : `${fmt(value)}%`;
}

function MetricCard({ label, value, source, note }: { label: string; value: any; source?: string; note?: string }) {
  return (
    <div className="admin-metric">
      <span>{label}</span>
      <strong>{fmt(value)}</strong>
      {source ? <small>{source}</small> : null}
      {note ? <em>{note}</em> : null}
    </div>
  );
}

function SourceBadge({ children }: { children: string }) {
  return <span className="source-badge">{children}</span>;
}

function WarningList({ warnings }: { warnings?: string[] }) {
  if (!warnings?.length) return <span className="ok-text">No obvious warnings</span>;
  return <span className="warning-text">{warnings.join("; ")}</span>;
}

function JsonBlock({ value }: { value: unknown }) {
  return <pre className="json-block">{JSON.stringify(value, null, 2)}</pre>;
}

function RowList({ rows, labelKey = "source", valueKey = "count" }: { rows?: AnyRow[]; labelKey?: string; valueKey?: string }) {
  if (!rows?.length) return <p className="muted">No rows.</p>;
  return (
    <ul className="compact-list">
      {rows.map((row, index) => (
        <li key={`${row[labelKey] ?? index}-${index}`}>
          <span>{fmt(row[labelKey])}{row.status ? ` / ${row.status}` : ""}{row.scrape_status ? ` / ${row.scrape_status}` : ""}</span>
          <strong>{fmt(row[valueKey])}</strong>
        </li>
      ))}
    </ul>
  );
}

function numberClass(value: any, lowIsBad = false) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "";
  if (lowIsBad && numeric < 40) return "bad";
  if (!lowIsBad && numeric > 60) return "bad";
  return "";
}

export default async function AdminPage() {
  const [report, appDb] = await Promise.all([fetchVectorAdminReport(200), appDbPipelineMetrics()]);
  const overview = report.overview ?? {};
  const pipeline = report.pipeline_health ?? {};
  const inventory = overview.inventory ?? {};
  const discretion = overview.discretion ?? {};
  const taste = overview.taste ?? {};
  const paidCompute = report.paid_compute ?? {};
  const targetProfile = report.target_profile ?? {};
  const configuredCompFloor = Number(targetProfile.target_comp_floor ?? 0);
  const configuredFeedFloor = Number(targetProfile.feed_candidate_floor ?? 0);
  const profile = report.taste_profile ?? {};
  const health = report.session_health ?? {};
  const stages = pipeline.stages ?? [];
  const pipelineQuality = pipeline.quality ?? {};
  const canonicalReadiness = readinessSummary(appDb.readinessBreakdowns.value as AnyRow[] | null);
  const latestCalibration = appDb.latestCalibrationBatch.value as AnyRow | null;

  const actionButtons = [
    ["rebuild_taste_profile", "Rebuild Taste Profile", "Recompute profile/session health from existing reactions."],
    ["rebuild_calibration_set", "Rebuild Calibration Set", "Generate calibration recommendations and events."],
    ["select_next_jobs", "Select Next Jobs", "Run the next-job selector and record events."],
    ["reset_taste_profile", "Reset Taste Profile", "Clears profile and session health. Keeps reactions and jobs."],
    ["clear_reactions", "Clear Reactions", "Clears reactions, profile, session health, and recommendation events. Keeps jobs."],
    ["full_user_reset", "Full One-User Reset", "Clears user interaction state only. Never deletes ingested jobs."]
  ];

  return (
    <main className="admin-page">
      <Script
        id="admin-cockpit-js"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-admin-action]");
  if (!button) return;
  const action = button.getAttribute("data-admin-action");
  const label = button.textContent.trim();
  const destructive = button.hasAttribute("data-destructive");
  if (destructive && !confirm(label + "? This will not delete ingested jobs.")) return;
  if (!destructive && button.hasAttribute("data-confirm") && !confirm(label + "?")) return;
  const status = document.getElementById("admin-action-status");
  status.textContent = "Running " + label + "...";
  button.disabled = true;
  try {
    const response = await fetch("/api/admin/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, limit: 30 })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Action failed");
    status.textContent = label + " complete. Refreshing...";
    location.reload();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    button.disabled = false;
  }
});
document.addEventListener("change", (event) => {
  const select = event.target.closest("[data-table-filter]");
  if (!select) return;
  const target = select.getAttribute("data-table-filter");
  const value = select.value;
  document.querySelectorAll("[data-filter-table='" + target + "'] tbody tr").forEach((row) => {
    row.hidden = value !== "all" && !String(row.getAttribute("data-flags") || "").split(" ").includes(value);
  });
});
          `
        }}
      />

      <header className="admin-header">
        <div>
          <p className="eyebrow">Tangent internal cockpit</p>
          <h1>Admin / Debug</h1>
          <p className="muted">
            Built for loop debugging, not polished analytics. Supabase is the canonical source of truth; SQLite is legacy/local cache until migration is complete.
          </p>
        </div>
        <div className="admin-header-actions">
          <Link href="/">Back to feed</Link>
          <a href="/api/admin/debug-report">Export Debug Report</a>
        </div>
      </header>

      <section className="admin-section">
        <div className="section-head">
          <h2>System Overview</h2>
          <SourceBadge>Supabase canonical + SQLite legacy report</SourceBadge>
        </div>
        <p className="muted">Canonical live state is Supabase. Legacy SQLite report remains visible below only to expose migration gaps: {report.source_of_truth_note}</p>
        <div className="admin-grid three">
          <div>
            <h3>Current Threshold Profile</h3>
            <div className="metric-grid">
              <MetricCard label="Comp floor" value={targetProfile.target_comp_floor ? `$${Number(targetProfile.target_comp_floor).toLocaleString()}` : "unknown"} />
              <MetricCard label="Target locations" value={(targetProfile.target_locations ?? []).join(", ")} />
              <MetricCard label="Seniority floor" value={targetProfile.target_seniority_floor} />
              <MetricCard label="Role families" value={(targetProfile.preferred_role_families ?? []).join(", ")} />
            </div>
          </div>
          <div>
            <h3>Inventory Loop</h3>
            <div className="metric-grid">
              <MetricCard label="Total jobs" value={inventory.total_jobs} />
              <MetricCard label="Hydrated jobs" value={inventory.hydrated_jobs} />
              <MetricCard label="Salary info" value={inventory.jobs_with_salary_info} />
              <MetricCard label="Above current comp floor" value={inventory.jobs_above_comp_floor} />
              <MetricCard label="Matching target geography" value={inventory.jobs_matching_target_geography} />
              <MetricCard label="Passing threshold constraints" value={inventory.passing_threshold_constraints} />
              <MetricCard label="Feed candidates" value={inventory.feed_candidates} />
            </div>
          </div>
          <div>
            <h3>Discretion Loop</h3>
            <div className="metric-grid">
              <MetricCard label="Recommendation events" value={discretion.total_recommendation_events} />
              <MetricCard label="Recent jobs shown" value={discretion.recent_jobs_shown} />
              <MetricCard label="Avg fit" value={discretion.average_predicted_fit_score} />
              <MetricCard label="Avg information gain" value={discretion.average_predicted_information_gain} />
              <MetricCard label="Avg trust risk" value={discretion.average_predicted_trust_risk} />
            </div>
          </div>
          <div>
            <h3>Taste Loop</h3>
            <div className="metric-grid">
              <MetricCard label="Reactions" value={taste.reaction_count} />
              <MetricCard label="Reacted jobs" value={taste.reacted_jobs_count} />
              <MetricCard label="Saved / pursued" value={`${fmt(taste.saved_jobs)} / ${fmt(taste.pursued_jobs)}`} />
              <MetricCard label="Skipped / hide similar" value={`${fmt(taste.skipped_jobs)} / ${fmt(taste.hide_similar_count)}`} />
              <MetricCard label="Profile dimensions" value={taste.user_profile_dimensions_populated} />
              <MetricCard label="Session health" value={taste.latest_session_health_score} />
            </div>
          </div>
        </div>
      </section>

      <section className="admin-section">
        <div className="section-head">
          <div>
            <h2>Inventory Pipeline Health</h2>
            <p className="muted">Question: where is the job inventory pipeline failing or starving the feed?</p>
          </div>
          <SourceBadge>{pipeline.source ?? "mixed sources"}</SourceBadge>
        </div>
        <div className="admin-grid two">
          <div>
            <h3>Paid Compute Safety</h3>
            <div className="metric-grid">
              <MetricCard label="Canonical jobs" value={appDb.jobs.value} source="Supabase jobs" note={appDb.jobs.error ?? undefined} />
              <MetricCard label="Raw records cached" value={appDb.rawRecords.value} source="Supabase job_raw_records" note={appDb.rawRecords.error ?? undefined} />
              <MetricCard label="SerpApi queries completed" value={appDb.completedQueries.value} source="Supabase job_search_queries" note={appDb.completedQueries.error ?? undefined} />
              <MetricCard label="Feed-ready jobs" value={appDb.feedReadyJobs.value} source="Supabase jobs.feed_ready" note={appDb.feedReadyJobs.error ?? undefined} />
              <MetricCard label="Hydration failures" value={appDb.hydrationFailures.value} source="Supabase jobs.hydration_status" note={appDb.hydrationFailures.error ?? undefined} />
              <MetricCard label="Cheap-filter passed" value={appDb.cheapPassed.value} source="Supabase jobs.cheap_filter_status" note={appDb.cheapPassed.error ?? undefined} />
              <MetricCard label="Enrichment candidates" value={appDb.enrichmentCandidates.value} source="Supabase jobs.enrichment_candidate_status" note={appDb.enrichmentCandidates.error ?? undefined} />
              <MetricCard label="Parsed/enriched jobs" value={appDb.parsedJobs.value} source="Supabase jobs.enriched_at" note={appDb.parsedJobs.error ?? undefined} />
              <MetricCard label="Calibration batches" value={appDb.calibrationBatches.value} source="Supabase calibration_batches" note={appDb.calibrationBatches.error ?? undefined} />
              <MetricCard label="Embeddings cached" value={appDb.embeddings.value} source="Supabase job_embeddings" note={appDb.embeddings.error ?? undefined} />
              <MetricCard label="Embeddings missing" value={appDb.jobsMissingEmbeddings} source="Supabase jobs minus job_embeddings" note={appDb.jobs.error ?? appDb.embeddings.error ?? undefined} />
              <MetricCard label="Legacy content snapshots" value={paidCompute.job_content_snapshots} source="SQLite legacy" />
              <MetricCard label="Legacy estimated spend" value={paidCompute.estimated_total_spend_usd} source="SQLite legacy paid_compute_runs" />
              <MetricCard label="Legacy cache hit rate" value={pct(paidCompute.cache_hit_rate)} source="SQLite legacy paid_compute_runs" />
            </div>
          </div>
          <div>
            <h3>Paid Runs By Type / Model / Status</h3>
            <JsonBlock value={paidCompute.paid_compute_runs_by_type_model_status ?? []} />
          </div>
        </div>
        <div className="pipeline-grid">
          {stages.map((stage: AnyRow) => (
            <MetricCard key={stage.label} label={stage.label} value={stage.value} source={stage.source} note={stage.note} />
          ))}
          <MetricCard label="Canonical normalized jobs" value={appDb.jobs.value} source="Supabase jobs" note={appDb.jobs.error ?? undefined} />
          <MetricCard label="Canonical feed-ready jobs" value={appDb.feedReadyJobs.value} source="Supabase jobs.feed_ready" note={appDb.feedReadyJobs.error ?? undefined} />
          <MetricCard label="Canonical raw records" value={appDb.rawRecords.value} source="Supabase job_raw_records" note={appDb.rawRecords.error ?? undefined} />
          <MetricCard label="Canonical cheap-filter passed" value={appDb.cheapPassed.value} source="Supabase jobs.cheap_filter_status" note={appDb.cheapPassed.error ?? undefined} />
          <MetricCard label="Canonical enrichment candidates" value={appDb.enrichmentCandidates.value} source="Supabase jobs.enrichment_candidate_status" note={appDb.enrichmentCandidates.error ?? undefined} />
          <MetricCard label="Canonical parsed/enriched jobs" value={appDb.parsedJobs.value} source="Supabase jobs.enriched_at" note={appDb.parsedJobs.error ?? undefined} />
          <MetricCard label="Feed-ready with role summary" value={appDb.feedReadyWithRoleSummary.value} source="Supabase jobs.role_summary" note={appDb.feedReadyWithRoleSummary.error ?? undefined} />
          <MetricCard label="Feed-ready missing role summary" value={appDb.feedReadyMissingRoleSummary.value} source="Supabase jobs.role_summary" note={appDb.feedReadyMissingRoleSummary.error ?? undefined} />
          <MetricCard label="Feed-ready with company summary" value={appDb.feedReadyWithCompanySummary.value} source="Supabase jobs.company_summary" note={appDb.feedReadyWithCompanySummary.error ?? undefined} />
          <MetricCard label="Feed-ready missing company summary" value={appDb.feedReadyMissingCompanySummary.value} source="Supabase jobs.company_summary" note={appDb.feedReadyMissingCompanySummary.error ?? undefined} />
          <MetricCard label="Reliable compensation cards" value={appDb.reliableCompJobs.value} source="Supabase confidence + summary" note={appDb.reliableCompJobs.error ?? undefined} />
          <MetricCard label="Unreliable/missing compensation" value={appDb.unreliableCompJobs.value} source="Supabase confidence + summary" note={appDb.unreliableCompJobs.error ?? undefined} />
          <MetricCard label="Unknown work arrangement" value={appDb.unknownWorkArrangementJobs.value} source="Supabase jobs.work_arrangement" note={appDb.unknownWorkArrangementJobs.error ?? undefined} />
          <MetricCard label="Parse cache hits" value={appDb.parseCacheHits.value} source="Supabase paid_compute_runs" note={appDb.parseCacheHits.error ?? undefined} />
          <MetricCard label="Parse failures" value={appDb.parseFailures.value} source="Supabase paid_compute_runs" note={appDb.parseFailures.error ?? undefined} />
          <MetricCard label="Jobs with embeddings" value={appDb.jobsWithEmbeddings} source="Supabase job_embeddings" note={appDb.embeddings.error ?? undefined} />
          <MetricCard label="Jobs missing embeddings" value={appDb.jobsMissingEmbeddings} source="Supabase jobs minus job_embeddings" note={appDb.jobs.error ?? appDb.embeddings.error ?? undefined} />
        </div>
        <div className="admin-grid three">
          <div>
            <h3>Feed-Ready Comp / Work</h3>
            <JsonBlock value={canonicalReadiness.summary} />
          </div>
          <div>
            <h3>Feed-Ready Role Families</h3>
            <RowList rows={canonicalReadiness.byFamily} />
          </div>
          <div>
            <h3>Feed-Ready Seniority</h3>
            <RowList rows={canonicalReadiness.bySeniority} />
          </div>
        </div>
        <div className="admin-grid two">
          <div>
            <h3>Quality Breakdowns</h3>
            <div className="metric-grid">
              <MetricCard label="Hydration success rate" value={pct(pipelineQuality.hydration_success_rate)} source="SQLite jobs_raw" />
              <MetricCard label="ATS resolution rate" value={pct(pipelineQuality.ats_resolution_rate)} source="SQLite URL detector + hydrated jobs" />
              <MetricCard label="ATS jobs detected" value={pipelineQuality.ats_jobs_detected} />
              <MetricCard label="Missing salary data" value={pipelineQuality.jobs_missing_salary_data} />
              <MetricCard label="Missing location data" value={pipelineQuality.jobs_missing_location_data} />
              <MetricCard label="Stale hydration/cache" value={pipelineQuality.stale_hydration_or_cache} />
            </div>
          </div>
          <div>
            <h3>Latest Runs</h3>
            <JsonBlock value={{
              sqliteScrapeOrImport: pipelineQuality.latest_scrape_or_import_run,
              sqliteHydration: pipelineQuality.latest_hydration_run,
              sqliteTraitLabeling: pipelineQuality.latest_trait_labeling_run,
              supabaseImport: appDb.latestImportRun.value ?? appDb.latestImportRun.error,
              supabasePipeline: appDb.latestPipelineRun.value ?? appDb.latestPipelineRun.error,
              supabaseEmbedding: appDb.latestEmbedding.value ?? appDb.latestEmbedding.error ?? pipelineQuality.latest_embedding_run,
              latestCalibrationBatch: latestCalibration ?? appDb.latestCalibrationBatch.error
            }} />
          </div>
        </div>
        <div className="admin-grid three">
          <div>
            <h3>Jobs By Source</h3>
            <RowList rows={pipelineQuality.jobs_by_source} />
          </div>
          <div>
            <h3>Raw Records By Source</h3>
            <RowList rows={pipelineQuality.raw_records_by_source} />
          </div>
          <div>
            <h3>Hydration Failure Reasons</h3>
            <RowList rows={pipelineQuality.hydration_failure_reasons} labelKey="reason" />
          </div>
        </div>
      </section>

      <section className="admin-section">
        <div className="section-head">
          <div>
            <h2>Calibration Batch Health</h2>
            <p className="muted">Question: was the first 10-job batch a good calibration experiment?</p>
          </div>
          <SourceBadge>Supabase calibration_batches</SourceBadge>
        </div>
        <div className="metric-grid">
          <MetricCard label="Eligible feed-ready jobs" value={latestCalibration?.eligible_count ?? 0} />
          <MetricCard label="Finalists" value={latestCalibration?.finalist_count ?? 0} />
          <MetricCard label="Selected jobs" value={latestCalibration?.selected_count ?? 0} />
          <MetricCard label="Hard thresholds respected" value={latestCalibration?.hard_thresholds_respected === false ? "no" : "yes/unknown"} />
          <MetricCard label="Model" value={latestCalibration?.model ?? latestCalibration?.method ?? "none"} />
          <MetricCard label="Prompt" value={latestCalibration?.prompt_version ?? "unknown"} />
          <MetricCard label="Estimated cost" value={latestCalibration?.estimated_cost_usd ?? "unknown"} />
        </div>
        <div className="admin-grid two">
          <div>
            <h3>Methodology</h3>
            <p>{latestCalibration?.methodology_summary ?? latestCalibration?.methodology ?? "No calibration batch has been created yet."}</p>
            <JsonBlock value={{
              targetProfile: latestCalibration?.target_profile,
              notes: latestCalibration?.batch_methodology_notes,
              inventoryWarnings: latestCalibration?.inventory_warnings,
              feedback: appDb.latestBatchFeedback.value
            }} />
          </div>
          <div>
            <h3>Health Checks</h3>
            <JsonBlock value={{
              atLeast40Eligible: Number(latestCalibration?.eligible_count ?? 0) >= 40,
              selected10: Number(latestCalibration?.selected_count ?? 0) === 10,
              hardThresholdsRespected: latestCalibration?.hard_thresholds_respected,
              includesContrastPairs: (appDb.latestCalibrationItems.value ?? []).some((item: AnyRow) => item.contrast_pair_job_id),
              selectedModes: Array.from(new Set((appDb.latestCalibrationItems.value ?? []).map((item: AnyRow) => item.selection_mode))),
              lowDataQualitySelected: (appDb.latestCalibrationItems.value ?? []).filter((item: AnyRow) => {
                const job = item.jobs ?? {};
                return job.compensation_confidence === "low" || job.location_confidence === "low" || job.source_confidence === "low";
              }).length,
              selectedMissingVisibleFields: (appDb.latestCalibrationItems.value ?? []).filter((item: AnyRow) => {
                const job = item.jobs ?? {};
                const check = item.threshold_check ?? {};
                return !item.taste_question || !job.title || !job.company_name || check.comp_ok === false || check.geography_ok === false || check.work_arrangement_ok === false;
              }).length,
              selectorInputRule: "LLM receives the same compact card fields shown to the user; full raw JD is not sent."
            }} />
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Rank</th>
                <th>Job</th>
                <th>Mode</th>
                <th>Taste question</th>
                <th>Dimensions</th>
                <th>Hypothesis</th>
                <th>Info gain</th>
                <th>Thresholds</th>
              </tr>
            </thead>
            <tbody>
              {(appDb.latestCalibrationItems.value ?? []).map((item: AnyRow) => {
                const job = item.jobs ?? {};
                return (
                  <tr key={`${item.rank}-${job.id ?? item.taste_question}`}>
                    <td>{item.rank}</td>
                    <td>{job.title ?? "Unknown"}<br /><span className="muted">{job.company_name ?? "Unknown company"}</span></td>
                    <td>{item.selection_mode}</td>
                    <td>{item.taste_question}</td>
                    <td>{Array.isArray(item.probed_dimensions) ? item.probed_dimensions.join(", ") : fmt(item.probed_dimensions)}</td>
                    <td>{item.expected_reaction_hypothesis}</td>
                    <td>{fmt(item.predicted_information_gain)}</td>
                    <td><JsonBlock value={item.threshold_check} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <details>
          <summary>Rejected Finalists</summary>
          <JsonBlock value={appDb.latestCalibrationFinalists.value ?? latestCalibration?.rejected_finalists ?? []} />
        </details>
      </section>

      <section className="admin-section actions-section">
        <div>
          <h2>Actions / Controls</h2>
          <p className="muted">Destructive controls reset only user interaction state. Ingested jobs are preserved.</p>
          <p id="admin-action-status" className="action-status">Idle.</p>
        </div>
        <div className="action-grid">
          {actionButtons.map(([action, label, help]) => (
            <button
              data-admin-action={action}
              data-confirm={action.startsWith("rebuild") || action.startsWith("select") ? "true" : undefined}
              data-destructive={action.includes("reset") || action.includes("clear") ? "true" : undefined}
              key={action}
              type="button"
            >
              <strong>{label}</strong>
              <span>{help}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="admin-section">
        <div className="section-head">
          <div>
            <h2>Inventory Audit</h2>
            <p className="muted">Question: do we have enough usable jobs, or is Loop 1 starving the product?</p>
          </div>
          <label>
            Filter
            <select data-table-filter="inventory">
              <option value="all">All jobs</option>
              <option value="hydrated">Hydrated only</option>
              <option value="comp">Above comp floor</option>
              <option value="geo">Target geography</option>
              <option value="feed">Feed candidates</option>
              <option value="lowconf">Low confidence jobs</option>
              <option value="excluded">Excluded/rejected</option>
            </select>
          </label>
        </div>
        <div className="table-wrap">
          <table data-filter-table="inventory">
            <thead>
              <tr>
                <th>ID</th><th>Job</th><th>Location</th><th>Salary</th><th>Source</th><th>Hydration</th><th>Scores</th><th>Confidence</th><th>Reason / URL</th>
              </tr>
            </thead>
            <tbody>
              {(report.inventory_rows ?? []).map((job: AnyRow) => {
                const flags = [
                  job.hydrated_at ? "hydrated" : "",
                  job.salary_min >= configuredCompFloor || job.salary_max >= configuredCompFloor || job.compensation_confidence === "high" ? "comp" : "",
                  ["high", "medium"].includes(job.location_confidence) ? "geo" : "",
                  job.feed_candidate_score >= configuredFeedFloor ? "feed" : "",
                  [job.compensation_confidence, job.location_confidence, job.source_confidence].includes("low") ? "lowconf" : "",
                  job.exclusion_reason ? "excluded" : ""
                ].filter(Boolean).join(" ");
                return (
                  <tr data-flags={flags} key={job.id}>
                    <td>{job.id}</td>
                    <td><strong>{job.title || "Untitled"}</strong><br /><span>{job.company || "Unknown"}</span></td>
                    <td>{fmt(job.location)}</td>
                    <td>{fmt(job.salary_text)}<br /><small>{fmt(job.salary_min)} - {fmt(job.salary_max)}</small></td>
                    <td>{fmt(job.source)}</td>
                    <td>{job.hydrated_status}</td>
                    <td>feed {fmt(job.feed_candidate_score)}<br />seniority {fmt(job.seniority_score)}</td>
                    <td>comp {job.compensation_confidence}<br />loc {job.location_confidence}<br />source {job.source_confidence}</td>
                    <td>{job.exclusion_reason || "usable"}<br />{job.canonical_url || job.apply_url || job.source_url ? <a href={job.canonical_url || job.apply_url || job.source_url}>open</a> : "no URL"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section">
        <h2>Recommendation / Discretion Audit</h2>
        <p className="muted">Question: was this a defensible job to show next?</p>
        {(report.recommendation_events ?? []).length === 0 ? <p className="empty-state">No recommendation events yet. Run “Rebuild Calibration Set” or “Select Next Jobs.”</p> : null}
        <div className="details-list">
          {(report.recommendation_events ?? []).map((event: AnyRow) => (
            <details key={event.id}>
              <summary>
                <span>{fmt(event.selected_at)}</span>
                <strong>{event.title || "Untitled"} at {event.company || "Unknown"}</strong>
                <em>{event.selection_mode}</em>
                <span>fit {fmt(event.predicted_fit_score)} / info {fmt(event.predicted_information_gain)} / risk {fmt(event.predicted_trust_risk)}</span>
              </summary>
              <div className="detail-grid">
                <div>
                  <h3>Why shown</h3>
                  <p>{event.selection_reason}</p>
                  <p>{event.explanation}</p>
                  <p><strong>Calibration test:</strong> {event.calibration_test_dimension || "not recorded"} · {event.calibration_probe_type || "selector event"} · pair {event.calibration_pair_key || "none"}</p>
                  <p><strong>Warnings:</strong> <WarningList warnings={event.warnings} /></p>
                  <p><strong>Reaction:</strong> {event.verdict ? `${event.verdict} · interest ${fmt(event.interest_score)} · attainability ${fmt(event.attainability_score)}` : "not reacted"}</p>
                  <p><strong>Tags:</strong> {event.tags || "none"}</p>
                  <p><strong>Comment:</strong> {event.freeform_comment || "none"}</p>
                </div>
                <div>
                  <h3>Job Trait Scores Used</h3>
                  <JsonBlock value={event.job_trait_scores?.slice(0, 20) ?? []} />
                </div>
                <div>
                  <h3>Current User Trait Preferences</h3>
                  <JsonBlock value={event.current_user_trait_preferences?.slice(0, 20) ?? []} />
                </div>
              </div>
            </details>
          ))}
        </div>
      </section>

      <section className="admin-section">
        <h2>Taste Profile Audit</h2>
        <p className="muted">Question: is the system learning something that feels true or useful?</p>
        <div className="admin-grid four">
          <div><h3>Strongest Positive</h3><RowList rows={profile.strongest_positive} labelKey="label" valueKey="preference_score" /></div>
          <div><h3>Strongest Negative</h3><RowList rows={profile.strongest_negative} labelKey="label" valueKey="preference_score" /></div>
          <div><h3>Lowest Confidence</h3><RowList rows={profile.lowest_confidence} labelKey="label" valueKey="confidence" /></div>
          <div><h3>Most Conflicted</h3><RowList rows={profile.most_conflicted} labelKey="label" valueKey="confidence" /></div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Dimension</th><th>Preference</th><th>Confidence</th><th>Evidence</th><th>Counter-evidence</th><th>Open question</th><th>Updated</th></tr></thead>
            <tbody>
              {(profile.rows ?? []).map((row: AnyRow) => (
                <tr key={row.key}>
                  <td><strong>{row.label}</strong><br /><small>{row.key}</small></td>
                  <td>{fmt(row.preference_score)}</td>
                  <td>{fmt(row.confidence)}</td>
                  <td>{row.evidence_summary || "none"}</td>
                  <td>{row.counter_evidence_summary || "none"}</td>
                  <td>{row.open_question || "none"}</td>
                  <td>{fmt(row.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section">
        <div className="section-head">
          <div>
            <h2>Reaction Audit</h2>
            <p className="muted">Question: what evidence is the taste model learning from?</p>
          </div>
          <label>
            Filter
            <select data-table-filter="reactions">
              <option value="all">All reactions</option>
              <option value="save">Saved</option>
              <option value="pursue">Pursued</option>
              <option value="skip">Skipped</option>
              <option value="hide_similar">Hide similar</option>
              <option value="high_interest">High interest</option>
              <option value="low_interest">Low interest</option>
              <option value="low_attainability">Low attainability</option>
            </select>
          </label>
        </div>
        <div className="table-wrap">
          <table data-filter-table="reactions">
            <thead><tr><th>Time</th><th>Job</th><th>Interest</th><th>Attainability</th><th>Verdict</th><th>Tags</th><th>Comment</th><th>Reaction time</th></tr></thead>
            <tbody>
              {(report.reactions ?? []).map((reaction: AnyRow) => {
                const flags = [
                  reaction.verdict,
                  Number(reaction.interest_score) >= 75 ? "high_interest" : "",
                  Number(reaction.interest_score) <= 35 ? "low_interest" : "",
                  Number(reaction.attainability_score) <= 35 ? "low_attainability" : "",
                  ...(reaction.tags ? String(reaction.tags).split(",").map((tag) => tag.trim()) : [])
                ].filter(Boolean).join(" ");
                return (
                  <tr data-flags={flags} key={reaction.id}>
                    <td>{fmt(reaction.reacted_at)}</td>
                    <td>{reaction.title}<br /><small>{reaction.company}</small></td>
                    <td>{fmt(reaction.interest_score)}</td>
                    <td>{fmt(reaction.attainability_score)}</td>
                    <td>{reaction.verdict}</td>
                    <td>{reaction.tags || "none"}</td>
                    <td>{reaction.freeform_comment || "none"}</td>
                    <td>{fmt(reaction.reaction_time_seconds)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section">
        <h2>Session Health / Trust Health</h2>
        <p className="muted">Question: are we preserving trust, or are we losing the user?</p>
        <div className="admin-grid two">
          <div className="health-card">
            <h3>{health.diagnosis}</h3>
            <div className="metric-grid">
              <MetricCard label="Health score" value={health.latest?.health_score} />
              <MetricCard label="Recommendation mode" value={health.latest?.recommendation_mode} />
              <MetricCard label="Recent jobs shown" value={health.latest?.recent_jobs_shown} />
              <MetricCard label="Recent rejections" value={health.latest?.recent_rejections} />
              <MetricCard label="Recent positives" value={health.latest?.recent_positive_reactions} />
              <MetricCard label="Average interest" value={health.latest?.average_interest_score} />
              <MetricCard label="Average reaction time" value={health.latest?.average_reaction_time_seconds} />
            </div>
          </div>
          <div>
            <h3>Frustration Signals</h3>
            <p className={numberClass(health.latest?.health_score, true)}>{health.latest?.frustration_signals || "No snapshot yet."}</p>
            <JsonBlock value={health.latest ?? { status: "missing" }} />
          </div>
        </div>
      </section>
    </main>
  );
}

