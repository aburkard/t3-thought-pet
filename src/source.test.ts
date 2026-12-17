import { afterEach, beforeEach, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3Source } from "./source.js";

let root: string, file: string, db: DatabaseSync, source: T3Source;
const runs = "orchestration_v2_projection_runs";
const items = "orchestration_v2_projection_turn_items";
const start = (id = "a", status = "running") =>
  db.prepare(`INSERT INTO ${runs} VALUES (?,?,?,'test')`).run(id, id, status);
const item = (type: string, status: string, text = "", id = "a") =>
  db
    .prepare(`INSERT INTO ${items} VALUES (?,?,?,?,?)`)
    .run(id, id, type, status, JSON.stringify({ text })).lastInsertRowid;
const types = () => source.poll().map((event) => event.signal.type);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "t3-test-"));
  file = join(root, "statev2.sqlite");
  db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE ${runs} (run_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT, provider TEXT);
    CREATE TABLE ${items} (run_id TEXT, thread_id TEXT, type TEXT, status TEXT, payload_json TEXT);`);
  source = new T3Source(file);
});
afterEach(() => {
  source.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it("never creates a missing database or accepts an incompatible schema", () => {
  const missing = join(root, "missing");
  expect(() => new T3Source(missing)).toThrow();
  expect(existsSync(missing)).toBe(false);
  db.exec(`DROP TABLE ${items}`);
  expect(() => new T3Source(file)).toThrow();
});

it("skips old text on attach, including already streaming summaries", () => {
  start();
  item("reasoning", "completed", "Aha! Old summary.");
  const n = item("reasoning", "running", "Partial.");
  item("command_execution", "running");
  source.close();
  source = new T3Source(file);
  expect(types()).toEqual(["execution.started", "tool.called"]);
  db.prepare(`UPDATE ${items} SET status = 'completed' WHERE rowid=?`).run(n);
  expect(types()).toEqual([]);
});

it("buffers fragments and only emits each complete sentence once", () => {
  start();
  const n = item("reasoning", "running", "Wait a sec");
  expect(types()).toEqual(["execution.started", "reasoning.started"]);
  const set = (text: string, status = "running") =>
    db
      .prepare(`UPDATE ${items} SET payload_json=?,status=? WHERE rowid=?`)
      .run(JSON.stringify({ text }), status, n);
  set("Wait a second! This is");
  expect(source.poll()[0]?.signal).toEqual({ type: "reasoning.delta", delta: "Wait a second!" });
  set("Wait a second! This is new.");
  expect(source.poll()[0]?.signal).toEqual({ type: "reasoning.delta", delta: " This is new." });
  set("Wait a second! This is new.", "completed");
  expect(types()).toEqual(["reasoning.ended"]);
  expect(types()).toEqual([]);
});

it("handles a rewrite without joining it to the old text", () => {
  start();
  item("reasoning", "running", "First version.");
  source.poll();
  db.exec(`UPDATE ${items} SET payload_json='{"text":"Another sentence."}'`);
  expect(types()).toEqual(["reasoning.started", "reasoning.delta"]);
});

it("keeps prompts, answers and tool payloads out of the event stream", () => {
  start();
  for (const type of ["user_message", "assistant_message", "dynamic_tool"])
    item(type, "completed", "secret");
  const updates = source.poll();
  expect(updates.map((event) => event.signal.type)).toEqual([
    "execution.started",
    "tool.called",
    "tool.success",
  ]);
  expect(JSON.stringify(updates)).not.toContain("secret");
});

it("tracks approvals, tool errors and interruptions updated in place", () => {
  start();
  item("approval_request", "waiting");
  expect(types()).toEqual(["execution.started", "permission.asked"]);
  db.exec(`UPDATE ${items} SET status='completed'`);
  item("command_execution", "running");
  expect(types()).toEqual(["permission.replied", "tool.called"]);
  db.exec(`UPDATE ${items} SET status='failed'; UPDATE ${runs} SET status='interrupted'`);
  expect(types()).toEqual(["tool.failed", "execution.interrupted"]);
});

it("follows one thread even while another starts and finishes", () => {
  source.close();
  source = new T3Source(file, "a");
  start();
  start("b");
  item("reasoning", "completed", "Other thread.", "b");
  expect(types()).toEqual(["execution.started"]);
  db.exec(`UPDATE ${runs} SET status='completed' WHERE run_id='b'`);
  expect(types()).toEqual([]);
});

it("returns to the prior run after a short foreground turn without replay", () => {
  start();
  item("reasoning", "completed", "Earlier.");
  source.poll();
  start("b", "completed");
  item("reasoning", "completed", "Next.", "b");
  expect(types()).toEqual([
    "execution.started",
    "reasoning.started",
    "reasoning.delta",
    "reasoning.ended",
    "execution.succeeded",
  ]);
  expect(types()).toEqual(["execution.started"]);
  expect(types()).toEqual([]);
});

it("notices a queued run when it starts", () => {
  start();
  start("b", "queued");
  expect(source.poll()[0]?.run).toBe("a");
  db.exec(`UPDATE ${runs} SET status='running' WHERE run_id='b'`);
  expect(source.poll()[0]?.run).toBe("b");
});

it("ignores invalid JSON while continuing to process new activity", () => {
  start();
  item("reasoning", "completed", "example");
  db.exec(`UPDATE ${items} SET payload_json='invalid'`);
  item("dynamic_tool", "running");
  expect(types()).toEqual(["execution.started", "reasoning.started", "reasoning.ended", "tool.called"]);
});

it("does not read another thread's text when rows share a run id", () => {
  start();
  item("reasoning", "completed", "example");
  db.exec(`UPDATE ${items} SET thread_id='other'`);
  expect(types()).toEqual(["execution.started"]);
});
