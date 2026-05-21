import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const { value, comment, metadata = {} } = (await request.json()) as {
    value: string;
    comment?: string;
    metadata?: Record<string, unknown>;
  };

  const eventInsert = supabase.from("opportunity_events").insert({
    opportunity_id: id,
    event_type: "reaction",
    value,
    metadata: { ...metadata, comment: comment || null }
  });

  const opportunityUpdate = supabase
    .from("opportunities")
    .update({
      last_reaction: value,
      last_reaction_comment: comment || null,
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
