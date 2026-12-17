#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { parseArgs } = require("node:util");

const { values } = parseArgs({
  options: {
    demo: { type: "boolean" },
    check: { type: "boolean" },
    thread: { type: "string" },
    db: { type: "string" },
    models: { type: "boolean" },
    help: { short: "h", type: "boolean" },
  },
});
if (values.help) {
  console.log(`t3-thought-pet [--thread ID] [--db FILE] [--models]
  --demo          Play the cast demo without opening T3 data
  --check         Check read-only access and exit without showing a window
  --thread ID     Follow only this local T3 thread
  --db FILE       Override $T3CODE_HOME/userdata/statev2.sqlite
  --models        List OpenCode models and connection types without generating text`);
  process.exit(0);
}
if (values.demo && values.check) throw Error("Choose --demo or --check");
if (values.thread === "" || values.db === "") throw Error("Expected a non-empty option");
const entry = join(__dirname, "dist/main.cjs");
const env = { ...process.env, THOUGHT_PET_OPTIONS: JSON.stringify(values) };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(values.check || values.models ? process.execPath : require("electron"), [entry], {
  stdio: "inherit",
  env,
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === "SIGINT" ? 0 : 1);
});
