import { openActionLog } from "../../packages/action-log/src/log.ts";

const log = openActionLog();
try {
  log.record({ runId: "late", threadId: "direct", agent: "fixture", tool: "edit",
    target: "page", result: "ok", at: "2026-01-02" });
  log.record({ runId: "early", agent: "fixture", tool: "read", target: "board",
    result: "two\nlines", snapshotId: "snap", at: "2026-01-01" });
  log.bindThread("early", "bound");
} finally {
  log.close();
}
