import { getCharacter, type CharacterDefinition } from "./characters.js";
import type { BubbleMode, MoodId, PetId, TraceFrequency } from "./types.js";

export interface ModelRefInput {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

export type CuratedMood =
  | "hyped"
  | "double-take"
  | "spiral"
  | "detective"
  | "eureka"
  | "frustrated"
  | "smug-relief"
  | "thinking";

export interface CuratedHighlight {
  readonly interesting: true;
  readonly mood: CuratedMood;
  readonly snippet: string;
  readonly roast: string | null;
}

export type CurationResult = CuratedHighlight | { readonly interesting: false };

const VALID_CURATED_MOODS: ReadonlySet<string> = new Set<CuratedMood>([
  "hyped",
  "double-take",
  "spiral",
  "detective",
  "eureka",
  "frustrated",
  "smug-relief",
  "thinking",
]);

/**
 * Consistent length budget:
 * Tell the curator model to target <= PROMPT_SNIPPET_TARGET chars, and give code-level
 * safety cap ~35% extra headroom (`HARD_SNIPPET_CAP`) so complete sentences never get
 * awkwardly truncated with a trailing "…" right before the payoff.
 */
export const PROMPT_SNIPPET_TARGET = 165;
export const HARD_SNIPPET_CAP = 285;

export interface CuratorCadence {
  readonly minIntervalMs: number;
  readonly minStreamChars: number;
  readonly minEndChars: number;
  readonly pendingUnreadChars: number;
}

export const CURATOR_CADENCE: Readonly<Record<TraceFrequency, CuratorCadence>> = {
  selective: {
    minIntervalMs: 4200,
    minStreamChars: 160,
    minEndChars: 55,
    pendingUnreadChars: 180,
  },
  balanced: {
    minIntervalMs: 2800,
    minStreamChars: 110,
    minEndChars: 35,
    pendingUnreadChars: 120,
  },
  lively: {
    minIntervalMs: 1600,
    minStreamChars: 75,
    minEndChars: 24,
    pendingUnreadChars: 70,
  },
};

const REFUSAL_PATTERNS = [
  /^as an ai\b/i,
  /^i cannot\b/i,
  /^i'm sorry,?\s+but\b/i,
  /^here('s| is) a\b/i,
];

// Fragments starting with a dry lowercase gerund/clause (e.g. "realizing that matching...") are awkward cuts.
const AWKWARD_FRAGMENT_START_RE =
  /^(realizing|proving|confirming|ensuring|showing|checking|updating|adding|which|that|because|while)\b/;

/**
 * During live streaming, only slice up to the last completed sentence boundary so the
 * curator NEVER sees or quotes a half-typed sentence (which causes trailing "..." cutoffs).
 */
export function findLastCompleteSentenceEnd(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i]!;
    if (ch === "\n") {
      // Treat a newline following non-empty text as a completed thought/heading boundary.
      if (text.slice(0, i).trim().length > 0) return i + 1;
    }
    if (ch === "." || ch === "!" || ch === "?") {
      // Skip decimal points like "2.55" or "3.9.0"
      if (
        ch === "." &&
        i > 0 &&
        /\d/.test(text[i - 1]!) &&
        i + 1 < text.length &&
        /\d/.test(text[i + 1]!)
      ) {
        continue;
      }
      // Require whitespace or end-of-string right after sentence punctuation (or closing quote/paren)
      const next = text[i + 1];
      if (next === undefined || /\s|["')\]”]/.test(next)) {
        // Skip ellipses "..." in the middle of streaming
        if (ch === "." && text[i - 1] === "." && text[i - 2] === ".") {
          continue;
        }
        return i + 1;
      }
    }
  }
  return 0;
}

function stripMarkdown(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

function normalizeForMatch(s: string): string {
  return stripMarkdown(s)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function cleanSnippetText(raw: string): string | null {
  const cleaned = stripMarkdown(raw)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/^\s*(?:[>#\-•]+|\*(?=\s)|\d+[.)])\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length < 10) return null;
  if (REFUSAL_PATTERNS.some((re) => re.test(cleaned))) return null;
  return cleaned;
}

/**
 * Given a cleaned candidate snippet and the original trace, verify it is genuinely verbatim
 * AND if the LLM accidentally stopped mid-sentence (or appended "..."), snap cleanly to the
 * actual end of that sentence in the source trace whenever it fits within HARD_SNIPPET_CAP.
 */
export function verifyVerbatimSnippet(rawSnippet: string, sourceTrace: string): string | null {
  const cleaned = cleanSnippetText(rawSnippet);
  if (!cleaned) return null;

  // Reject awkward lowercase participial cuts like "realizing that X prevents Y"
  if (AWKWARD_FRAGMENT_START_RE.test(cleaned)) return null;

  const hadTrailingEllipsis = /(\.{3}|…)$/.test(cleaned);
  const coreRaw = cleaned.replace(/(\.{3}|…)+$/, "").trim();
  if (coreRaw.length < 10) return null;

  // Find the entire candidate in one place, preserving the source's punctuation.
  // Matching most of the words could silently drop a negation or join two thoughts.
  const flat = stripMarkdown(sourceTrace).replace(/\s+/g, " ").trim();
  const index = normalizeForMatch(flat).indexOf(normalizeForMatch(coreRaw));
  if (index === -1 || coreRaw.length > HARD_SNIPPET_CAP) return null;
  let exact = flat.slice(index, index + coreRaw.length);
  if (normalizeForMatch(exact) !== normalizeForMatch(coreRaw)) return null;
  if (!/[.!?]["'”’)]*$/.test(exact)) {
    const tail = flat.slice(index + exact.length, index + HARD_SNIPPET_CAP);
    const ending = tail.match(/^.*?[.!?]+["'”’)]*(?=\s|$)/);
    if (!ending) return null;
    exact += ending[0];
  }
  return exact;
}

export function sanitizeRoast(raw: unknown, maxLen = 115): string | null {
  if (typeof raw !== "string") return null;
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  let cleaned = stripMarkdown(firstLine)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/^[A-Z0-9_-]{2,14}:\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length < 4) return null;
  if (REFUSAL_PATTERNS.some((re) => re.test(cleaned))) return null;

  if (cleaned.length > maxLen) {
    const sliced = cleaned.slice(0, maxLen - 1);
    const lastSpace = sliced.lastIndexOf(" ");
    cleaned = `${(lastSpace > maxLen * 0.55 ? sliced.slice(0, lastSpace) : sliced).replace(/[,;:\s]+$/, "")}…`;
  }
  return cleaned;
}

export function buildCuratorPrompt(input: {
  readonly excerpt: string;
  readonly charId: PetId;
  readonly mode: BubbleMode;
  readonly frequency?: TraceFrequency;
  readonly alreadyShown?: readonly string[];
  readonly customPets?: readonly CharacterDefinition[];
}): string {
  const includeRoast = input.mode === "hybrid" || input.mode === "roast";
  const frequency: TraceFrequency = input.frequency ?? "balanced";
  const char = getCharacter(input.charId, input.customPets);

  const moodList =
    frequency === "lively"
      ? "hyped|eureka|double-take|spiral|detective|frustrated|smug-relief|thinking"
      : "hyped|eureka|double-take|spiral|detective|frustrated|smug-relief";
  const snippetSpec = `EXACT complete verbatim sentence copied word-for-word from the trace (20-${PROMPT_SNIPPET_TARGET} chars, MUST end at a real sentence ending, NEVER end with '...' or cut mid-phrase)`;
  const schema = includeRoast
    ? `{"interesting":true,"mood":"${moodList}","snippet":"${snippetSpec}","roast":"one sharp <=85-char reaction in character voice"}`
    : `{"interesting":true,"mood":"${moodList}","snippet":"${snippetSpec}"}`;

  const sensitivityRule =
    frequency === "selective"
      ? 'HIGH BAR (SELECTIVE MODE): Return {"interesting":false} for ordinary debugging narration, routine plans, or mild observations. ONLY return interesting:true for genuine bursts of excitement, funny or vivid personality, dramatic breakthroughs, or real spirals!'
      : frequency === "lively"
        ? 'LIVELY PLAY-BY-PLAY MODE: Be generous and surface the best line from MOST thinking blocks! Return interesting:true whenever the model has an insight, notices a detail, forms a plan, weighs options, pivots, explains why it is acting, investigates a clue, or shows any personality, curiosity, caution, or satisfaction — even during routine coding/debugging. Use mood "thinking" or "detective" if it is an interesting analytical thought without big drama. Only return {"interesting":false} if the excerpt is totally trivial empty filler (like just "Checking file." with nothing else).'
        : 'SKIP PURELY DRY PROCEDURAL NARRATION: Return {"interesting":false} ONLY when the entire excerpt is bland, robotic status reporting with zero feeling, realization, or personality (e.g., "I am checking git status", "I am running pytest on the deployment tests", "I am verifying src/index.ts", "I am wrapping up with a quick quality pass"). If there IS a human spark, excitement, admiration, surprise, realization, or humor, return interesting:true!';

  const lines = [
    "You are a sharp, fun personality editor watching an AI coding model's private thinking trace (especially Gemini 4 Neon, famous for its 'golden retriever / gifted kid on happy pills' energy, celebrating wins, admiring clean code, sudden realizations, concerned-alien formality, and melodramatic spirals).",
    "Pick out moments where genuine personality, emotion, enthusiasm, surprise, relief, humor, self-doubt, or a satisfying insight/breakthrough peeks through:",
    "- hyped: Golden-retriever enthusiasm, celebrating a merge/win, admiring clean architecture, feeling thrilled/excited/liberated/empowered/captivated/astounded, praising the user or another model, feeling like it 'struck gold', or ready to make 'bold choices'.",
    "- eureka: Real breakthroughs, 'Aha!', spotting the root cause of a bug ('Spotting that changed everything', 'Finally spotted why...'), stumbling upon something fascinating, or cracking a tricky puzzle.",
    "- double-take: Sudden catches, realizations, near-misses, or pivots ('Wait a second...', 'I just realized my mock used...', 'Without doing X I would break...').",
    "- spiral: Self-doubt, overthinking loops, catching a blunder, or Victorian self-flagellation ('Oh no', 'I messed up', 'monument to hubris').",
    "- detective: Suspicious sleuthing, close investigation, or amusingly intense/formal phrasing ('aggressively auditing', 'guarantee absolute integrity', 'weirdly specific', 'keeping safety protocols top of mind').",
    "- frustrated: Exasperation at stubborn tests, flaky tools, or repeated errors.",
    "- smug-relief: Warm relief, quiet pride, or satisfaction after a clean win or fix.",
    ...(frequency === "lively"
      ? [
          "- thinking: Thoughtful planning, weighing tradeoffs, or a crisp play-by-play realization about what to do next.",
        ]
      : []),
    sensitivityRule,
    `SNIPPET RULES: Copy ONE complete sentence (or two short punchy sentences) VERBATIM from the trace, targeting 20–${PROMPT_SNIPPET_TARGET} characters (up to ${HARD_SNIPPET_CAP} chars if one vivid sentence is slightly longer). Pick the most emotional, funny, or insightful sentence — NOT a dry filename list or lowercase fragment like "realizing that...". Never truncate with "..." or cut off mid-sentence!`,
  ];

  if (includeRoast) {
    lines.push(`For \`roast\`, adopt this persona: ${char.aiPersona}`);
  }

  if (input.alreadyShown && input.alreadyShown.length > 0) {
    lines.push(
      `Already shown earlier (do NOT repeat unless there is something NEW and better): ${input.alreadyShown
        .slice(-2)
        .map((q) => JSON.stringify(q))
        .join(", ")}`,
    );
  }

  lines.push(
    `Return ONLY compact valid JSON with no markdown fences:\n{"interesting":false}\nOR:\n${schema}`,
    `Thinking trace excerpt:\n"""\n${input.excerpt}\n"""`,
  );

  return lines.join("\n\n");
}

export function parseCuratorResponse(raw: string, sourceTrace: string): CurationResult {
  const unfenced = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  const firstBrace = unfenced.indexOf("{");
  const lastBrace = unfenced.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    return { interesting: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(unfenced.slice(firstBrace, lastBrace + 1));
  } catch {
    return { interesting: false };
  }

  if (!parsed || typeof parsed !== "object") {
    return { interesting: false };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.interesting !== true) {
    return { interesting: false };
  }

  const rawSnippet = typeof obj.snippet === "string" ? obj.snippet : "";
  const verified = verifyVerbatimSnippet(rawSnippet, sourceTrace);
  if (!verified) {
    return { interesting: false };
  }

  const moodRaw = typeof obj.mood === "string" ? obj.mood.trim().toLowerCase() : "hyped";
  const mood: CuratedMood = VALID_CURATED_MOODS.has(moodRaw) ? (moodRaw as CuratedMood) : "hyped";

  return {
    interesting: true,
    mood,
    snippet: verified,
    roast: sanitizeRoast(obj.roast),
  };
}

/**
 * Keep both the opening punchline (where Gemini 4 Neon often expresses excitement/realizations)
 * and the latest tail when a reasoning block is very long.
 */
export function prepareExcerptWindow(excerpt: string, maxChars = 1400): string {
  const trimmed = excerpt.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const headLen = Math.floor(maxChars * 0.46);
  const tailLen = maxChars - headLen - 5;
  return `${trimmed.slice(0, headLen).trimEnd()}\n...\n${trimmed.slice(-tailLen).trimStart()}`;
}
