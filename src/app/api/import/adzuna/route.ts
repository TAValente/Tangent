import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

type AdzunaJob = {
  id?: string;
  title?: string;
  company?: { display_name?: string };
  location?: { display_name?: string; area?: string[] };
  redirect_url?: string;
  description?: string;
  category?: { label?: string; tag?: string };
  contract_time?: string;
  contract_type?: string;
  salary_min?: number;
  salary_max?: number;
  created?: string;
};

type AdzunaResponse = {
  results?: AdzunaJob[];
  count?: number;
};

function env(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not configured.`);
  }
  return value;
}

function salary(job: AdzunaJob) {
  if (typeof job.salary_min === "number" && typeof job.salary_max === "number") {
    return `$${Math.round(job.salary_min).toLocaleString()} - $${Math.round(job.salary_max).toLocaleString()}`;
  }

  if (typeof job.salary_min === "number") {
    return `From $${Math.round(job.salary_min).toLocaleString()}`;
  }

  if (typeof job.salary_max === "number") {
    return `Up to $${Math.round(job.salary_max).toLocaleString()}`;
  }

  return null;
}

export async function POST(request: Request) {
  try {
    const {
      query = "",
      location = "",
      page = 1,
      limit = 25,
      salaryMin = ""
    } = (await request.json()) as {
      query?: string;
      location?: string;
      page?: number;
      limit?: number;
      salaryMin?: string;
    };

    const country = process.env.ADZUNA_COUNTRY || "us";
    const params = new URLSearchParams({
      app_id: env("ADZUNA_APP_ID"),
      app_key: env("ADZUNA_APP_KEY"),
      results_per_page: String(Math.min(Math.max(limit, 1), 50)),
      "content-type": "application/json"
    });

    if (query.trim()) params.set("what", query.trim());
    if (location.trim()) params.set("where", location.trim());
    if (salaryMin.trim()) params.set("salary_min", salaryMin.trim());

    const response = await fetch(
      `https://api.adzuna.com/v1/api/jobs/${country}/search/${Math.max(page, 1)}?${params.toString()}`,
      {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 }
      }
    );

    if (!response.ok) {
      const message = await response.text();
      return NextResponse.json({ error: `Adzuna request failed: ${message.slice(0, 200)}` }, { status: 502 });
    }

    const payload = (await response.json()) as AdzunaResponse;
    const jobs = payload.results ?? [];
    const rows = jobs.map((job) => {
      const jobSalary = salary(job);

      return {
        title: job.title || "Untitled role",
        company: job.company?.display_name || null,
        source_url: job.redirect_url || null,
        raw_description: job.description || "No description provided.",
        summary: (job.description || "No description provided.").slice(0, 280),
        recommended_action: "unreviewed",
        recommendation_reasoning: "Imported from Adzuna for manual reaction.",
        external_source: "adzuna",
        external_id: job.id || job.redirect_url || `${job.company?.display_name}-${job.title}`,
        location: job.location?.display_name || job.location?.area?.join(", ") || null,
        salary: jobSalary,
        category: job.category?.label || job.category?.tag || null,
        job_type: [job.contract_time, job.contract_type].filter(Boolean).join(", ") || null,
        published_at: job.created || null,
        normalized: {
          source: "adzuna",
          category: job.category ?? null,
          contractTime: job.contract_time ?? null,
          contractType: job.contract_type ?? null,
          salaryMin: job.salary_min ?? null,
          salaryMax: job.salary_max ?? null,
          location: job.location ?? null
        }
      };
    });

    if (rows.length === 0) {
      return NextResponse.json({ imported: 0, total: payload.count ?? 0 });
    }

    const { error } = await supabase
      .from("opportunities")
      .upsert(rows, { onConflict: "external_source,external_id", ignoreDuplicates: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ imported: rows.length, total: payload.count ?? null });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not import from Adzuna." },
      { status: 500 }
    );
  }
}
