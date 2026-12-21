import { CURATOR_CADENCE } from "./core/curator.js";
import { connect, type Choice } from "./opencode.js";
import { modelMenu } from "./model-menu.js";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { renderToString } from "solid-js/web";
import { PetSprite } from "./gui/sprites.js";
import { readCustomPetsSync, resolvePetsDir } from "./gui/pet-files.js";
import { createFloatingPetController } from "./gui/floating-window.js";
import type { FloatingPetAction, FloatingPetSync } from "./gui/contract.js";
import { allCharacters, getCharacter, pickPokeLine, pickCharacterQuip } from "./core/characters.js";
import { buildCustomCharacterDefinition, sanitizeCustomSvg } from "./core/custom-pets.js";
import { createInitialEmotionState, reduceEmotionState } from "./core/emotion-engine.js";
import { DEMO_MELTDOWN_BEATS as beats } from "./core/demo-script.js";
import {
  PET_SIZE_PX,
  PET_SIZES,
  BUBBLE_FONTS,
  TRACE_FREQUENCIES,
  BUBBLE_MODES,
  type MoodId,
  type PetSize,
  type BubbleMode,
  type BubbleFont,
  type TraceFrequency,
} from "./core/types.js";
import { T3Source, type Update } from "./source.js";
import { curate, interesting } from "./highlights.js";

const options: { demo?: boolean; check?: boolean; thread?: string; db?: string; models?: boolean } =
  JSON.parse(process.env.THOUGHT_PET_OPTIONS ?? "{}");
if (process.argv.includes("--demo")) options.demo = true;
const file = resolve(
  options.db ?? join(process.env.T3CODE_HOME || join(homedir(), ".t3"), "userdata", "statev2.sqlite"),
);

if (options.models) {
  connect(AbortSignal.timeout(5000))
    .then((c) => c.list())
    .then((models) => {
      for (const m of models) console.log(m.route + " · " + m.spec);
    })
    .catch(() => {
      console.error("OpenCode catalog unavailable. Start the local OpenCode 2 service.");
      process.exitCode = 1;
    });
} else if (options.check) {
  try {
    const source = new T3Source(file, options.thread);
    source.poll();
    source.close();
    console.log("T3 Code database readable. Turn and item queries passed.");
  } catch {
    console.error("Cannot read the T3 Code v2 database. Check --db and your T3 version.");
    process.exitCode = 1;
  }
} else {
  const { app } = require("electron") as typeof import("electron");
  app.setName("T3 Thought Pet");
  app.setPath("userData", join(app.getPath("appData"), "T3 Thought Pet"));
  if (!app.requestSingleInstanceLock()) {
    console.error("Thought Pet is already running.");
    app.quit();
  } else {
    app.whenReady().then(() => start(app));
  }
}

interface Settings {
  curator?: Choice;
  character: string;
  size: PetSize;
  mode: BubbleMode;
  font: BubbleFont;
  frequency: TraceFrequency;
  x: number;
  y: number;
}

function preferences(path: string): Settings {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    /* first run */
  }
  const choice = <T extends string>(options: readonly T[], value: T | undefined, fallback: T) =>
    value && options.includes(value) ? value : fallback;
  return {
    curator:
      typeof saved.curator?.spec === "string" &&
      ["ChatGPT login", "Claude Agent login", "Other billing"].includes(saved.curator.route)
        ? saved.curator
        : undefined,
    character: typeof saved.character === "string" ? saved.character : "goldie",
    size: choice(PET_SIZES, saved.size, "normal"),
    mode: choice(BUBBLE_MODES, saved.mode, "verbatim"),
    font: choice(BUBBLE_FONTS, saved.font, "comic"),
    frequency: choice(TRACE_FREQUENCIES, saved.frequency, "balanced"),
    x: Number.isFinite(saved.x) ? saved.x! : -1,
    y: Number.isFinite(saved.y) ? saved.y! : -1,
  };
}

