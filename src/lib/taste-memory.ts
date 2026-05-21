export type TasteMemoryPatch = {
  signal: string;
  direction: "positive" | "negative" | "unclear";
  confidenceDelta: number;
  evidence: string;
};

export function memoryPatchesFromInterpretation(input: {
  reaction: string;
  comment?: string | null;
  positiveSignals: string[];
  negativeSignals: string[];
  openQuestions: string[];
  inferredSummary: string;
}): TasteMemoryPatch[] {
  const patches: TasteMemoryPatch[] = [];
  for (const signal of input.positiveSignals) {
    patches.push({
      signal,
      direction: "positive",
      confidenceDelta: input.comment ? 0.08 : 0.04,
      evidence: input.inferredSummary
    });
  }
  for (const signal of input.negativeSignals) {
    patches.push({
      signal,
      direction: "negative",
      confidenceDelta: input.comment ? 0.08 : 0.04,
      evidence: input.inferredSummary
    });
  }
  for (const question of input.openQuestions) {
    patches.push({
      signal: question,
      direction: "unclear",
      confidenceDelta: 0.03,
      evidence: input.inferredSummary
    });
  }
  return patches;
}
