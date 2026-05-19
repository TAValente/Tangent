import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

type ArbeitnowJob = {
  slug?: string;
  title?: string;
  company_name?: string;
  location?: string;
  remote?: boolean;
  url?: string;
  tags?: string[];
  job_types?: string[];
  description?: string;
  created_at?: number;
};

type ArbeitnowResponse = {
  data?: ArbeitnowJob[];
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
  const response = await fetch("https://www.arbeitnow.com/api/job-board-api", {
    headers: { Accept: "application/json" },
    next: { revalidate: 0 }
  });

  if (!response.ok) {
    return NextResponse.json({ error: "Could not fetch jobs from Arbeitnow." }, { status: 502 });
  }

  const payload = (await response.json()) as ArbeitnowResponse;
  const searchTerms = search
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean);

  const jobs = (payload.data ?? [])
    .filter((job) => {
      if (searchTerms.length === 0) return true;
      const haystack = [job.title, job.company_name, job.location, ...(job.tags ?? []), ...(job.job_types ?? [])]
        .join(" ")
        .toLowerCase();
      return searchTerms.some((term) => haystack.includes(term));
    })
    .slice(0, Math.min(Math.max(limit, 1), 50));

  const rows = jobs.map((job) => {
    const rawDescription = stripHtml(job.description ?? "");
    const tags = job.tags ?? [];
    const jobTypes = job.job_types ?? [];

    return {
      title: job.title || "Untitled role",
      company: job.company_name || null,
      source_url: job.url || null,
      raw_description: rawDescription || "No description provided.",
      summary: rawDescription.slice(0, 280),
      recommended_action: "unreviewed",
      recommendation_reasoning: "Imported for manual reaction.",
      external_source: "arbeitnow",
      external_id: job.slug || job.url || `${job.company_name}-${job.title}`,
      location: job.location || null,
      salary: null,
      category: tags[0] || null,
      job_type: jobTypes.join(", ") || null,
      published_at: job.created_at ? new Date(job.created_at * 1000).toISOString() : null,
      normalized: {
        source: "arbeitnow",
        remote: job.remote ?? null,
        tags,
        jobTypes,
        location: job.location ?? null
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
