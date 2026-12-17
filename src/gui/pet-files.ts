import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  MAX_CUSTOM_PETS,
  MAX_SVG_BYTES,
  isValidPetSlug,
  parsePetManifest,
  type CustomPetPack,
} from "../core/custom-pets.js";
import { MOOD_IDS, type MoodId } from "../core/types.js";
type CustomPetsState = { petsDir: string; pets: CustomPetPack[] };

export function resolvePetsDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg && xdg.length > 0 ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "opencode", "thought-pet", "pets");
}

export function readCustomPetsSync(petsDir: string): CustomPetsState {
  if (!fs.existsSync(petsDir)) {
    return { petsDir, pets: [] };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(petsDir, { withFileTypes: true });
  } catch {
    return { petsDir, pets: [] };
  }

  const packs: CustomPetPack[] = [];
  for (const entry of entries) {
    if (packs.length >= MAX_CUSTOM_PETS) break;
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    if (!isValidPetSlug(slug)) continue;

    const folder = path.join(petsDir, slug);
    const svgs: Partial<Record<MoodId, string>> = {};
    let latestMtime = 0;

    for (const mood of MOOD_IDS) {
      const svgPath = path.join(folder, `${mood}.svg`);
      try {
        const stat = fs.statSync(svgPath);
        if (!stat.isFile() || stat.size > MAX_SVG_BYTES) continue;
        svgs[mood] = fs.readFileSync(svgPath, "utf8");
        if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;
      } catch {
        // Mood SVG is optional (except idle.svg, checked by parsePetManifest).
      }
    }

    if (!svgs.idle) continue;

    let rawJson: string | null = null;
    const manifestPath = path.join(folder, "pet.json");
    try {
      const stat = fs.statSync(manifestPath);
      if (stat.isFile() && stat.size <= 64 * 1024) {
        rawJson = fs.readFileSync(manifestPath, "utf8");
        if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;
      }
    } catch {
      // Optional manifest.
    }

    const pack = parsePetManifest(slug, rawJson, svgs, latestMtime || Date.now());
    if (pack) packs.push(pack);
  }

  packs.sort((a, b) => a.name.localeCompare(b.name));

  return { petsDir, pets: packs };
}
