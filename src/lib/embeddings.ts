import { createHash } from "node:crypto";
import OpenAI from "openai";

export const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small";

export function hashContent(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

export function opportunityEmbeddingText(input: {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  salary?: string | null;
  category?: string | null;
  jobType?: string | null;
  description?: string | null;
}) {
  return [
    `Title: ${input.title ?? ""}`,
    `Company: ${input.company ?? ""}`,
    `Location: ${input.location ?? ""}`,
    `Compensation: ${input.salary ?? ""}`,
    `Category: ${input.category ?? ""}`,
    `Job type: ${input.jobType ?? ""}`,
    `Description: ${input.description ?? ""}`
  ].join("\n");
}

export function interpretationEmbeddingText(input: {
  reaction?: string | null;
  comment?: string | null;
  positiveSignals?: string[] | null;
  negativeSignals?: string[] | null;
  openQuestions?: string[] | null;
  inferredSummary?: string | null;
}) {
  return [
    `Reaction: ${input.reaction ?? ""}`,
    `Comment: ${input.comment ?? ""}`,
    `Positive signals: ${(input.positiveSignals ?? []).join("; ")}`,
    `Negative signals: ${(input.negativeSignals ?? []).join("; ")}`,
    `Open questions: ${(input.openQuestions ?? []).join("; ")}`,
    `Summary: ${input.inferredSummary ?? ""}`
  ].join("\n");
}

export async function createEmbedding(content: string) {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await openai.embeddings.create({
    model: embeddingModel,
    input: content
  });

  return response.data[0].embedding;
}
