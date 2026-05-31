import OpenAI from "openai";

type JobRatingInput = {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  salary?: string | null;
  category?: string | null;
  jobType?: string | null;
  description?: string | null;
  tasteMemory?: Array<{
    signal: string;
    direction: string;
    confidence: number;
    evidence_count: number;
  }>;
};

export type JobRating = {
  suggestedAction: string;
  confidence: number;
  reasoning: string;
  positiveSignals: string[];
  negativeSignals: string[];
  questionsToCheck: string[];
  provider: "openai" | "heuristic";
};

const actions = ["skip", "maybe", "cold_apply", "investigate", "network_in", "pursue_hard"] as const;

const ratingSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    suggestedAction: { type: "string", enum: actions },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    reasoning: { type: "string" },
    positiveSignals: { type: "array", items: { type: "string" } },
    negativeSignals: { type: "array", items: { type: "string" } },
    questionsToCheck: { type: "array", items: { type: "string" } }
  },
  required: ["suggestedAction", "confidence", "reasoning", "positiveSignals", "negativeSignals", "questionsToCheck"]
} as const;

export async function rateJob(input: JobRatingInput): Promise<JobRating> {
  if (!process.env.OPENAI_API_KEY) return heuristicRating(input);

  try {
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-5-nano",
      input: [
        {
          role: "system",
          content: [
            "You are Tangent, an opportunity discovery and preference-learning system.",
            "Recommend the next investigative action, not whether a job is objectively good.",
            "Use the user's taste memory as soft evidence, not rigid rules.",
            "Be decisive and concrete. No throat-clearing, no generic caveats, no consulting-speak.",
            "The reasoning field must be one sharp sentence under 18 words.",
            "Do not say both sides are possible unless the suggested action is maybe.",
            "If the job description is only a preview, put that in questionsToCheck, not the reasoning.",
            "Do not judge fit from aggregator compensation estimates; use compensation only when the JD text itself states a credible range.",
            "Your output must help decide whether this deserves user attention right now."
          ].join(" ")
        },
        {
          role: "user",
          content: JSON.stringify({
            allowedActions: actions,
            opportunity: {
              title: input.title,
              company: input.company,
              location: input.location,
              category: input.category,
              jobType: input.jobType,
              descriptionPreview: input.description?.slice(0, 5000)
            },
            tasteMemory: input.tasteMemory ?? []
          })
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "job_rating",
          schema: ratingSchema
        }
      }
    });

    const parsed = JSON.parse(response.output_text) as Omit<JobRating, "provider">;
    return {
      ...parsed,
      confidence: Math.max(0, Math.min(1, parsed.confidence)),
      provider: "openai"
    };
  } catch (error) {
    console.warn(`OpenAI job rating failed; falling back to heuristic. ${error instanceof Error ? error.message : String(error)}`);
    return heuristicRating(input);
  }
}

function heuristicRating(input: JobRatingInput): JobRating {
  const text = [input.title, input.company, input.location, input.description].filter(Boolean).join(" ").toLowerCase();
  const negativeSignals: string[] = [];
  const positiveSignals: string[] = [];

  if (text.includes("analyst")) negativeSignals.push("Title may indicate lower seniority.");
  if (text.includes("insurance")) negativeSignals.push("Industry may be less appealing based on prior reactions.");
  if (text.includes("director") || text.includes("portfolio") || text.includes("strategy")) {
    positiveSignals.push("Strategic scope signal.");
  }

  const suggestedAction = positiveSignals.length > negativeSignals.length ? "investigate" : negativeSignals.length ? "maybe" : "maybe";

  return {
    suggestedAction,
    confidence: 0.25,
    reasoning: positiveSignals.length ? "Enough strategic scope to justify a quick look." : "Too little signal to spend real time yet.",
    positiveSignals,
    negativeSignals,
    questionsToCheck: ["Open the source JD before making a real decision."],
    provider: "heuristic"
  };
}
