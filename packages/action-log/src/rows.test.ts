// The Effect port must write the same rows, in the same order, as the
// pre-port log did for the same calls. The expected rows below are the dump
// the pre-port module wrote for this call script.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActionLogInvalidLimit, ActionLogMissingField, defaultPath, identityFromEnv, openActionLog } from "./index";

const T = "2026-11-01T10:00:00.000Z";
let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a fixed call script writes the pre-port rows in the pre-port order, and refusals write nothing", () => {
  dir = mkdtempSync(join(tmpdir(), "action-log-rows-"));
  const path = join(dir, "log.sqlite");
  const log = openActionLog({ path });
  const refusals: string[] = [];
  const refused = (call: () => unknown) => {
    try { call(); } catch (error) { refusals.push(error instanceof Error ? `${(error as { _tag?: string })._tag}: ${error.message}` : String(error)); }
  };

  const ids = [
    log.record({ runId: "run-a", agent: "claude-code", tool: "docs_begin", target: "docs/x", result: "ok", at: T }),
    log.record({ runId: "run-a", threadId: null, agent: "claude-code", tool: "docs_write_text", target: "docs/x", result: "x".repeat(900), snapshotId: "snap", at: new Date(T) }),
    log.record({ runId: "run-b", threadId: "thread-9", agent: "codex", tool: "place_shape", target: "canvases/flow", result: "2 findings", at: "2026-11-01T09:00:00Z" }),
  ];
  expect([log.bindThread("run-a", "thread-1"), log.bindThread("run-a", "thread-2")]).toEqual(["thread-1", "thread-1"]);
  refused(() => log.record({ runId: "", agent: "a", tool: "t", target: "x", result: "ok", at: T }));
  refused(() => log.record({ runId: "run-c", agent: "a", tool: "t", target: "x", result: "ok", at: "soon" }));
  refused(() => log.bindThread("", "t"));
  refused(() => log.query({ limit: 0 }));
  expect(log.query({ threadId: "thread-1" }).map((r) => r.id)).toEqual([1, 2]);
  log.close();

  expect(ids).toEqual([1, 2, 3]);
  expect(refusals).toEqual([
    "ActionLogMissingField: action log record needs a runId",
    "ActionLogInvalidTime: not a time: soon",
    "ActionLogInvalidBinding: bindThread needs a run id and a thread id",
    "ActionLogInvalidLimit: limit must be a positive whole number, got 0",
  ]);
  const db = new Database(path, { readonly: true });
  const cut = `${"x".repeat(499)}…`;
  expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  expect(db.query("SELECT * FROM records ORDER BY id").all()).toEqual([
    { id: 1, run_id: "run-a", thread_id: null, agent: "claude-code", tool: "docs_begin", target: "docs/x", result: "ok", snapshot_id: null, at: T },
    { id: 2, run_id: "run-a", thread_id: null, agent: "claude-code", tool: "docs_write_text", target: "docs/x", result: cut, snapshot_id: "snap", at: T },
    { id: 3, run_id: "run-b", thread_id: "thread-9", agent: "codex", tool: "place_shape", target: "canvases/flow", result: "2 findings", snapshot_id: null, at: "2026-11-01T09:00:00.000Z" },
  ]);
  expect(db.query("SELECT run_id, thread_id FROM run_threads").all()).toEqual([{ run_id: "run-a", thread_id: "thread-1" }]);
  expect(db.query("SELECT id, thread_id FROM actions ORDER BY at, id").all()).toEqual([
    { id: 3, thread_id: "thread-9" },
    { id: 1, thread_id: "thread-1" },
    { id: 2, thread_id: "thread-1" },
  ]);
  db.close();
});

test("refusals are tagged errors a caller can match by class", () => {
  dir = mkdtempSync(join(tmpdir(), "action-log-rows-"));
  const log = openActionLog({ path: join(dir, "log.sqlite") });
  expect(() => log.record({ runId: "run", agent: "", tool: "t", target: "x", result: "ok", at: T })).toThrow(ActionLogMissingField);
  expect(() => log.query({ limit: 1.5 })).toThrow(ActionLogInvalidLimit);
  log.close();
});

test("the path and identity read the env they are given on every call, with empty values unset", () => {
  dir = mkdtempSync(join(tmpdir(), "action-log-rows-"));
  expect(defaultPath({ CODECAINE_ACTION_LOG: "/logs/a.sqlite" })).toBe("/logs/a.sqlite");
  expect(defaultPath({ CODECAINE_ACTION_LOG: "/logs/b.sqlite" })).toBe("/logs/b.sqlite");
  expect(defaultPath({ CODECAINE_ACTION_LOG: "" })).toMatch(/\/\.codecaine\/action-log\.sqlite$/);
  expect(identityFromEnv({ T3CODE_THREAD_ID: "t-1", AI_AGENT: "claude-code" })).toEqual({ threadId: "t-1", agent: "claude-code" });
  expect(identityFromEnv({ T3CODE_THREAD_ID: "", AI_AGENT: "" })).toEqual({ threadId: null, agent: null });
});
