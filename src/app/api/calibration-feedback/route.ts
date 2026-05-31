import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

const allowed = new Set(["good_batch", "too_random", "too_repetitive", "too_safe", "too_unrealistic", "wrong_constraints"]);

export async function POST(request: Request) {
  const body = (await request.json()) as { verdict?: string; comment?: string; batchId?: string };
  const verdict = body.verdict?.trim();
  if (!verdict || !allowed.has(verdict)) {
    return NextResponse.json({ error: "Invalid batch feedback verdict." }, { status: 400 });
  }
  let batchId = body.batchId || null;
  if (!batchId) {
    const { data } = await supabase
      .from("calibration_batches")
      .select("id")
      .eq("user_key", "default")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    batchId = data?.id ?? null;
  }
  const { error } = await supabase.from("calibration_batch_feedback").insert({
    user_key: "default",
    batch_id: batchId,
    verdict,
    comment: body.comment?.trim() || null
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
