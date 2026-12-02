"use client";

/**
 * The React `AnnotationPanel`, as hosts imported it before the flip: the same
 * props, over the Effect UI panel (src/effect/AnnotationPanel.ts) through the
 * one mount entry.
 *
 * - Data props cross Schema-encoded. Each annotation crosses with its
 *   target's key and label, which the host's `targetKey`/`targetLabel`
 *   functions give here, and with its dangling reason. The targets stay here.
 * - The Promise callbacks (`onAddAnnotation`, `onResolveAnnotation`,
 *   `onRunAgent`, `onUndoPatch`, `onAddReply`) are the `AnnotationHost`
 *   service. The Layer is built once per mount and reads the latest props.
 * - `onClearSelection` and `onFocusTarget` are the view's events.
 * - A boolean prop says which optional callback exists, so a control shows
 *   only when React had its callback.
 * - An `emptyState` node that is not text goes through the "emptyState" host slot.
 *
 * Wave 5 deletes this file when the last React host flips.
 */

import { Effect, Layer } from "effect";
import { useMemo, useRef, type ReactNode } from "react";
import type { Annotation } from "../core/index";
import {
  AnnotationPanel as AnnotationPanelView,
  AnnotationPanelProps as AnnotationPanelViewProps,
  type AnnotationPanelEvents,
} from "../effect/AnnotationPanel";
import { AnnotationHost, AnnotationHostError, type AnnotationRow } from "../effect/domain";
import { AnnotationsMount } from "./AnnotationsMount";
import type { AddAnnotationInput, RunAgentResult, UndoPatchResult } from "./useAnnotations";

export type AnnotationPanelIntentOption = {
  value: string;
  label: string;
  hint: string;
};

const EMPTY_DANGLING: ReadonlyMap<string, string> = new Map();

export interface AnnotationPanelProps<TTarget> {
  /** All annotations for the current document (raw, unfiltered by status). */
  annotations: Annotation<TTarget>[];
  /** Current pending selection (set by the host in response to a target click). */
  selection: { target: TTarget; label?: string } | null;
  /** Stable grouping key for a target — also the `data-plannotator-target` attribute value. */
  targetKey: (target: TTarget) => string;
  /** Human label for a target. */
  targetLabel: (target: TTarget) => string;
  /**
   * annotationId → human-readable reason for annotations whose target no
   * longer resolves. Computed by the host (e.g. via its annotation schema's
   * `detectDanglingTargets`), not inside the panel.
   */
  danglingReasons?: ReadonlyMap<string, string> | undefined;
  /**
   * Composer intent choices. Defaults to the note / agent-request pair; the
   * first option is the initial (and post-submit reset) intent. The sparkles
   * icon renders for the "agent-request" value.
   */
  intentOptions?: AnnotationPanelIntentOption[] | undefined;
  /** Clears the pending selection (e.g. composer cancel). */
  onClearSelection: () => void;
  /** Submits a new annotation against `selection`. Host performs the actual API call. */
  onAddAnnotation: (input: AddAnnotationInput<TTarget>) => Promise<void>;
  /** Marks an annotation resolved. Host performs the actual API call. */
  onResolveAnnotation: (annotationId: string) => Promise<void>;
  /** Jumps the host viewer to an annotation's target. */
  onFocusTarget?: ((target: TTarget) => void) | undefined;
  /** Kicks off an agent run. Optional — omit to not render the Run-agent button at all. */
  onRunAgent?: ((annotationId: string) => Promise<RunAgentResult>) | undefined;
  /** Undoes a previously-applied agent patch. Optional — omit to not render the Undo button at all. */
  onUndoPatch?: ((patchId: string, changedIds?: string[]) => Promise<UndoPatchResult>) | undefined;
  /**
   * Adds a reply to an annotation's thread. Optional — when present, every
   * OPEN annotation gets a "Reply" affordance revealing an inline composer;
   * absent, threads render read-only and no affordance appears.
   */
  onAddReply?: ((annotationId: string, body: string) => Promise<void>) | undefined;
  isSubmitting?: boolean | undefined;
  className?: string | undefined;
  /**
   * Render the inline composer for the pending selection. Default true. Hosts
   * using the anchored `AnnotationComposerPopover` instead pass false — the
   * panel then renders the list only (pair with an `emptyState` that does not
   * reference the composer).
   */
  showComposer?: boolean | undefined;
  /** Empty-list content. Defaults to the standard "No annotations yet" copy. */
  emptyState?: ReactNode;
}

const view = { component: AnnotationPanelView, props: AnnotationPanelViewProps };

