import { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";
import type { SessionSignal } from "./core/emotion-engine.js";
import { findLastCompleteSentenceEnd } from "./core/curator.js";

const runs = "orchestration_v2_projection_runs";
const items = "orchestration_v2_projection_turn_items";
const active = "status IN ('queued','preparing','starting','running','waiting')";
const pending = "status IN ('pending','running','waiting')";
const observed =
  "type IN ('reasoning','command_execution','dynamic_tool','web_search','file_search','file_change','subagent','approval_request','user_input_request')";
type Run = { run_id: string; thread_id: string; status: string; provider: string; n: number };
type Item = { n: number; type: string; status: string; text: string | null };
export type Update = { run: string; provider: string; signal: SessionSignal };

// T3 updates streaming items in place. Track only unfinished rows and the
// insertion frontier, never scan old conversations, even on a long-running turn.
export class T3Source {
  private db: DatabaseSync;
  private inode: number;
  private version = -1;
  private revisit = false;
  private lastRun = 0;
  private lastItem = 0;
  private current?: Run;
  private open = new Map<number, Item>();

  constructor(
    private file: string,
    private thread?: string,
  ) {
    this.inode = statSync(file).ino;
    const db = (this.db = new DatabaseSync(file, { readOnly: true }));
    try {
      db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 75; BEGIN");
      this.lastRun = this.max(runs);
      this.lastItem = this.max(items);
      db.prepare(`SELECT run_id,thread_id,status,provider FROM ${runs} LIMIT 0`).all();
      db.prepare(`SELECT run_id,type,status,payload_json FROM ${items} LIMIT 0`).all();
      db.exec("COMMIT");
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private max(table: string) {
    return Number(this.db.prepare(`SELECT coalesce(max(rowid),0) n FROM ${table}`).get()!.n);
  }

  close() {
    this.db.close();
  }

  poll(): Update[] {
    if (statSync(this.file).ino !== this.inode) throw Error("T3 database replaced");
    const version = Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
    if (version === this.version && !this.revisit) return [];
    this.db.exec("BEGIN");
    try {
      const updates = this.read();
      this.db.exec("COMMIT");
      this.version = version;
      return updates;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private read(): Update[] {
    const db = this.db;
    const runMax = this.max(runs);
    const itemMax = this.max(items);
    if (runMax < this.lastRun || itemMax < this.lastItem) {
      // A rewind/deletion can reuse rowids. Rebaseline without replaying history.
      this.open.clear();
      this.lastRun = runMax;
      this.lastItem = itemMax;
    }
    const fields = "rowid n, run_id, thread_id, status, provider";
    const select = (where: string, ...params: (string | number)[]) =>
      db
        .prepare(
          `SELECT ${fields} FROM ${runs} WHERE ${where}
        AND (? IS NULL OR thread_id = ?) ORDER BY rowid DESC LIMIT 1`,
        )
        .get(...params, this.thread ?? null, this.thread ?? null) as Run | undefined;
    // Follow the newest turn, then return to any still-running older one.
    // Include fast turns that both started and finished between polls.
    const newest = select("rowid > ? AND status NOT IN ('queued','rolled_back')", this.lastRun);
    const running = select(active + " AND status <> 'queued'");
    const prior = this.current && select("run_id = ?", this.current.run_id);
    const run = newest ?? (running && running.n > (prior?.n ?? 0) ? running : (prior ?? running));
    this.revisit = !!running && running.run_id !== run?.run_id;
    const updates: Update[] = [];
    if (!run && this.current) {
      updates.push({
        run: this.current.run_id,
        provider: this.current.provider,
        signal: { type: "execution.interrupted" },
      });
      this.current = undefined;
      this.open.clear();
    }
    if (run) {
      const emit = (signal: SessionSignal) =>
        updates.push({ run: run.run_id, provider: run.provider, signal });
      const fresh = run.run_id !== this.current?.run_id;
      if (fresh) {
        this.open.clear();
        emit({ type: "execution.started" });
      }
      const columns = `rowid n, type, status, CASE WHEN type = 'reasoning'
        AND json_valid(payload_json) THEN CASE WHEN json_type(payload_json,'$.text') = 'text'
        THEN json_extract(payload_json,'$.text') END END text`;
      const frontier = this.lastItem;
      const rows = db
        .prepare(
          `SELECT ${columns} FROM ${items} NOT INDEXED
        WHERE rowid > ? AND run_id = ? AND thread_id = ? AND ${observed} ORDER BY rowid`,
        )
        .all(frontier, run.run_id, run.thread_id) as Item[];
      if (fresh) {
        // Never resurface summaries already in progress when attaching.
        rows.unshift(
          ...(db
            .prepare(
              `SELECT rowid n, type, status, NULL text FROM ${items}
          WHERE thread_id = ? AND run_id = ? AND rowid <= ? AND ${pending}
          AND ${observed} AND type <> 'reasoning'`,
            )
            .all(run.thread_id, run.run_id, frontier) as Item[]),
        );
      } else if (this.open.size) {
        const lookup = db.prepare(
          `SELECT ${columns} FROM ${items} WHERE rowid = ? AND run_id = ? AND thread_id = ? AND ${observed}`,
        );
        for (const id of [...this.open.keys()].reverse()) {
          const row = lookup.get(id, run.run_id, run.thread_id) as Item | undefined;
          if (row) rows.unshift(row);
          else this.open.delete(id);
        }
      }

      for (const row of rows) {
        const prev = this.open.get(row.n);
        const done = !["running", "pending", "waiting"].includes(row.status);
        if (done) this.open.delete(row.n);
        else this.open.set(row.n, row);
        if (row.type === "reasoning") {
          const complete = (value: string) => value.slice(0, findLastCompleteSentenceEnd(value));
          const before = complete(prev?.text ?? "");
          const text = typeof row.text === "string" ? row.text : "";
          const after = done ? text : complete(text);
          if (!prev || !after.startsWith(before)) emit({ type: "reasoning.started" });
          const delta = after.startsWith(before) ? after.slice(before.length) : after;
          if (delta) emit({ type: "reasoning.delta", delta });
          if (done) emit({ type: "reasoning.ended", text });
        } else if (row.type === "approval_request" || row.type === "user_input_request") {
          if (!prev && !done) emit({ type: "permission.asked" });
          if (prev && done) emit({ type: "permission.replied" });
        } else {
          if (!prev) emit({ type: "tool.called" });
          if (done) emit({ type: row.status === "failed" ? "tool.failed" : "tool.success" });
        }
      }
      this.current = run;
      if (["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(run.status)) {
        emit({
          type:
            run.status === "completed"
              ? "execution.succeeded"
              : run.status === "failed"
                ? "execution.failed"
                : "execution.interrupted",
        });
        this.current = undefined;
        this.open.clear();
      }
    }
    this.lastRun = runMax;
    this.lastItem = itemMax;
    return updates;
  }
}
