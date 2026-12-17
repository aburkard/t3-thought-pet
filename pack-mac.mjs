import { packager } from "@electron/packager";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import pkg from "./package.json" with { type: "json" };

if (process.platform !== "darwin") throw Error("Run the Mac build on macOS");
const stage = mkdtempSync(join(tmpdir(), "thought-pet-mac-"));
const name = "T3 Thought Pet";
try {
  copyFileSync("dist/main.cjs", join(stage, "main.cjs"));
  copyFileSync("LICENSE", join(stage, "LICENSE"));
  writeFileSync(
    join(stage, "package.json"),
    JSON.stringify({
      name: pkg.name,
      version: pkg.version,
      productName: name,
      main: "main.cjs",
    }),
  );
  const [folder] = await packager({
    dir: stage,
    out: resolve("release"),
    name,
    platform: "darwin",
    arch: process.arch,
    icon: resolve("goldie.icns"),
    electronVersion: pkg.dependencies.electron,
    overwrite: true,
    asar: true,
    prune: false,
    appBundleId: "com.aburkard.t3-thought-pet",
    appCategoryType: "public.app-category.utilities",
    extendInfo: { LSUIElement: true },
    extraResource: ["THIRD_PARTY_NOTICES.txt", "LICENSE"].map((f) => resolve(f)),
  });
  const app = join(folder, name + ".app");
  for (const [input, output] of [
    ["LICENSE", "LICENSE.electron.txt"],
    ["LICENSES.chromium.html", "LICENSES.chromium.html"],
  ]) {
    copyFileSync(join(folder, input), join(app, "Contents", "Resources", output));
  }
  // Local development only. Never discover or use a personal signing identity.
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app]);
  execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
  const archive = resolve("release", pkg.name + "-" + pkg.version + "-macos-" + process.arch + ".zip");
  execFileSync("ditto", ["-c", "-k", "--norsrc", "--keepParent", app, archive]);
  console.log(archive);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