function start(app: Electron.App) {
  app.dock?.hide();
  const settingsPath = join(app.getPath("userData"), "pet.json");
  const prefs = preferences(settingsPath);
  const loadPets = () => readCustomPetsSync(resolvePetsDir()).pets;
  let packs = loadPets();
  let custom = packs.map(buildCustomCharacterDefinition);
  let pet = getCharacter(prefs.character, custom);
  let state = createInitialEmotionState();
  let source: T3Source | undefined;
  let paused = false;
  let provider = "";
  let run = "";
  let demo = -1;
  let demoTimer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let offline = false;
  let scanAfter = 0;
  let retryAt = 0;
  let waitingForDatabase = false;
  let bubble: FloatingPetSync["bubble"] = null;
  let bubbleUntil = 0;
  let pokedUntil = 0;
  let previousPoke: string | null = null;
  let lastRender = "";
  const status = () =>
    demo >= 0
      ? "Demo"
      : paused
        ? "Paused"
        : !source
          ? "Waiting for T3 Code"
          : (state.running ? "Watching " + provider : "Ready for T3 Code") +
            (offline
              ? " · Using phrase matching"
              : prefs.curator
                ? " · " + prefs.curator.spec
                : " · Local");
  const window = createFloatingPetController({
    status,
    paused: () => paused,
    models: options.demo
      ? () => []
      : modelMenu(
          () => prefs.curator,
          (choice) => {
            request?.abort();
            prefs.curator = choice;
            offline = false;
            scanAfter = 0;
            action({ type: "setCurator" });
          },
        ),
    onAction: action,
    log: () => {
      console.error("Unable to open the Thought Pet window or menu.");
    },
  });

  function speak(quote: string | null, roast: string | null, label: string | null = null, ms = 8000) {
    bubble = { kind: prefs.mode, quote, roast, status: label };
    bubbleUntil = Date.now() + ms;
  }

  function highlight(quote: string, mood: MoodId, roast: string | null = null) {
    if (prefs.mode === "off" && demo < 0) return;
    speak(
      prefs.mode === "roast" ? null : quote,
      prefs.mode === "verbatim" ? null : roast || pickCharacterQuip(pet.id, mood, null, custom),
      demo >= 0 ? "Demo" : provider,
    );
  }

  function paint() {
    const now = Date.now();
    if (now >= bubbleUntil) bubble = null;
    const mood =
      beats[demo]?.mood ?? (!state.running && now - state.updatedAt > 4500 ? "idle" : state.mood);
    const poked = now < pokedUntil;
    const key = JSON.stringify([prefs, mood, bubble, poked, demo, paused, status()]);
    if (lastRender === key) return;
    lastRender = key;
    const pack = packs.find((p) => p.id === pet.id);
    const svgHtml =
      (pack && sanitizeCustomSvg(pack.svgs[mood] ?? pack.svgs.idle ?? "", "t3", { mood, poked })) ||
      renderToString(() => PetSprite({ character: pet.id, mood, poked }));
    if (
      !window.sync({
        enabled: true,
        svgHtml,
        name: pet.shortName,
        mood,
        poked,
        accentColor: pet.accentColor,
        petPx: PET_SIZE_PX[prefs.size],
        eyeTracking: true,
        dim: mood === "idle" && !bubble,
        demoRunning: demo >= 0,
        bubbleFont: prefs.font,
        posX: prefs.x,
        posY: prefs.y,
        bubble,
        menu: {
          character: pet.id,
          size: prefs.size,
          bubbleMode: prefs.mode,
          traceFrequency: prefs.frequency,
          bubbleFont: prefs.font,

          demoRunning: demo >= 0,
          characters: allCharacters(custom).map((c) => ({
            id: c.id,
            name: c.shortName,
            tag: c.roastTag,
          })),
        },
      })
    ) {
      console.error("Thought Pet could not start its floating window.");
      app.quit();
    }
  }

  function reset() {
    waitingForDatabase = false;
    source?.close();
    source = undefined;
    retryAt = 0;
    run = "";
    state = createInitialEmotionState();
    bubble = null;
    request?.abort();
    clearTimeout(demoTimer);
    demo = -1;
  }

  function play(index: number) {
    const beat = beats[index];
    if (!beat) {
      reset();
      if (options.demo) {
        app.quit();
        return;
      }
    } else {
      demo = index;
      highlight(beat.verbatim, beat.mood);
      demoTimer = setTimeout(() => play(index + 1), beat.durationMs);
    }
    paint();
  }

  function action({ type, value, x, y }: FloatingPetAction) {
    switch (type) {
      case "hide":
        app.quit();
        return;
      case "dismiss":
        bubble = null;
        request?.abort();
        break;
      case "poke":
        pokedUntil = Date.now() + 650;
        previousPoke = pickPokeLine(pet.id, previousPoke, custom);
        speak(null, previousPoke, null, 3600);
        break;
      case "move":
        prefs.x = x!;
        prefs.y = y!;
        break;
      case "resetPosition":
        prefs.x = prefs.y = -1;
        window.resetPosition();
        break;
      case "pause":
        if (options.demo) {
          app.quit();
          return;
        }
        paused = !paused;
        reset();
        break;
      case "toggleDemo": {
        const playing = demo >= 0;
        reset();
        if (!playing) return play(0);
        if (options.demo) {
          app.quit();
          return;
        }
        break;
      }
      case "reloadCustom":
        packs = loadPets();
        custom = packs.map(buildCustomCharacterDefinition);
        lastRender = "";
        speak(null, packs.length ? "Custom pets reloaded" : "No custom pets found", null, 3000);
        break;
      case "setCharacter":
        prefs.character = value!;
        bubble = null;
        request?.abort();
        break;
      case "setSize":
        prefs.size = value as PetSize;
        break;
      case "setBubbleFont":
        prefs.font = value as BubbleFont;
        break;
      case "setTraceFrequency":
        prefs.frequency = value as TraceFrequency;
        break;
      case "setBubbleMode":
        prefs.mode = value as BubbleMode;
        bubble = null;
        request?.abort();
        break;
    }
    pet = getCharacter(prefs.character, custom);
    if (type.startsWith("set") || type === "move" || type === "resetPosition") {
      try {
        writeFileSync(settingsPath, JSON.stringify(prefs), { mode: 0o600 });
      } catch {
        console.error("Could not save Thought Pet preferences.");
      }
    }
    paint();
  }

  async function scan(text: string) {
    if (
      !prefs.curator ||
      (request && !request.signal.aborted) ||
      prefs.mode === "off" ||
      Date.now() < scanAfter ||
      text.trim().length < CURATOR_CADENCE[prefs.frequency].minEndChars
    )
      return;
    scanAfter = Date.now() + CURATOR_CADENCE[prefs.frequency].minIntervalMs;
    // Let a slow model finish instead of cancelling every request on a busy turn.
    const task = (request = new AbortController());
    try {
      const result = await curate(
        prefs.curator,
        text,
        pet,
        prefs.mode,
        prefs.frequency,
        AbortSignal.any([task.signal, AbortSignal.timeout(15000)]),
      );
      if (task.signal.aborted) return;
      offline = false;
      if (result.interesting) {
        state = reduceEmotionState(
          state,
          { type: "curator.highlight", ...result },
          pet.id,
          Date.now(),
          custom,
        );
        highlight(result.snippet, result.mood, result.roast);
      }
    } catch {
      if (!task.signal.aborted) {
        if (!offline) speak(null, "Model unavailable. Using phrase matching.", null, 4500);
        offline = true;
        scanAfter = Date.now() + 60000;
      }
    } finally {
      if (request === task) request = undefined;
    }
  }

  function update(event: Update) {
    const { signal } = event;
    if (signal.type === "execution.started" || run !== event.run) {
      state = createInitialEmotionState();
      run = event.run;
      provider = event.provider;
      request?.abort();
      bubble = null;
    }
    const old = state;
    state = reduceEmotionState(state, signal, pet.id, Date.now(), custom);

    if (signal.type === "reasoning.ended") {
      void scan(signal.text ?? "");
      state = { ...state, fullReasoningBuffer: "", recentTrace: "" };
    }
    if (signal.type === "execution.failed" || signal.type === "execution.interrupted") request?.abort();
    if (prefs.mode === "off") return;
    if (signal.type === "reasoning.delta" || signal.type === "reasoning.ended") {
      if (
        state.verbatimQuote &&
        state.verbatimQuote !== old.verbatimQuote &&
        interesting(state.mood, prefs.frequency)
      )
        highlight(state.verbatimQuote, state.mood);
    } else if (signal.type === "permission.asked") {
      request?.abort();
      speak(null, "T3 needs your input", provider, 12000);
    } else if (signal.type === "permission.replied") {
      bubble = null;
    } else if (
      prefs.mode === "roast" &&
      !bubble &&
      state.curatedQuip &&
      ["execution.succeeded", "tool.failed", "execution.failed"].includes(signal.type)
    ) {
      speak(null, state.curatedQuip, provider, 4500);
    }
  }

  function tick() {
    if (!paused && !options.demo && demo < 0 && Date.now() >= retryAt) {
      try {
        source ??= new T3Source(file, options.thread);
        const events = source.poll();
        if (waitingForDatabase) {
          waitingForDatabase = false;
          bubble = null;
        }
        for (const event of events) update(event);
      } catch {
        if (!waitingForDatabase) {
          reset();
          waitingForDatabase = true;
          speak(null, "Waiting for T3 Code", null, 4500);
          console.error("Waiting for the local T3 Code database. Use --check to diagnose access.");
        } else {
          source?.close();
          source = undefined;
        }
        retryAt = Date.now() + 5000;
      }
    }
    paint();
  }
  app.once("before-quit", () => {
    clearInterval(timer);
    reset();
    window.dispose();
  });
  const timer = setInterval(tick, 500);
  if (options.demo) play(0);
  else tick();
}
