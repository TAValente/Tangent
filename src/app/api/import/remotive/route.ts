import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

type RemotiveJob = {
  id: number;
  url: string;
  title: string;
  company_name: string;
  category?: string;
  job_type?: string;
  publication_date?: string;
  candidate_required_location?: string;
  salary?: string;
  description: string;
};

type RemotiveResponse = {
  jobs?: RemotiveJob[];
};

function stripHtml(html: string) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export async function POST(request: Request) {
  const { search = "", limit = 25 } = (await request.json()) as { search?: string; limit?: number };
  const params = new URLSearchParams();
  params.set("limit", String(Math.min(Math.max(limit, 1), 50)));
  if (search.trim()) {
    params.set("search", search.trim());
  }

  const response = await fetch(`https://remotive.com/api/remote-jobs?${params.toString()}`, {
    headers: { Accept: "application/json" },
    next: { revalidate: 0 }
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Could not fetch jobs from Remotive." }, { status: 502 });
  }

  const payload = (await response.json()) as RemotiveResponse;
  const jobs = payload.jobs ?? [];
  const rows = jobs.map((job) => {
    const rawDescription = stripHtml(job.description);

    return {
      title: job.title,
      company: job.company_name,
      source_url: job.url,
      raw_description: rawDescription,
      summary: rawDescription.slice(0, 280),
      recommended_action: "unreviewed",
      recommendation_reasoning: "Imported for manual reaction.",
      external_source: "remotive",
      external_id: String(job.id),
      location: job.candidate_required_location || null,
      salary: job.salary || null,
      category: job.category || null,
      job_type: job.job_type || null,
      published_at: job.publication_date || null,
      normalized: {
        source: "remotive",
        category: job.category ?? null,
        jobType: job.job_type ?? null,
        location: job.candidate_required_location ?? null,
        salary: job.salary ?? null
      }
    };
  });

  if (rows.length === 0) {
    return NextResponse.json({ imported: 0 });
  }

  const { error } = await supabase
    .from("opportunities")
    .upsert(rows, { onConflict: "external_source,external_id", ignoreDuplicates: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ imported: rows.length });
}
