import { generate, type Choice } from "./providers.js";
import {
  buildCuratorPrompt,
  parseCuratorResponse,
  prepareExcerptWindow,
  CURATOR_CADENCE,
  type CurationResult,
} from "./core/curator.js";
import type { CharacterDefinition } from "./core/characters.js";
import type { BubbleMode, TraceFrequency, MoodId } from "./core/types.js";

export function interesting(mood: MoodId, frequency: TraceFrequency) {
  if (frequency === "lively") return true;
  if (frequency === "balanced") return mood !== "smug-relief";
  return ["spiral", "eureka", "hyped", "frustrated"].includes(mood);
}

export async function curate(
  model: Choice,
  text: string,
  character: CharacterDefinition,
  mode: BubbleMode,
  frequency: TraceFrequency,
  signal: AbortSignal,
): Promise<CurationResult> {
  if (mode === "off" || text.trim().length < CURATOR_CADENCE[frequency].minEndChars)
    return { interesting: false };
  const excerpt = prepareExcerptWindow(text);
  const prompt = buildCuratorPrompt({
    charId: character.id,
    customPets: [character],
    excerpt,
    frequency,
    mode,
  });
  const output = await generate(model, prompt, signal);
  return parseCuratorResponse(output, text);
}
