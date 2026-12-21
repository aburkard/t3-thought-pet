import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { classifyCatalogModel, type CatalogModelLike, type RankedCuratorModel } from "./core/models.js";

type Integration = { id: string; connections: { type: string; method?: string; status?: unknown }[] };
type Provider = { id: string; integrationID?: string; experimental?: { identity?: string } };
export type Route = "ChatGPT login" | "Claude Agent login" | "Other billing";
export type Choice = { spec: string; route: Route };
export type Candidate = RankedCuratorModel & { route: Route };

export function catalog(
  providers: Provider[],
  integrations: Integration[],
  models: CatalogModelLike[],
) {
  const result: Candidate[] = [];
  for (const model of models) {
    const provider = providers.find((p) => p.id === model.providerID);
    if (!provider || !model.enabled || provider.id === "ollama") continue;
    const item = classifyCatalogModel(model);
    if (!item) continue;
    const integration = provider.integrationID ?? provider.id;
    const connections = integrations.find((i) => i.id === integration)?.connections ?? [];
    let route: Route = "Other billing";
    // A mixed OAuth/key configuration is ambiguous. Never promote it to a plan route.
    const only = (method: string) =>
      !provider.experimental?.identity &&
      integration === provider.id &&
      connections.length > 0 &&
      connections.every((c) => c.type === "credential" && !c.status && c.method === method);
    if (provider.id === "openai" && only("oauth")) route = "ChatGPT login";
    if (provider.id === "claude-agent" && only("external")) route = "Claude Agent login";
    result.push({ ...item, route });
  }
  return result.sort(
    (a, b) => a.route.localeCompare(b.route) || a.rank - b.rank || a.spec.localeCompare(b.spec),
  );
}

export interface Registration {
  url: string;
  password?: string;
  pid: number;
  version: string;
}
async function registration(): Promise<Registration> {
  const dir = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return JSON.parse(await readFile(join(dir, "opencode", "service.json"), "utf8"));
}

// Use OpenCode 2's local service registration. Never read provider tokens,
// put prompts in process arguments, follow redirects, or start an agent session.
export async function startLocalService(signal: AbortSignal) {
  // Finder doesn't inherit shell PATH. Never resolve binaries relative to a project.
  const home = homedir();
  for (const binary of [
    join(home, ".opencode/bin/opencode"),
    join(home, ".local/bin/opencode"),
    "/opt/homebrew/bin/opencode",
    "/usr/local/bin/opencode",
    "/usr/bin/opencode",
  ]) {
    try {
      await promisify(execFile)(binary, ["service", "start"], { cwd: home, signal });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw Error("OpenCode CLI not found");
}

let starting: Promise<void> | undefined;
export async function connect(
  signal: AbortSignal,
  service = registration,
  start?: (signal: AbortSignal) => Promise<void>,
) {
  // Only the picker can start OpenCode. An incoming summary can join that startup,
  // but must never restart a service the user stopped while the pet was running.
  if (starting) await starting;
  signal.throwIfAborted();
  try {
    return await openService(signal, service);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    const code = failure.code ?? (failure.cause as NodeJS.ErrnoException | undefined)?.code;
    if (!start || !["ENOENT", "ESRCH", "ECONNREFUSED"].includes(code ?? "")) throw error;
    starting ??= start(signal).finally(() => {
      starting = undefined;
    });
    await starting;
    return openService(signal, service);
  }
}

class OpenCodeError extends Error {
  constructor(readonly status: number) {
    super("OpenCode request failed");
  }
}

async function openService(signal: AbortSignal, service: typeof registration) {
  const info = await service();
  const url = new URL(info.url);
  if (
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    !url.port ||
    !Number.isSafeInteger(info.pid) ||
    info.pid <= 0 ||
    !info.version.startsWith("2.") ||
    !info.password
  )
    throw Error("Expected a local OpenCode 2 service");
  process.kill(info.pid, 0);
  const headers = {
    authorization: "Basic " + Buffer.from("opencode:" + info.password).toString("base64"),
    "content-type": "application/json",
  };
  async function request<T>(path: string, body?: object): Promise<T> {
    const response = await fetch(new URL("/api/" + path, url), {
      headers,
      signal,
      redirect: "error",
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new OpenCodeError(response.status);
    return (await response.json()) as T;
  }
  const status = await request<{ pid: number; version: string }>("info");
  if (status.pid !== info.pid || status.version !== info.version)
    throw Error("OpenCode service changed");
  async function readCatalog() {
    const [providers, integrations, models] = await Promise.all([
      request<{ data: Provider[] }>("provider"),
      request<{ data: Integration[] }>("integration"),
      request<{ data: CatalogModelLike[] }>("model"),
    ]);
    return catalog(providers.data, integrations.data, models.data);
  }
  async function list(selected?: Choice) {
    const models = await readCatalog();
    // On startup the catalog itself can briefly be incomplete. Never treat a
    // different billing route for the same model as a missing catalog entry.
    if (selected && !models.some((m) => m.spec === selected.spec)) {
      await delay(750, undefined, { signal });
      return readCatalog();
    }
    return models;
  }
  return {
    list,
    async generate(choice: Choice, prompt: string) {
      // Re-check each time. A sign-out, API key swap or disabled model must
      // fail closed instead of charging a different provider or the default.
      for (let attempt = 0; ; attempt++) {
        const models = attempt === 0 ? await list(choice) : await readCatalog();
        const model = models.find((m) => m.spec === choice.spec && m.route === choice.route);
        if (!model) throw Error("Selected OpenCode route unavailable");
        signal.throwIfAborted();
        try {
          const response = await request<{ data: { text: string } }>("experimental/generate/text", {
            model: { providerID: model.providerID, id: model.id, variant: model.fastVariant },
            prompt,
          });
          return response.data.text;
        } catch (error) {
          // On cold start, OpenCode may list a model before generation can resolve it.
          // Retry once, checking the exact route again. Never retry ambiguous failures.
          if (attempt || !(error instanceof OpenCodeError) || error.status !== 404) throw error;
          await delay(750, undefined, { signal });
        }
      }
    },
  };
}
