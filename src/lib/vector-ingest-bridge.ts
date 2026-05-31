import { execFile } from "child_process";
import { existsSync } from "fs";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

function pythonCandidates() {
  return [
    process.env.VECTOR_PYTHON_PATH,
    "python",
    "py",
    "C:\\Users\\thoma\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\python\\python.exe"
  ].filter(Boolean) as string[];
}

async function runPython(args: string[]) {
  let lastError: unknown;
  for (const python of pythonCandidates()) {
    if (python.includes("\\") && !existsSync(python)) continue;
    try {
      const { stdout } = await execFileAsync(python, ["-m", "vector_ingest", ...args], {
        cwd: process.cwd(),
        env: process.env,
        maxBuffer: 1024 * 1024 * 20,
        windowsHide: true
      });
      return stdout;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not run vector_ingest Python bridge.");
}

export type VectorAppFeedJob = {
  local_job_id: number;
  title: string;
  company: string | null;
  source_url: string | null;
  raw_description: string;
  summary: string;
  external_source: string;
  external_id: string;
  location: string | null;
  salary: string | null;
  category: string | null;
  job_type: string | null;
  normalized: Record<string, unknown>;
};

export async function fetchVectorAppFeed(
  limit: number,
  mode = "auto",
  profile?: {
    targetCompFloor?: number | null;
    targetLocations?: string | null;
    targetSeniorityFloor?: string | null;
    workMode?: string | null;
    authorization?: string | null;
    preferredRoleFamilies?: string | null;
    excludedFunctions?: string | null;
  }
) {
  const args = ["app-feed", "--limit", String(limit), "--mode", mode];
  if (profile?.targetCompFloor) args.push("--target-comp-floor", String(profile.targetCompFloor));
  if (profile?.targetLocations) args.push("--target-locations", profile.targetLocations);
  if (profile?.targetSeniorityFloor) args.push("--target-seniority-floor", profile.targetSeniorityFloor);
  if (profile?.workMode) args.push("--work-mode", profile.workMode);
  if (profile?.authorization) args.push("--authorization", profile.authorization);
  if (profile?.preferredRoleFamilies) args.push("--preferred-role-families", profile.preferredRoleFamilies);
  if (profile?.excludedFunctions) args.push("--excluded-functions", profile.excludedFunctions);
  const stdout = await runPython(args);
  return JSON.parse(stdout) as { mode: string; target_profile?: Record<string, unknown>; jobs: VectorAppFeedJob[] };
}

export async function recordVectorAppReaction(input: {
  localJobId: number;
  interest: number;
  attainability: number;
  verdict: string;
  tags: string[];
  comment?: string | null;
}) {
  const args = [
    "app-react",
    "--local-job-id",
    String(input.localJobId),
    "--interest",
    String(input.interest),
    "--attainability",
    String(input.attainability),
    "--verdict",
    input.verdict,
    "--tags",
    input.tags.join(",")
  ];
  if (input.comment) args.push("--comment", input.comment);
  const stdout = await runPython(args);
  return JSON.parse(stdout) as Record<string, unknown>;
}

export async function fetchVectorAdminReport(limit = 200) {
  const stdout = await runPython(["admin-report", "--limit", String(limit)]);
  return JSON.parse(stdout) as Record<string, any>;
}

export async function runVectorAdminAction(action: string, limit = 30) {
  const stdout = await runPython(["admin-action", action, "--limit", String(limit)]);
  return JSON.parse(stdout) as Record<string, unknown>;
}
