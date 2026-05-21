import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const { value, comment } = (await request.json()) as {
    value: string;
    comment?: string;
  };
  const normalizedComment = comment?.trim() || null;

  const { data: current, error: currentError } = await supabase
    .from("opportunities")
    .select("id,title,company,source_url,last_reaction,last_reaction_comment")
    .eq("id", id)
    .single();

  if (currentError || !current) {
    return NextResponse.json({ error: currentError?.message || "Opportunity not found." }, { status: 404 });
  }

  if (current.last_reaction === value && (current.last_reaction_comment || null) === normalizedComment) {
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
      comment: normalizedComment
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

  return NextResponse.json({ opportunity: data });
}
