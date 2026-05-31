import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { fetchVectorAdminReport } from "@/lib/vector-ingest-bridge";

async function count(table: string, filters?: (query: any) => any) {
  let query = supabase.from(table).select("*", { count: "exact", head: true });
  if (filters) query = filters(query);
  const { count, error } = await query;
  return error ? { value: null, error: error.message } : { value: count ?? 0, error: null };
}

async function latest(table: string, columns: string, orderBy = "created_at") {
  const { data, error } = await supabase.from(table).select(columns).order(orderBy, { ascending: false }).limit(1).maybeSingle();
  return error ? { value: null, error: error.message } : { value: data, error: null };
}

export async function GET() {
  try {
    const report = await fetchVectorAdminReport(500);
    const vectorOpportunities = await count("opportunities", (q) => q.eq("external_source", "vector_ingest"));
    const embeddings = await count("opportunity_embeddings");
    const jobsWithEmbeddings =
      vectorOpportunities.value === null || embeddings.value === null
        ? null
        : Math.min(vectorOpportunities.value, embeddings.value);
    const enriched = {
      ...report,
      app_db_metrics: {
        source: "Supabase app DB",
        vector_opportunities: vectorOpportunities,
        opportunity_embeddings: embeddings,
        jobs_with_embeddings: jobsWithEmbeddings,
        jobs_missing_embeddings:
          vectorOpportunities.value === null || jobsWithEmbeddings === null
            ? null
            : Math.max(0, vectorOpportunities.value - jobsWithEmbeddings),
        latest_embedding_run: await latest("opportunity_embeddings", "opportunity_id,model,updated_at", "updated_at"),
        latest_import_run: await latest("ats_ingestion_runs", "id,created_at,source,query,location,metrics")
      }
    };
    return NextResponse.json(enriched, {
      headers: {
        "Content-Disposition": `attachment; filename="tangent-debug-report-${new Date().toISOString().slice(0, 10)}.json"`
      }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not export debug report." },
      { status: 500 }
    );
  }
}
