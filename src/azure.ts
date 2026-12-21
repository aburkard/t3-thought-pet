import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parse } from "smol-toml";

export const modelId = /^[a-zA-Z0-9][\w.-]{0,127}$/;

export function azureOrigin(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    !/^[a-z0-9-]+\.(openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/.test(
      url.hostname,
    ) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    !/^\/(openai\/v1\/?)?$/.test(url.pathname)
  )
    throw Error("Expected an Azure OpenAI v1 endpoint");
  return url.origin;
}

// Read only provider metadata. T3's secret store is not an interface for other apps.
export async function azureConfig(home = homedir(), env = process.env) {
  const explicit = env.AZURE_OPENAI_ENDPOINT;
  const deployments = env.AZURE_OPENAI_DEPLOYMENT?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (explicit)
    return { origin: azureOrigin(explicit), ids: deployments?.filter((id) => modelId.test(id)) ?? [] };
  const file = join(env.T3CODE_HOME || join(home, ".t3"), "userdata", "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8"));
  const provider = settings.providerInstances?.["codex-azure"];
  if (provider?.driver !== "codex" || provider.enabled === false)
    throw Error("No enabled Azure profile");
  const dir = provider.config?.homePath?.replace(/^~\//, home + "/") || join(home, ".codex-azure");
  const config = parse(await readFile(join(dir, "config.toml"), "utf8"));
  const azure = (config.model_providers as Record<string, Record<string, unknown>>)?.azure;
  if (
    config.model_provider !== "azure" ||
    azure?.env_key !== "AZURE_OPENAI_API_KEY" ||
    azure.wire_api !== "responses" ||
    typeof azure.base_url !== "string"
  )
    throw Error("Unsupported Azure profile");
  const prefs = settings.providerModelPreferences?.["codex-azure"];
  const models = deployments?.length
    ? deployments
    : [...(prefs?.modelOrder ?? []), ...(provider.config?.customModels ?? []), config.model];
  const ids = [
    ...new Set<string>(
      models.filter(
        (id: unknown): id is string =>
          typeof id === "string" && modelId.test(id) && !prefs?.hiddenModels?.includes(id),
      ),
    ),
  ];
  return { origin: azureOrigin(azure.base_url), ids };
}

export async function keychain(origin: string, reveal: boolean, signal: AbortSignal) {
  if (process.platform !== "darwin") throw Error("Azure key unavailable");
  const { stdout } = await promisify(execFile)(
    "/usr/bin/security",
    [
      "find-generic-password",
      "-s",
      "com.aburkard.t3-thought-pet.azure",
      "-a",
      new URL(origin).hostname,
      ...(reveal ? ["-w"] : []),
      join(homedir(), "Library/Keychains/login.keychain-db"),
    ],
    { signal, timeout: 5000 },
  );
  return reveal ? stdout.trim() : "";
}

export async function azureGenerate(origin: string, id: string, prompt: string, signal: AbortSignal) {
  const url = azureOrigin(origin) + "/openai/v1/responses";
  const key = process.env.AZURE_OPENAI_API_KEY || (await keychain(origin, true, signal));
  if (!key) throw Error("Azure key unavailable");
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal,
    headers: { "api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      model: id,
      input: prompt,
      store: false,
      max_output_tokens: 512,
      ...(id === "gpt-6-luna" ? { reasoning: { effort: "none" } } : {}),
    }),
  });
  if (!response.ok) throw Error("Azure generation failed (" + response.status + ")");
  const body = (await response.json()) as {
    status?: string;
    output?: { type: string; content?: { type: string; text?: string }[] }[];
  };
  const text = body.output
    ?.find((o) => o.type === "message")
    ?.content?.find((c) => c.type === "output_text")?.text;
  if (!text || (body.status && body.status !== "completed")) throw Error("No completed Azure response");
  return text;
}
