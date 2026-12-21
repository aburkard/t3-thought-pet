import { describe, expect, it } from "vitest";
import {
  buildCuratorPrompt,
  findLastCompleteSentenceEnd,
  parseCuratorResponse,
  prepareExcerptWindow,
  verifyVerbatimSnippet,
} from "../core/curator.js";

describe("curator parsing, sentence boundaries & verbatim verification", () => {
  it("finds complete sentence boundaries while skipping decimals and unfinished streaming tails", () => {
    const partial =
      "I'm incredibly excited! Shrinking our image from 2.55 GB down to a remarkably lean";
    const cut = findLastCompleteSentenceEnd(partial);
    expect(partial.slice(0, cut)).toBe("I'm incredibly excited!");

    const complete =
      "I am absolutely astounded by this latest breakthrough on the build cache, shrinking our Docker image from 2.55 GB down to a remarkably lean 410 MB. Next step";
    const cut2 = findLastCompleteSentenceEnd(complete);
    expect(complete.slice(0, cut2)).toBe(
      "I am absolutely astounded by this latest breakthrough on the build cache, shrinking our Docker image from 2.55 GB down to a remarkably lean 410 MB.",
    );
  });

  it("snaps truncated mid-sentence LLM quotes forward to the actual sentence ending so punchlines never end in ...", () => {
    const trace =
      "I am absolutely astounded by this latest breakthrough on the build cache, successfully shrinking our container image from 2.55 GB down to a remarkably lean 380 MB. Next I will check the logs.";
    const snapped = verifyVerbatimSnippet(
      "I am absolutely astounded by this latest breakthrough on the build cache, successfully shrinking our container image from 2.55 GB down to a remarkably lean...",
      trace,
    );
    expect(snapped).toBe(
      "I am absolutely astounded by this latest breakthrough on the build cache, successfully shrinking our container image from 2.55 GB down to a remarkably lean 380 MB.",
    );
  });

  it("rejects awkward lowercase participial fragments and fabricated paraphrases", () => {
    const trace =
      "After inspecting the worker loop and realizing that matching cache_key against active_entry already prevents re-attempting failed jobs, I will leave it unchanged.";
    expect(
      verifyVerbatimSnippet(
        "realizing that matching cache_key against active_entry already prevents re-attempting failed jobs",
        trace,
      ),
    ).toBeNull();

    expect(
      verifyVerbatimSnippet(
        "Whoa, this codebase is totally wild and broken!",
        "Let me check package.json and verify dependencies.",
      ),
    ).toBeNull();
  });

  it("parses valid interesting JSON responses (including hyped mood and fenced JSON)", () => {
    const trace =
      "Wow, that note is incredibly liberating. That trust in my creative judgment is incredibly motivating, and I'm ready to make some bold choices!";
    expect(parseCuratorResponse('{"interesting":false}', trace)).toEqual({
      interesting: false,
    });

    const parsed = parseCuratorResponse(
      '```json\n{"interesting":true,"mood":"hyped","snippet":"That trust in my creative judgment is incredibly motivating, and I\'m ready to make some bold choices!"}\n```',
      trace,
    );
    expect(parsed).toEqual({
      interesting: true,
      mood: "hyped",
      snippet:
        "That trust in my creative judgment is incredibly motivating, and I'm ready to make some bold choices!",
      roast: null,
    });
  });

  it("builds prompts that include previously shown quotes and only request roasts in hybrid/roast modes", () => {
    const verbatimPrompt = buildCuratorPrompt({
      excerpt: "I'm incredibly excited!",
      charId: "goldie",
      mode: "verbatim",
      alreadyShown: ["Wait a second!"],
    });
    expect(verbatimPrompt).toContain("Already shown earlier");
    expect(verbatimPrompt).not.toContain('"roast"');

    const hybridPrompt = buildCuratorPrompt({
      excerpt: "I'm incredibly excited!",
      charId: "goldie",
      mode: "hybrid",
    });
    expect(hybridPrompt).toContain('"roast"');
    expect(hybridPrompt).toContain("GOLDIE");
  });
  it("accepts vivid complete sentences up to 285 chars without dropping them", () => {
    const trace =
      "I am thrilled to spot the exact moment the outgoing bundle executed its scope finalizer one last time in the logs as the service successfully swapped it out for our new handoff bundle, confirming the transition sequence is operating precisely as engineered.";
    expect(verifyVerbatimSnippet(trace, trace)).toBe(trace);
  });
});
