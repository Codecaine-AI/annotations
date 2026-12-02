"use client";

/**
 * The React `AnnotationComposerPopover`, as hosts imported it before the
 * flip: the same props, over the Effect UI popover
 * (src/effect/AnnotationComposerPopover.ts) through the one mount entry.
 *
 * - Data props cross Schema-encoded. The anchor elements stay here: the view
 *   reads them through `ComposerHost`, and each new anchor list crosses as a
 *   new `anchorsVersion`.
 * - `onSubmit` is `ComposerHost.submit`; `onCancel` and `onScopeChange` are
 *   the view's events.
 *
 * Wave 5 deletes this file when the last React host flips.
 */

import { Effect, Layer } from "effect";
import { useMemo, useRef } from "react";
import {
  AnnotationComposerPopover as AnnotationComposerPopoverView,
  AnnotationComposerPopoverProps as AnnotationComposerPopoverViewProps,
  type AnnotationComposerPopoverEvents,
} from "../../effect/AnnotationComposerPopover";
import { AnnotationHostError, ComposerHost } from "../../effect/domain";
import type { AnnotationPanelIntentOption } from "../AnnotationPanel";
import { AnnotationsMount } from "../AnnotationsMount";

/**
 * One entry in the composer's scope breadcrumb — an ancestor of the pinned
 * target the user can widen the annotation to (bullet → whole list →
 * section).
 */
export type AnnotationComposerScope = { key: string; label: string };

export interface AnnotationComposerPopoverProps {
  /**
   * Anchor elements (the pinned target's rows/element); the popover
   * self-measures their union rect relative to the positioned container it
   * renders inside. Null/empty → renders nothing.
   */
  anchorElements: HTMLElement[] | null;
  /** Label of what's being annotated, shown in the popover header. */
  targetLabel: string;
  /**
   * Single fixed intent (no picker) OR multiple options (picker shown) —
   * same option shape as AnnotationPanel. Default: single "agent-request".
   */
  intentOptions?: AnnotationPanelIntentOption[] | undefined;
  onSubmit: (input: { body: string; intent: string }) => Promise<void>;
  onCancel: () => void;
  isSubmitting?: boolean | undefined;
  placeholder?: string | undefined;
  /**
   * Ancestor chain of the pinned target, ordered leaf-first (e.g. list item →
   * bullet list → section). With 2+ entries the header renders a clickable
   * breadcrumb instead of the plain `targetLabel`, letting the user widen the
   * target without modifier keys. Absent/single-entry → plain `targetLabel`.
   */
  scopes?: AnnotationComposerScope[] | undefined;
  /** Key of the currently-active scope segment (highlighted, `aria-pressed`). */
  activeScopeKey?: string | undefined;
  /**
   * Scope segment clicked. The HOST re-anchors/re-targets (ring moves via its
   * own resolveSelected/anchorElements update); the popover only reports.
   */
  onScopeChange?: ((key: string) => void) | undefined;
}

const view = { component: AnnotationComposerPopoverView, props: AnnotationComposerPopoverViewProps };

export function AnnotationComposerPopover(props: AnnotationComposerPopoverProps) {
  const latest = useRef(props);
  latest.current = props;
  const { anchorElements, targetLabel, intentOptions, isSubmitting, placeholder, scopes, activeScopeKey } = props;

  // Each new anchor list is a new version, so the view measures again.
  const version = useRef({ anchors: anchorElements, count: 0 });
  if (version.current.anchors !== anchorElements) {
    version.current = { anchors: anchorElements, count: version.current.count + 1 };
  }
  const anchorsVersion = version.current.count;
  const hasAnchors = !!anchorElements && anchorElements.length > 0;

  const encoded = useMemo(
    (): typeof AnnotationComposerPopoverViewProps.Encoded => ({
      hasAnchors,
      anchorsVersion,
      targetLabel,
      ...(intentOptions === undefined ? {} : { intentOptions }),
      ...(isSubmitting === undefined ? {} : { isSubmitting }),
      ...(placeholder === undefined ? {} : { placeholder }),
      ...(scopes === undefined ? {} : { scopes }),
      ...(activeScopeKey === undefined ? {} : { activeScopeKey }),
    }),
    [hasAnchors, anchorsVersion, targetLabel, intentOptions, isSubmitting, placeholder, scopes, activeScopeKey],
  );

  // Built once per mount: every call reads the host's latest props.
  const layer = useRef(
    Layer.succeed(ComposerHost, {
      submit: (input) =>
        Effect.tryPromise({
          try: () => latest.current.onSubmit({ body: input.body, intent: input.intent }),
          catch: (cause) => new AnnotationHostError({ cause }),
        }),
      anchors: () => latest.current.anchorElements,
    }),
  ).current;

  const onEvent = useRef((event: AnnotationComposerPopoverEvents) => {
    switch (event._tag) {
      case "RequestedCancel":
        return latest.current.onCancel();
      case "RequestedScope":
        return latest.current.onScopeChange?.(event.key);
    }
  }).current;

  return <AnnotationsMount view={view} props={encoded} layer={layer} onEvent={onEvent} />;
}
