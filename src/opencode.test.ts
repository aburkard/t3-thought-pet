import { afterEach, expect, it, vi } from "vitest";
import { connect, catalog, type Choice } from "./opencode.js";
import { verifyVerbatimSnippet } from "./core/curator.js";

const fixture = {
  pid: process.pid,
  version: "2.5.1",
  url: "http://127.0.0.1:11111",
  password: "fixture",
};
const provider = { id: "openai", integrationID: "openai" };
const model = {
  providerID: "openai",
  id: "gpt-6-luna",
  name: "Luna",
  enabled: true,
  variants: [{ id: "low" }],
};
const choice: Choice = { route: "ChatGPT login", spec: "openai/gpt-6-luna" };
const oauth = { type: "credential", method: "oauth" };
const key = { type: "credential", method: "key" };

afterEach(() => vi.unstubAllGlobals());
function server(connections = [oauth], ok = true) {
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    switch (url.pathname) {
      case "/api/info":
        return Response.json({ pid: fixture.pid, version: fixture.version });
      case "/api/provider":
        return Response.json({ data: [provider] });
      case "/api/integration":
        return Response.json({ data: [{ id: "openai", connections }] });
      case "/api/model":
        return Response.json({ data: [model] });
      case "/api/experimental/generate/text":
        return ok
          ? Response.json({ data: { text: "fixture result" } })
          : new Response(null, { status: 429 });
      default:
        throw Error("Unexpected endpoint");
    }
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const client = () => connect(new AbortController().signal, async () => fixture);
it("requires an unambiguous, healthy plan connection", () => {
  for (const connections of [
    [key],
    [key, oauth],
    [{ ...oauth, status: { status: "needs_auth" } }],
    [],
    [{ type: "env" }],
  ]) {
    expect(catalog([provider], [{ id: "openai", connections }], [model])[0].route).toBe(
      "Other billing",
    );
  }
  expect(
    catalog(
      [{ id: "claude-agent" }],
      [{ id: "claude-agent", connections: [{ type: "credential", method: "external" }] }],
      [{ ...model, providerID: "claude-agent", id: "haiku" }],
    )[0].route,
  ).toBe("Claude Agent login");
});
it("never sends an excerpt after switching an OAuth login to a key", async () => {
  const connections = [oauth];
  const fetch = server(connections);
  const api = await client();
  expect((await api.list())[0].route).toBe("ChatGPT login");
  connections[0] = key;
  await expect(api.generate(choice, "sensitive")).rejects.toThrow(/unavailable/);
  expect(fetch.mock.calls.some(([, init]) => init.body)).toBe(false);
});
it("sends only the selected model, fastest variant and prompt", async () => {
  const fetch = server();
  const api = await client();
  expect(await api.generate(choice, "sample")).toBe("fixture result");
  const posts = fetch.mock.calls.filter(([, init]) => init.body);
  expect(posts).toHaveLength(1);
  expect(JSON.parse(String(posts[0][1].body))).toEqual({
    prompt: "sample",
    model: { id: model.id, providerID: "openai", variant: "low" },
  });
});
it("does not retry a denied request on another billing route", async () => {
  const fetch = server([oauth], false);
  await expect((await client()).generate(choice, "sample")).rejects.toThrow(/failed/);
  expect(fetch.mock.calls.filter(([, init]) => init.body)).toHaveLength(1);
});
it("refuses remote or malformed service registrations before authenticating", async () => {
  const fetch = server();
  for (const url of [
    "http://example.org:1234",
    "http://127.0.0.1.example.org:1234",
    "http://x@127.0.0.1:1234",
  ]) {
    await expect(
      connect(new AbortController().signal, async () => ({ ...fixture, url })),
    ).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});
it("rejects altered quotes, even with nearly identical wording", () => {
  expect(
    verifyVerbatimSnippet(
      "The fix is now safe for every single user in production.",
      "The fix is not now safe for every single user in production.",
    ),
  ).toBeNull();
});
