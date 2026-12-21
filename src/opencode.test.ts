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
function server(connections = [oauth], statuses: number[] = []) {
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
        return statuses.length
          ? new Response(null, { status: statuses.shift() })
          : Response.json({ data: { text: "fixture result" } });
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
  const fetch = server([oauth], [429]);
  await expect((await client()).generate(choice, "sample")).rejects.toThrow(/failed/);
  expect(fetch.mock.calls.filter(([, init]) => init.body)).toHaveLength(1);
});
it.each(["ENOENT", "ESRCH", "ECONNREFUSED"])(
  "recovers a stopped service (%s) only when requested",
  async (code) => {
    const fetch = server();
    const signal = AbortSignal.timeout(5000);
    const offline = Object.assign(Error("stopped"), { code });
    const registration = vi
      .fn()
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(offline)
      .mockResolvedValue(fixture);
    const start = vi.fn(async () => {});
    await expect(connect(signal, registration)).rejects.toThrow("stopped");
    const api = await connect(signal, registration, start);
    expect((await api.list())[0].spec).toEqual(choice.spec);
    await connect(signal, registration, start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.some(([, init]) => init.body)).toBe(false);
  },
);
it("rechecks the same provider on a cold 404 and limits retries to one", async () => {
  const fetch = server([oauth], [404]);
  const api = await client();
  expect(await api.generate(choice, "sample")).toBe("fixture result");
  const posts = fetch.mock.calls.filter(([, init]) => init.body);
  expect(posts).toHaveLength(2);
  expect(posts[0][1].body).toBe(posts[1][1].body);
  const denied = server([oauth], [404, 404]);
  await expect(api.generate(choice, "sample")).rejects.toThrow(/failed/);
  expect(denied.mock.calls.filter(([, init]) => init.body)).toHaveLength(2);
});
it("waits for an initially empty catalog before sending the first excerpt", async () => {
  const fetch = server();
  const original = fetch.getMockImplementation()!;
  let reads = 0;
  fetch.mockImplementation(async (url, init) => {
    if (url.pathname === "/api/model" && reads++ === 0) return Response.json({ data: [] });
    return original(url, init);
  });
  expect(await (await client()).generate(choice, "sample")).toBe("fixture result");
  expect(reads).toBe(2);
  expect(fetch.mock.calls.filter(([, init]) => init.body)).toHaveLength(1);
});
it("does not follow a connection change during cold startup", async () => {
  const connections = [oauth];
  const fetch = server(connections, [404]);
  const api = await client();
  const original = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => {
    const result = await original(url, init);
    if (result.status === 404) connections[0] = key;
    return result;
  });
  await expect(api.generate(choice, "sample")).rejects.toThrow(/unavailable/);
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
