import OpenAI from "openai";

type Interpretation = {
  positiveSignals: string[];
  negativeSignals: string[];
  openQuestions: string[];
  inferredSummary: string;
  confidence: number;
  provider: "openai" | "heuristic";
};

const signalRules = [
  {
    signal: "Compensation below threshold",
    keywords: ["low comp", "comp is low", "salary is low", "salary", "compensation", "underpaid"]
  },
  {
    signal: "Seniority or title too low",
    keywords: ["low level", "title", "analyst", "manager", "seniority", "junior"]
  },
  {
    signal: "Low autonomy or leverage concern",
    keywords: ["autonomy", "leverage", "ownership", "scope", "decision", "low agency"]
  },
  {
    signal: "Work texture uninteresting",
    keywords: ["boring", "not interesting", "uninteresting", "maintenance", "implementation-heavy", "implementation"]
  },
  {
    signal: "Geography is a negative signal",
    keywords: ["geography", "location", "commute", "relocate", "onsite"]
  },
  {
    signal: "Industry or company category is unappealing",
    keywords: ["insurance", "bank", "boring industry", "industry", "legacy"]
  },
  {
    signal: "Qualification mismatch concern",
    keywords: ["not qualified", "doubt i'm qualified", "overqualified", "underqualified"]
  },
  {
    signal: "Strong role scope or strategic leverage",
    keywords: ["strategy", "portfolio", "market insights", "lead", "director", "ownership", "growth"]
  },
  {
    signal: "Worth lightweight outbound",
    keywords: ["cold apply", "apply", "intro", "network", "recruiter"]
  }
];

const positiveReactions = new Set(["cold_apply", "investigate", "network_in", "pursue_hard"]);
const negativeReactions = new Set(["skip"]);

type InterpretationInput = {
  reaction: string;
  comment?: string | null;
  title?: string | null;
  company?: string | null;
  description?: string | null;
  location?: string | null;
  salary?: string | null;
  category?: string | null;
  jobType?: string | null;
};

const interpretationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    positiveSignals: { type: "array", items: { type: "string" } },
    negativeSignals: { type: "array", items: { type: "string" } },
    openQuestions: { type: "array", items: { type: "string" } },
    inferredSummary: { type: "string" },
    confidence: { type: "number", minimum: 0, maximum: 1 }
  },
  required: ["positiveSignals", "negativeSignals", "openQuestions", "inferredSummary", "confidence"]
} as const;

export async function interpretReaction(input: InterpretationInput): Promise<Interpretation> {
  if (process.env.OPENAI_API_KEY) {
    try {
      return await interpretReactionWithOpenAI(input);
    } catch (error) {
      console.warn(`OpenAI interpretation failed; falling back to heuristic. ${errorMessage(error)}`);
    }
  }

  return interpretReactionHeuristically(input);
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function interpretReactionHeuristically(input: InterpretationInput): Interpretation {
  const hasComment = Boolean(input.comment?.trim());
  const text = hasComment ? input.comment!.toLowerCase() : "";
  const matched = signalRules
    .filter((rule) => rule.keywords.some((keyword) => text.includes(keyword)))
    .map((rule) => rule.signal);

  const positiveSignals = positiveReactions.has(input.reaction) ? matched : [];
  const negativeSignals = negativeReactions.has(input.reaction) ? matched : [];
  const openQuestions: string[] = [];

  if (!hasComment) {
    openQuestions.push("No comment was provided, so the reason behind this reaction is unclear.");
  }

  if (input.reaction === "maybe") {
    openQuestions.push("What would move this from maybe into either skip or investigate?");
  }

  if (matched.length === 0 && hasComment) {
    openQuestions.push("This comment did not match a known signal yet; review manually.");
  }

  const inferredSummary = summarize(input.reaction, matched, hasComment);
  const confidence = hasComment ? Math.min(0.75, 0.4 + matched.length * 0.12) : 0.18;

  return {
    positiveSignals,
    negativeSignals,
    openQuestions,
    inferredSummary,
    confidence,
    provider: "heuristic"
  };
}

async function interpretReactionWithOpenAI(input: InterpretationInput): Promise<Interpretation> {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await openai.responses.create({
    model: process.env.OPENAI_MODEL || "gpt-5-nano",
    input: [
      {
        role: "system",
        content: [
          "You interpret career opportunity reactions for Tangent.",
          "Your job is not to decide whether the job is good.",
          "Infer what the user's reaction/comment reveals about their professional taste.",
          "Be specific, uncertainty-aware, and avoid psychologizing.",
          "Use short signal labels. Keep open questions actionable.",
          "If the job description appears excerpted or incomplete, avoid over-attributing signals from missing context.",
          "If there is no user comment, do not infer durable preferences from title, company, industry, location, salary, or job type.",
          "For an uncommented skip, usually return empty positiveSignals and negativeSignals, one open question about the missing reason, and confidence at or below 0.25.",
          "Only create durable taste signals when the reaction comment explicitly names a reason, or when the reaction is strongly positive and the role evidence is unusually clear."
        ].join(" ")
      },
      {
        role: "user",
        content: JSON.stringify({
          reaction: input.reaction,
          comment: input.comment,
          hasComment: Boolean(input.comment?.trim()),
          opportunity: {
            title: input.title,
            company: input.company,
            location: input.location,
            salary: input.salary,
            category: input.category,
            jobType: input.jobType,
            descriptionPreview: input.description?.slice(0, 4000)
          }
        })
      }
    ],
    text: {
      format: {
        type: "json_schema",
        name: "reaction_interpretation",
        schema: interpretationSchema
      }
    }
  });

  const parsed = JSON.parse(response.output_text) as Omit<Interpretation, "provider">;
  return {
    ...parsed,
    confidence: Math.max(0, Math.min(1, parsed.confidence)),
    provider: "openai"
  };
}

function summarize(reaction: string, signals: string[], hasComment: boolean) {
  const reactionLabel = reaction.replaceAll("_", " ");
  if (signals.length > 0) {
    return `Interpreted ${reactionLabel} as driven by: ${signals.join("; ")}.`;
  }

  if (hasComment) {
    return `Captured ${reactionLabel}, but the comment needs a new signal category.`;
  }

  return `Captured ${reactionLabel}, with low confidence because no reason was provided.`;
}
