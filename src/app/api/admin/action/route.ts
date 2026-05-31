import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { runVectorAdminAction } from "@/lib/vector-ingest-bridge";

const allowedActions = new Set([
  "reset_taste_profile",
  "clear_reactions",
  "full_user_reset",
  "rebuild_taste_profile",
  "rebuild_calibration_set",
  "select_next_jobs"
]);

async function deleteWherePresent(table: string, column: string) {
  const { error } = await supabase.from(table).delete().not(column, "is", null);
  if (error) throw new Error(`Could not clear ${table}: ${error.message}`);
}

async function clearOpportunityReactions() {
  const { error } = await supabase
    .from("opportunities")
    .update({
      last_reaction: null,
      last_reaction_comment: null,
      last_reacted_at: null
    })
    .not("id", "is", null);
  if (error) throw new Error(`Could not clear opportunity reaction fields: ${error.message}`);
}

async function syncSupabaseUserState(action: string) {
  if (action === "reset_taste_profile") {
    await deleteWherePresent("taste_memory", "id");
    await deleteWherePresent("rating_calibrations", "opportunity_id");
    return;
  }
  if (action === "clear_reactions" || action === "full_user_reset") {
    const tables = [
      ["interpretation_corrections", "id"],
      ["reaction_interpretation_embeddings", "interpretation_id"],
      ["reaction_interpretations", "id"],
      ["rating_calibrations", "opportunity_id"],
      ["opportunity_events", "id"],
      ["taste_memory", "id"]
    ];
    for (const [table, column] of tables) {
      await deleteWherePresent(table, column);
    }
    await clearOpportunityReactions();
  }
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { action?: string; limit?: number };
  const action = body.action ?? "";
  if (!allowedActions.has(action)) {
    return NextResponse.json({ error: "Unknown admin action." }, { status: 400 });
  }
  const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 100);
  try {
    const result = await runVectorAdminAction(action, limit);
    await syncSupabaseUserState(action);
    return NextResponse.json({ ...result, supabase_user_state_synced: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Admin action failed." },
      { status: 500 }
    );
  }
}
