/**
 * The action log's expected failures. Each keeps the message text the log
 * threw before the Effect port, so the MCP servers that print it print the same line.
 */
import { Data } from "effect";

/** A record is missing one of the fields every row needs. */
export class ActionLogMissingField extends Data.TaggedError("ActionLogMissingField")<{ readonly field: string }> {
  override get message(): string {
    return `action log record needs a ${this.field}`;
  }
}

/** A time that does not parse as a date. */
export class ActionLogInvalidTime extends Data.TaggedError("ActionLogInvalidTime")<{ readonly value: unknown }> {
  override get message(): string {
    return `not a time: ${String(this.value)}`;
  }
}

/** A query limit that is not a positive whole number. */
export class ActionLogInvalidLimit extends Data.TaggedError("ActionLogInvalidLimit")<{ readonly limit: unknown }> {
  override get message(): string {
    return `limit must be a positive whole number, got ${String(this.limit)}`;
  }
}

/** bindThread was called without a run id or a thread id. */
export class ActionLogInvalidBinding extends Data.TaggedError("ActionLogInvalidBinding")<{ readonly runId: string; readonly threadId: string }> {
  override get message(): string {
    return "bindThread needs a run id and a thread id";
  }
}

/** The file could not switch to WAL. The message is SQLite's own. */
export class ActionLogOpenFailed extends Data.TaggedError("ActionLogOpenFailed")<{ readonly path: string; readonly cause: unknown }> {
  override get message(): string {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

/** A CLI argument the query command does not accept. */
export class ActionLogUsageError extends Data.TaggedError("ActionLogUsageError")<{ readonly detail: string }> {
  override get message(): string {
    return this.detail;
  }
}
