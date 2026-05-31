import OpenAI from "openai";
import { NextResponse } from "next/server";

type AnalysisRequest = {
  title: string;
  company?: string;
  rawDescription: string;
};

const actions = [
  "ignore",
  "skim briefly",
  "save for later",
  "spend 10 minutes researching",
  "take recruiter call",
  "network into company",
  "seriously pursue"
] as const;

function fallbackAnalyze(input: AnalysisRequest) {
  const text = `${input.title} ${input.company ?? ""} ${input.rawDescription}`.toLowerCase();
  const strongSignals = ["founder", "ownership", "strategy", "0 to 1", "autonomy", "platform", "operator"];
  const cautionSignals = ["legacy", "ticket", "maintenance", "bureaucracy", "high volume", "cold calling"];
  const interesting = strongSignals.filter((signal) => text.includes(signal));
  const cautions = cautionSignals.filter((signal) => text.includes(signal));

  const recommendedAction =
    interesting.length >= 3
      ? "spend 10 minutes researching"
      : interesting.length >= 1
        ? "skim briefly"
        : cautions.length >= 2
          ? "ignore"
          : "save for later";

  return {
    summary: `${input.title}${input.company ? ` at ${input.company}` : ""}. This looks like a role worth a quick read, but the model needs more preference history before making a stronger call.`,
    recommendedAction,
    reasoning:
      "OpenAI is not configured yet, so Tangent used a lightweight keyword heuristic. Add OPENAI_API_KEY for richer opportunity interpretation.",
    assumptions: ["You care more about investigative value than raw title match."],
    interestingSignals: interesting,
    cautionSignals: cautions,
    normalized: {
      mode: "fallback",
      roleTitle: input.title,
      company: input.company || null
    }
  };
}

export async function POST(request: Request) {
  const input = (await request.json()) as AnalysisRequest;

  if (!input.title?.trim() || !input.rawDescription?.trim()) {
    return NextResponse.json({ error: "Title and description are required." }, { status: 400 });
  }

  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json(fallbackAnalyze(input));
  }

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await openai.responses.create({
    model: "gpt-5.1-mini",
    input: [
      {
        role: "system",
        content:
          "You are Tangent, an opportunity intelligence system. Recommend the next investigative action, not whether the job is objectively good. Be concise, uncertainty-aware, and specific."
      },
      {
        role: "user",
        content: JSON.stringify({
          allowedActions: actions,
          opportunity: input
        })
      }
    ],
    text: {
      format: {
        type: "json_schema",
        name: "opportunity_analysis",
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            summary: { type: "string" },
            recommendedAction: { type: "string", enum: actions },
            reasoning: { type: "string" },
            assumptions: { type: "array", items: { type: "string" } },
            interestingSignals: { type: "array", items: { type: "string" } },
            cautionSignals: { type: "array", items: { type: "string" } },
            normalized: { type: "object", additionalProperties: true }
          },
          required: [
            "summary",
            "recommendedAction",
            "reasoning",
            "assumptions",
            "interestingSignals",
            "cautionSignals",
            "normalized"
          ]
        }
      }
    }
  });

  const output = response.output_text;
  return NextResponse.json(JSON.parse(output));
}
