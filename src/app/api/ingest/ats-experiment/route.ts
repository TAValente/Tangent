import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { selectCalibrationFeed } from "@/lib/supabase-feed";

type Metrics = {
  discoveredCandidatesCount: number;
  matchedCompanyCount: number;
  cheapGateCandidateCount: number;
  hydrateableJobsCount: number;
  skippedUnsupportedCompany: number;
  skippedAtsFetchFailed: number;
  skippedTitleMatchFailed: number;
  averageJdCharacterCount: number;
  percentWithFullDescription: number;
  medianFetchTimeMs: number;
};

export async function POST(request: Request) {
  try {
    const {
      targetBatchSize = 10,
      mode = "auto",
      location = "",
      salaryMin = "",
      workMode = "",
      authorization = ""
    } = (await request.json().catch(() => ({}))) as {
      targetBatchSize?: number;
      mode?: string;
      location?: string;
      salaryMin?: string;
      workMode?: string;
      authorization?: string;
    };
    const targetCount = Math.min(Math.max(Number(targetBatchSize) || 10, 1), 10);
    const feed = await selectCalibrationFeed({
      targetCompFloor: salaryMin ? Number(salaryMin) : null,
      targetLocations: location || null,
      targetSeniorityFloor: "senior",
      workMode: workMode || null,
      authorization: authorization || null
    }, targetCount);

    if (feed.jobs.length > 0) {
      const opportunityRows = feed.jobs.map((job) => ({
        title: job.title,
        company: job.company_name,
        source_url: job.canonical_url || job.apply_url,
        raw_description: job.plain_text_description || job.raw_html_description || "No description provided.",
        summary: job.role_summary || job.company_summary || (job.plain_text_description || job.raw_html_description || "No description provided.").slice(0, 280),
        recommended_action: "unreviewed",
        recommendation_reasoning: String(job.selection_reason ?? "Selected by Supabase calibration selector."),
        external_source: "supabase_jobs",
        external_id: job.id,
        location: job.location,
        salary: job.salary_text || [job.salary_min, job.salary_max].filter(Boolean).join(" - ") || null,
        category: job.department || job.role_family,
        job_type: [job.employment_type, job.work_arrangement].filter(Boolean).join(", ") || null,
        role_summary: job.role_summary ?? null,
        candidate_qualifications_summary: job.candidate_qualifications_summary ?? null,
        company_summary: job.company_summary ?? null,
        compensation_summary: job.compensation_summary ?? job.salary_text ?? null,
        location_summary: job.location_summary ?? job.location ?? null,
        work_arrangement: job.work_arrangement ?? null,
        vector_vibe_check: job.why_interesting ?? "coming soon",
        possible_concerns: job.possible_concerns ?? null,
        job_vibe_check: job.job_vibe_check ?? {},
        normalized: {
          source: "supabase",
          jobId: job.id,
          card: {
            roleSummary: job.role_summary ?? null,
            candidateQualificationsSummary: job.candidate_qualifications_summary ?? null,
            companySummary: job.company_summary ?? null,
            compensationSummary: job.compensation_summary ?? job.salary_text ?? null,
            locationSummary: job.location_summary ?? job.location ?? null,
            workArrangement: job.work_arrangement ?? null,
            vectorVibeCheck: job.why_interesting ?? "coming soon",
            jobVibeCheck: job.job_vibe_check ?? {},
            possibleConcerns: job.possible_concerns ?? null
          },
          selectionMode: job.selection_mode,
          selectionReason: job.selection_reason,
          predictedFitScore: job.predicted_fit_score,
          predictedInformationGain: job.predicted_information_gain,
          predictedTrustRisk: job.predicted_trust_risk,
          finalSelectionScore: job.final_selection_score,
          explanation: job.explanation,
          calibrationTestDimension: job.calibration_test_dimension,
          calibrationProbeType: job.calibration_probe_type,
          calibrationPairKey: job.calibration_pair_key
        }
      }));

      const { data: upserted, error } = await supabase
        .from("opportunities")
        .upsert(opportunityRows, { onConflict: "external_source,external_id" })
        .select("id,external_id");

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      const opportunityByJob = new Map((upserted ?? []).map((row) => [row.external_id, row.id]));
      await supabase.from("recommendation_events").insert(
        feed.jobs.map((job) => ({
          user_key: "default",
          job_id: job.id,
          opportunity_id: opportunityByJob.get(job.id) ?? null,
          selection_reason: job.selection_reason,
          selection_mode: job.selection_mode,
          predicted_fit_score: job.predicted_fit_score,
          predicted_information_gain: job.predicted_information_gain,
          predicted_trust_risk: job.predicted_trust_risk,
          final_selection_score: job.final_selection_score,
          explanation: job.explanation,
          calibration_test_dimension: job.calibration_test_dimension,
          calibration_probe_type: job.calibration_probe_type,
          calibration_pair_key: job.calibration_pair_key
        }))
      );
    }

    const descriptionLengths = feed.jobs.map((job) => (job.plain_text_description ?? job.raw_html_description ?? "").length);
    const fullDescriptionCount = descriptionLengths.filter((length) => length >= 1000).length;
    const metrics: Metrics = {
      discoveredCandidatesCount: feed.jobs.length,
      matchedCompanyCount: new Set(feed.jobs.map((job) => job.company_name).filter(Boolean)).size,
      cheapGateCandidateCount: feed.jobs.length,
      hydrateableJobsCount: feed.jobs.length,
      skippedUnsupportedCompany: 0,
      skippedAtsFetchFailed: 0,
      skippedTitleMatchFailed: 0,
      averageJdCharacterCount: descriptionLengths.length
        ? Math.round(descriptionLengths.reduce((sum, length) => sum + length, 0) / descriptionLengths.length)
        : 0,
      percentWithFullDescription: descriptionLengths.length
        ? Math.round((fullDescriptionCount / descriptionLengths.length) * 100)
        : 0,
      medianFetchTimeMs: 0
    };

    const { data: run } = await supabase
      .from("ats_ingestion_runs")
      .insert({
        source: "supabase_feed",
        query: `supabase_calibration:${mode}`,
        location: location || null,
        metrics: {
          ...metrics,
          thresholdConstraints: {
            location: location || null,
            salaryMin: salaryMin || null,
            workMode: workMode || null,
            authorization: authorization || null,
            targetBatchSize: targetCount,
            activeTargetProfile: feed.profile ?? null
          }
        }
      })
      .select("id,created_at")
      .single();

    return NextResponse.json({
      run,
      mode: "calibration",
      metrics,
      hydratedJobs: feed.jobs.map((job) => ({
        title: job.title,
        companyName: job.company_name,
        sourceAts: job.source_ats || "supabase",
        applyUrl: job.canonical_url || job.apply_url,
        jdCharacters: (job.plain_text_description ?? job.raw_html_description ?? "").length
      }))
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Tangent taste substrate feed failed." },
      { status: 500 }
    );
  }
}
