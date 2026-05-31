export type AtsType = "greenhouse" | "lever" | "ashby";

export type DiscoveryCandidate = {
  companyName: string;
  jobTitle: string;
  location?: string | null;
  sourceUrl?: string | null;
  discoveredAt: string;
  discoveredFrom: string;
};

export type CompanySource = {
  id: string;
  company_name: string;
  normalized_company_name: string;
  ats_type: AtsType;
  ats_slug: string;
  careers_url: string | null;
};

export type OfficialJob = {
  externalJobId: string;
  title: string;
  location: string | null;
  department: string | null;
  employmentType: string | null;
  applyUrl: string | null;
  rawHtmlDescription: string;
  plainTextDescription: string;
  sourcePayload: unknown;
};

const companySuffixes = [
  "incorporated",
  "corporation",
  "company",
  "corp",
  "inc",
  "llc",
  "ltd",
  "limited",
  "plc",
  "co"
];

export function normalizeCompanyName(value?: string | null) {
  const punctuationStripped = (value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  const suffixPattern = new RegExp(`\\b(${companySuffixes.join("|")})\\b\\.?$`, "i");
  let normalized = punctuationStripped;
  while (suffixPattern.test(normalized)) {
    normalized = normalized.replace(suffixPattern, "").replace(/\s+/g, " ").trim();
  }
  return normalized;
}

export function htmlToText(value?: string | null) {
  return decodeHtml(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function titleSimilarity(a?: string | null, b?: string | null) {
  const left = tokenizeTitle(a);
  const right = tokenizeTitle(b);
  if (left.length === 0 || right.length === 0) return 0;

  const leftSet = new Set(left);
  const rightSet = new Set(right);
  const intersection = [...leftSet].filter((token) => rightSet.has(token)).length;
  const union = new Set([...leftSet, ...rightSet]).size;
  const jaccard = intersection / union;
  const sequence = normalizedLevenshtein(left.join(" "), right.join(" "));
  return (jaccard * 0.65) + (sequence * 0.35);
}

export function bestTitleMatch(candidateTitle: string, officialJobs: OfficialJob[], threshold = 0.58) {
  const matches = officialJobs
    .map((job) => ({ job, score: titleSimilarity(candidateTitle, job.title) }))
    .sort((a, b) => b.score - a.score);

  const best = matches[0];
  return best && best.score >= threshold ? best : null;
}

export async function fetchOfficialJobs(source: Pick<CompanySource, "ats_type" | "ats_slug">) {
  if (source.ats_type === "greenhouse") return fetchGreenhouseJobs(source.ats_slug);
  if (source.ats_type === "lever") return fetchLeverJobs(source.ats_slug);
  return fetchAshbyJobs(source.ats_slug);
}

function decodeHtml(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function tokenizeTitle(value?: string | null) {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((token) => token && !["the", "and", "remote", "hybrid", "senior", "sr", "jr", "ii", "iii"].includes(token));
}

function normalizedLevenshtein(a: string, b: string) {
  if (a === b) return 1;
  if (!a || !b) return 0;

  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  const current = Array.from({ length: b.length + 1 }, () => 0);

  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost
      );
    }
    for (let j = 0; j <= b.length; j += 1) previous[j] = current[j];
  }

  return 1 - previous[b.length] / Math.max(a.length, b.length);
}

async function fetchJson<T>(url: string) {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return (await response.json()) as T;
}

async function fetchGreenhouseJobs(boardToken: string): Promise<OfficialJob[]> {
  const payload = await fetchJson<{
    jobs?: Array<{
      id?: number | string;
      title?: string;
      location?: { name?: string };
      absolute_url?: string;
      content?: string;
      departments?: Array<{ name?: string }>;
      metadata?: Array<{ name?: string; value?: string }>;
    }>;
  }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`);

  return (payload.jobs ?? []).flatMap((job) => {
    if (!job.id || !job.title) return [];
    const rawHtmlDescription = job.content ?? "";
    return [{
      externalJobId: String(job.id),
      title: job.title,
      location: job.location?.name ?? null,
      department: job.departments?.map((department) => department.name).filter(Boolean).join(", ") || null,
      employmentType: null,
      applyUrl: job.absolute_url ?? null,
      rawHtmlDescription,
      plainTextDescription: htmlToText(rawHtmlDescription),
      sourcePayload: job
    }];
  });
}

async function fetchLeverJobs(slug: string): Promise<OfficialJob[]> {
  const jobs = await fetchJson<Array<{
    id?: string;
    text?: string;
    hostedUrl?: string;
    applyUrl?: string;
    categories?: {
      location?: string;
      team?: string;
      commitment?: string;
    };
    description?: string;
    descriptionPlain?: string;
    additionalPlain?: string;
  }>>(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`);

  return jobs.flatMap((job) => {
    if (!job.id || !job.text) return [];
    const plain = [job.descriptionPlain, job.additionalPlain].filter(Boolean).join("\n\n").trim();
    const html = job.description ?? plain;
    return [{
      externalJobId: job.id,
      title: job.text,
      location: job.categories?.location ?? null,
      department: job.categories?.team ?? null,
      employmentType: job.categories?.commitment ?? null,
      applyUrl: job.hostedUrl ?? job.applyUrl ?? null,
      rawHtmlDescription: html,
      plainTextDescription: plain || htmlToText(html),
      sourcePayload: job
    }];
  });
}

async function fetchAshbyJobs(slug: string): Promise<OfficialJob[]> {
  const payload = await fetchJson<{
    jobs?: Array<{
      id?: string;
      title?: string;
      locationName?: string;
      departmentName?: string;
      employmentType?: string;
      jobUrl?: string;
      applyUrl?: string;
      descriptionHtml?: string;
      descriptionPlain?: string;
    }>;
  }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`);

  return (payload.jobs ?? []).flatMap((job) => {
    if (!job.id || !job.title) return [];
    const rawHtmlDescription = job.descriptionHtml ?? job.descriptionPlain ?? "";
    return [{
      externalJobId: job.id,
      title: job.title,
      location: job.locationName ?? null,
      department: job.departmentName ?? null,
      employmentType: job.employmentType ?? null,
      applyUrl: job.jobUrl ?? job.applyUrl ?? null,
      rawHtmlDescription,
      plainTextDescription: job.descriptionPlain ?? htmlToText(rawHtmlDescription),
      sourcePayload: job
    }];
  });
}
