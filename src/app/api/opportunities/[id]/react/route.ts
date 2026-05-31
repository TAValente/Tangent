import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

const validReactionTags = new Set([
  "high_ownership",
  "strategic_scope",
  "operating_role",
  "strong_upside",
  "credible_next_step",
  "aspirational_but_interesting",
  "too_corporate",
  "too_advisory",
  "too_execution_heavy",
  "not_attainable",
  "bad_location",
  "comp_unclear",
  "low_trust_listing",
  "boring"
]);

function reactionModelFor(value: string, interest?: string | null, attainability?: string | null) {
  return {
    interest: interest || (value === "skip" ? "low" : "medium"),
    attainability: attainability || "medium",
    verdict: value === "pursue_now" || value === "pursue_hard" ? "pursue_immediately" : value
  };
}

function numericScore(value?: string | null) {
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

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const { value, comment, interest, attainability, tags = [] } = (await request.json()) as {
    value: string;
    comment?: string;
    interest?: string;
    attainability?: string;
    tags?: string[];
  };
  const normalizedComment = comment?.trim() || null;
  const controlledTags = tags.filter((tag) => validReactionTags.has(tag));

  const { data: current, error: currentError } = await supabase
    .from("opportunities")
    .select("id,title,company,source_url,last_reaction,last_reaction_comment,normalized")
    .eq("id", id)
    .single();

  if (currentError || !current) {
    return NextResponse.json({ error: currentError?.message || "Opportunity not found." }, { status: 404 });
  }

  if (
    current.last_reaction === value &&
    (current.last_reaction_comment || null) === normalizedComment &&
    !interest &&
    !attainability &&
    controlledTags.length === 0
  ) {
    return NextResponse.json({ opportunity: current, duplicate: true });
  }

  const eventInsert = supabase.from("opportunity_events").insert({
    opportunity_id: id,
    event_type: "reaction",
    value,
    metadata: {
      title: current.title,
      company: current.company,
      sourceUrl: current.source_url,
      comment: normalizedComment,
      tags: controlledTags,
      reactionModel: reactionModelFor(value, interest, attainability)
    }
  });

  const opportunityUpdate = supabase
    .from("opportunities")
    .update({
      last_reaction: value,
      last_reaction_comment: normalizedComment,
      last_reacted_at: new Date().toISOString()
    })
    .eq("id", id)
    .select()
    .single();

  const [{ error: eventError }, { data, error: updateError }] = await Promise.all([eventInsert, opportunityUpdate]);

  if (eventError || updateError) {
    return NextResponse.json(
      { error: eventError?.message || updateError?.message || "Could not save reaction." },
      { status: 500 }
    );
  }

  const normalized = (current.normalized ?? {}) as { localJobId?: number; jobId?: string };
  if (normalized.jobId) {
    try {
      const { data: reaction, error } = await supabase
        .from("job_reactions")
        .insert({
          user_key: "default",
          job_id: normalized.jobId,
          opportunity_id: id,
          interest_score: numericScore(interest),
          attainability_score: numericScore(attainability),
          verdict: substrateVerdict(value),
          freeform_comment: normalizedComment
        })
        .select("id")
        .single();
      if (error) throw error;
      if (reaction?.id && controlledTags.length > 0) {
        const { data: tagRows } = await supabase.from("reaction_tags").select("id,key").in("key", controlledTags);
        if (tagRows?.length) {
          await supabase.from("reaction_tag_links").insert(
            tagRows.map((tag) => ({
              reaction_id: reaction.id,
              reaction_tag_id: tag.id
            }))
          );
        }
      }
    } catch (error) {
      console.warn(`Supabase canonical reaction write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (normalized.localJobId) {
    try {
      const { recordVectorAppReaction } = await import("@/lib/vector-ingest-bridge");
      await recordVectorAppReaction({
        localJobId: normalized.localJobId,
        interest: numericScore(interest),
        attainability: numericScore(attainability),
        verdict: substrateVerdict(value),
        tags: controlledTags,
        comment: normalizedComment
      });
    } catch (error) {
      console.warn(`Tangent taste reaction mirror failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return NextResponse.json({ opportunity: data });
}
