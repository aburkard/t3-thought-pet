const { spawnSync } = require("node:child_process");
delete process.env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(
  require("electron"),
  [require.resolve("./smoke.cjs"), ...process.argv.slice(2)],
  {
    stdio: "inherit",
    timeout: 30000,
  },
);
process.exitCode = result.status ?? 1;
