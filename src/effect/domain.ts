/**
 * The data the annotation UI shows, as Schemas, and the host's side: the
 * `AnnotationHost` service that does the writes the panel and the composer
 * ask for. The UI is target-agnostic: the host resolves each target to its
 * grouping key and label before it hands the annotations over, and keeps the
 * targets on its side.
 */
import { Context, Data, type Effect, Schema } from "effect";

export const AnnotationRow = Schema.Struct({
  id: Schema.String,
  /** The target's grouping key: also the `data-plannotator-target` attribute value. */
  targetKey: Schema.String,
  /** The target's human label. */
  targetLabel: Schema.String,
  body: Schema.String,
  intent: Schema.String,
  author: Schema.String,
  status: Schema.String,
  createdAt: Schema.String,
  agentRun: Schema.optionalKey(
    Schema.Struct({
      sessionId: Schema.String,
      patchId: Schema.String,
      summary: Schema.String,
      changedIds: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  replies: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        author: Schema.String,
        body: Schema.String,
        createdAt: Schema.String,
      }),
    ),
  ),
  /** Why the target no longer resolves, computed by the host. Absent while it resolves. */
  danglingReason: Schema.optionalKey(Schema.String),
});
export type AnnotationRow = typeof AnnotationRow.Type;

/** One composer intent choice. The sparkles icon draws for the "agent-request" value. */
export const IntentOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  hint: Schema.String,
});
export type IntentOption = typeof IntentOption.Type;

/** Result of a host agent run. */
export type RunAgentResult =
  | { ok: true; summary: string; patchId: string; changedIds: string[] }
  | { ok: false; detail: string };

/** Result of a host patch undo. */
export type UndoPatchResult = { ok: true } | { ok: false; detail: string };

/** A host write that threw or rejected. Its message is what the UI shows. */
export class AnnotationHostError extends Data.TaggedError("AnnotationHostError")<{ readonly cause: unknown }> {
  /** The thrown error's message, or `fallback` for anything else. */
  text(fallback: string): string {
    return this.cause instanceof Error ? this.cause.message : fallback;
  }
}

/**
 * The host's writes. `addAnnotation` files a new annotation against the
 * host's pending selection. A host with no agent runner, no undo or no
 * replies says so in the panel's props, and the panel never calls those.
 */
export class AnnotationHost extends Context.Service<
  AnnotationHost,
  {
    readonly addAnnotation: (input: { readonly body: string; readonly intent: string }) => Effect.Effect<void, AnnotationHostError>;
    readonly resolveAnnotation: (annotationId: string) => Effect.Effect<void, AnnotationHostError>;
    readonly runAgent: (annotationId: string) => Effect.Effect<RunAgentResult, AnnotationHostError>;
    readonly undoPatch: (
      patchId: string,
      changedIds: ReadonlyArray<string> | undefined,
    ) => Effect.Effect<UndoPatchResult, AnnotationHostError>;
    readonly addReply: (annotationId: string, body: string) => Effect.Effect<void, AnnotationHostError>;
  }
>()("annotations/AnnotationHost") {}

/** The composer popover's write: the host files the note against its pinned target. */
export class ComposerHost extends Context.Service<
  ComposerHost,
  {
    readonly submit: (input: { readonly body: string; readonly intent: string }) => Effect.Effect<void, AnnotationHostError>;
    /** The pinned target's elements, which the popover sits next to. */
    readonly anchors: () => ReadonlyArray<HTMLElement> | null;
  }
>()("annotations/ComposerHost") {}
