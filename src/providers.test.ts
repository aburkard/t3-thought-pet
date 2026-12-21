import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { azureConfig, azureOrigin } from "./azure.js";
import { checkLogin, cliArgs, cliEnv, generate, sameModel, type Choice } from "./providers.js";
import { verifyVerbatimSnippet } from "./core/curator.js";

const origin = "https://fixture.openai.azure.com";
const choice: Choice = { route: "Azure API", spec: "azure/gpt-6-luna", origin };
const signal = new AbortController().signal;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function direct(status = 200) {
  vi.stubEnv("AZURE_OPENAI_ENDPOINT", origin);
  vi.stubEnv("AZURE_OPENAI_API_KEY", "fixture-key");
  vi.stubEnv("AZURE_OPENAI_DEPLOYMENT", "gpt-6-luna");
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(
      {
        status: "completed",
        output: [
          { type: "reasoning" },
          { type: "message", content: [{ type: "output_text", text: "fixture result" }] },
        ],
      },
      { status },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
it("sends one stateless request directly to the selected Azure resource", async () => {
  const fetch = direct();
  expect(await generate(choice, "sample", signal)).toBe("fixture result");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe(origin + "/openai/v1/responses");
  expect(init.redirect).toBe("error");
  expect(init.headers).toMatchObject({ "api-key": "fixture-key" });
  expect(JSON.parse(String(init.body))).toMatchObject({
    store: false,
    model: "gpt-6-luna",
    input: "sample",
  });
  expect(init.body).not.toContain("fixture-key");
});
it.each([401, 404, 429, 502])("does not retry Azure %i on a different provider", async (status) => {
  const fetch = direct(status);
  await expect(generate(choice, "test", signal)).rejects.toThrow(String(status));
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("rejects an endpoint, deployment or account change before sending an excerpt", async () => {
  const fetch = direct();
  for (const changed of [
    { origin: "https://other.openai.azure.com" },
    { origin: undefined },
    { spec: "azure/another" },
  ]) {
    await expect(generate({ ...choice, ...changed }, "private", signal)).rejects.toThrow();
  }
  expect(sameModel(choice, { ...choice, route: "ChatGPT login" })).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
it("honors cancellation before generation", async () => {
  const fetch = direct();
  await expect(generate(choice, "test", AbortSignal.abort())).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
it.each([
  "http://fixture.openai.azure.com",
  origin + ".example.org",
  origin + ":1234",
  "https://user@fixture.openai.azure.com",
  origin + "/path",
  origin + "?x=1",
  "http://localhost",
])("rejects unsupported Azure endpoint %s", (url) => {
  expect(() => azureOrigin(url)).toThrow();
});
it("uses T3's enabled Azure profile and skips hidden, invalid and duplicate model names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pet-azure-"));
  try {
    mkdirSync(join(dir, "userdata"));
    const settings = join(dir, "userdata", "settings.json");
    const provider = {
      driver: "codex",
      enabled: true,
      config: { homePath: dir, customModels: ["extra", "hide", "bad/model"] },
    };
    const save = () =>
      writeFileSync(
        settings,
        JSON.stringify({
          providerInstances: { "codex-azure": provider },
          providerModelPreferences: {
            "codex-azure": { modelOrder: ["gpt-6-luna"], hiddenModels: ["hide"] },
          },
        }),
      );
    save();
    writeFileSync(
      join(dir, "config.toml"),
      'model_provider = "azure"\nmodel="extra"\n[model_providers.azure]\nwire_api="responses"\nenv_key="AZURE_OPENAI_API_KEY"\nbase_url="' +
        origin +
        '/openai/v1/"',
    );
    expect(await azureConfig(dir, { T3CODE_HOME: dir })).toEqual({
      origin,
      ids: ["gpt-6-luna", "extra"],
    });
    provider.enabled = false;
    save();
    await expect(azureConfig(dir, { T3CODE_HOME: dir })).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("only accepts subscription logins, never API key fallback", async () => {
  await checkLogin("ChatGPT login", "codex", signal, async () => "Logged in using ChatGPT");
  await checkLogin("Claude Agent login", "claude", signal, async () =>
    JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }),
  );
  await expect(
    checkLogin("ChatGPT login", "codex", signal, async () => "Logged in using an API key"),
  ).rejects.toThrow();
  await expect(
    checkLogin("Claude Agent login", "claude", signal, async () =>
      JSON.stringify({ loggedIn: true, authMethod: "apiKey", apiProvider: "firstParty" }),
    ),
  ).rejects.toThrow();
});
it("isolates subscription processes from ambient credentials and project tools", () => {
  for (const key of [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "ANTHROPIC_BASE_URL",
    "OPENAI_BASE_URL",
  ]) {
    vi.stubEnv(key, "fixture");
    expect(cliEnv()[key]).toBeUndefined();
  }
  expect(cliArgs("ChatGPT login", "test")).toEqual(
    expect.arrayContaining([
      "--ignore-user-config",
      "--ephemeral",
      "read-only",
      "shell_tool",
      'forced_login_method="chatgpt"',
    ]),
  );
  expect(cliArgs("Claude Agent login", "test")).toEqual(
    expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence", "--tools", ""]),
  );
});
it("rejects altered quotes, even with nearly identical wording", () => {
  expect(
    verifyVerbatimSnippet(
      "The fix is now safe for every single user in production.",
      "The fix is not now safe for every single user in production.",
    ),
  ).toBeNull();
});