/** A host callback's Promise as an Effect: a throw or a rejection is the host's error. */
const fromHost = <A,>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new AnnotationHostError({ cause }) });

const missing = (name: string) => Effect.fail(new AnnotationHostError({ cause: new Error(`The host has no ${name}.`) }));

export function AnnotationPanel<TTarget>(props: AnnotationPanelProps<TTarget>) {
  const latest = useRef(props);
  latest.current = props;
  const {
    annotations,
    selection,
    targetKey,
    targetLabel,
    danglingReasons = EMPTY_DANGLING,
    intentOptions,
    onFocusTarget,
    onRunAgent,
    onUndoPatch,
    onAddReply,
    isSubmitting,
    className,
    showComposer,
    emptyState,
  } = props;

  const rows = useMemo(
    () =>
      annotations.map((annotation): AnnotationRow => {
        const reason = danglingReasons.get(annotation.id);
        return {
          id: annotation.id,
          targetKey: targetKey(annotation.target),
          targetLabel: targetLabel(annotation.target),
          body: annotation.body,
          intent: annotation.intent,
          author: annotation.author,
          status: annotation.status,
          createdAt: annotation.createdAt,
          ...(annotation.agentRun === undefined ? {} : { agentRun: annotation.agentRun }),
          ...(annotation.replies === undefined ? {} : { replies: annotation.replies }),
          ...(reason === undefined ? {} : { danglingReason: reason }),
        };
      }),
    [annotations, targetKey, targetLabel, danglingReasons],
  );
  const selectionLabel = selection === null ? null : (selection.label ?? targetLabel(selection.target));
  const textEmptyState = typeof emptyState === "string" || typeof emptyState === "number";
  const slotEmptyState = emptyState !== undefined && emptyState !== null && typeof emptyState !== "boolean" && !textEmptyState;

  const encoded = useMemo(
    (): typeof AnnotationPanelViewProps.Encoded => ({
      annotations: rows,
      selection: selectionLabel === null ? null : { label: selectionLabel },
      ...(intentOptions === undefined ? {} : { intentOptions }),
      canFocusTarget: onFocusTarget !== undefined,
      canRunAgent: onRunAgent !== undefined,
      canUndoPatch: onUndoPatch !== undefined,
      canReply: onAddReply !== undefined,
      ...(isSubmitting === undefined ? {} : { isSubmitting }),
      ...(className === undefined ? {} : { className }),
      ...(showComposer === undefined ? {} : { showComposer }),
      ...(textEmptyState ? { emptyState: String(emptyState) } : {}),
      ...(slotEmptyState ? { emptyStateSlot: true } : {}),
    }),
    [
      rows,
      selectionLabel,
      intentOptions,
      onFocusTarget !== undefined,
      onRunAgent !== undefined,
      onUndoPatch !== undefined,
      onAddReply !== undefined,
      isSubmitting,
      className,
      showComposer,
      textEmptyState ? emptyState : undefined,
      slotEmptyState,
    ],
  );

  // Built once per mount: every call reads the host's latest callbacks.
  const layer = useRef(
    Layer.succeed(AnnotationHost, {
      addAnnotation: ({ body, intent }) => {
        const current = latest.current;
        if (current.selection === null) return missing("selection");
        const target = current.selection.target;
        return fromHost(() => current.onAddAnnotation({ target, body, intent }));
      },
      resolveAnnotation: (annotationId) => fromHost(() => latest.current.onResolveAnnotation(annotationId)),
      runAgent: (annotationId) => {
        const run = latest.current.onRunAgent;
        return run === undefined ? missing("agent runner") : fromHost(() => run(annotationId));
      },
      undoPatch: (patchId, changedIds) => {
        const undo = latest.current.onUndoPatch;
        return undo === undefined
          ? missing("undo")
          : fromHost(() => undo(patchId, changedIds === undefined ? undefined : [...changedIds]));
      },
      addReply: (annotationId, body) => {
        const reply = latest.current.onAddReply;
        return reply === undefined ? missing("reply") : fromHost(() => reply(annotationId, body));
      },
    }),
  ).current;

  const onEvent = useRef((event: AnnotationPanelEvents) => {
    const current = latest.current;
    switch (event._tag) {
      case "RequestedClearSelection":
        return current.onClearSelection();
      case "RequestedFocusTarget": {
        const annotation = current.annotations.find((each) => each.id === event.annotationId);
        if (annotation !== undefined) current.onFocusTarget?.(annotation.target);
        return;
      }
    }
  }).current;

  return (
    <AnnotationsMount
      view={view}
      props={encoded}
      layer={layer}
      onEvent={onEvent}
      slots={slotEmptyState ? { emptyState } : undefined}
    />
  );
}
