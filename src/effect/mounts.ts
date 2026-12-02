/**
 * The annotation UI's mounts: the work that needs a host node.
 *
 * - `PlaceComposer` keeps the composer popover next to its anchors.
 * - `FocusField` focuses a field as it mounts.
 * - `TrackTargets` runs hover/click/drag targeting on a host's container.
 * - `HostSlot` lends an element to a React host's own content.
 */
import { Component, Mount } from "@effect/ui";
import { Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { createTargetingController, type TargetingOptions } from "../targeting/controller";
import { measureUnionRect, TARGETING_CSS, type RangeModifier, type ResolvedTarget } from "../targeting/geometry";
import { ComposerHost } from "./domain";

/* ------------------------------------------------------------------ */
/* PlaceComposer                                                       */
/* ------------------------------------------------------------------ */

/** Gap between the anchor rect and the popover, in px. */
const ANCHOR_GAP = 8;

export const ComposerPosition = Schema.Struct({
  top: Schema.Number,
  left: Schema.Number,
  placement: Schema.Literals(["below", "above"]),
});
export type ComposerPosition = typeof ComposerPosition.Type;

/**
 * Measures the popover against the union rect of the host's anchors, relative
 * to its positioned ancestor: below the anchors (rect.bottom + gap), clamped
 * inside the container horizontally, flipped above when there is no room
 * below. It measures at once and on the next frame after each new
 * `anchorsVersion`, and on window resize and on any scroll (capture phase, to
 * catch nested scrollers), one frame later. It puts the self-contained
 * stylesheet right before the popover while the popover lives, so every
 * load-bearing visual works even when the host's Tailwind build never
 * scanned this package.
 */
export const PlaceComposer = Mount.makeStream(
  "PlaceComposer",
  { args: { anchorsVersion: Schema.Number } },
  (node: HTMLElement, _first, changes) =>
    Stream.callback<ComposerPosition, never, ComposerHost>((queue) =>
      Effect.gen(function* () {
        const host = yield* ComposerHost;
        const view = node.ownerDocument.defaultView;
        let last: ComposerPosition | undefined;
        const measure = () => {
          const anchors = host.anchors();
          if (!anchors || anchors.length === 0) return;
          const container = node.offsetParent instanceof HTMLElement ? node.offsetParent : node.parentElement;
          if (!(container instanceof HTMLElement)) return;
          const rect = measureUnionRect([...anchors], container);
          if (!rect) return;
          const popoverWidth = node.offsetWidth || 320;
          const popoverHeight = node.offsetHeight;
          // Horizontal: anchor-left, clamped inside the container.
          const maxLeft = Math.max(0, container.clientWidth - popoverWidth);
          const left = Math.min(Math.max(0, rect.left), maxLeft);
          // Vertical: below the anchor; flip above only when below overflows the
          // container's content bottom AND there is room above. Never positioned
          // over the anchor rect itself — when neither side fits it stays below
          // (overflowing) rather than covering the anchor.
          let top = rect.top + rect.height + ANCHOR_GAP;
          let placement: ComposerPosition["placement"] = "below";
          const contentBottom = Math.max(container.scrollHeight, container.clientHeight);
          if (top + popoverHeight > contentBottom) {
            const above = rect.top - ANCHOR_GAP - popoverHeight;
            if (above >= 0) {
              top = above;
              placement = "above";
            }
          }
          if (last && last.top === top && last.left === left && last.placement === placement) return;
          last = { top, left, placement };
          Queue.offerUnsafe(queue, last);
        };
        let frame = 0;
        let scrollFrame = 0;
        const later = (run: () => void) => view?.requestAnimationFrame(run) ?? 0;
        const cancel = (id: number) => {
          if (id !== 0) view?.cancelAnimationFrame(id);
        };
        const schedule = () => {
          cancel(scrollFrame);
          scrollFrame = later(measure);
        };
        const remeasure = () => {
          measure();
          cancel(frame);
          frame = later(measure);
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const style = node.ownerDocument.createElement("style");
            style.setAttribute("data-annotation-ui", "style");
            style.textContent = TARGETING_CSS;
            node.before(style);
            view?.addEventListener("resize", schedule);
            view?.addEventListener("scroll", schedule, { passive: true, capture: true });
            remeasure();
            return style;
          }),
          (style) =>
            Effect.sync(() => {
              style.remove();
              cancel(frame);
              cancel(scrollFrame);
              view?.removeEventListener("resize", schedule);
              view?.removeEventListener("scroll", schedule, { capture: true });
            }),
        );
        yield* Stream.runForEach(changes, () => Effect.sync(remeasure)).pipe(Effect.forkScoped);
      }),
    ),
);

/** Focuses the field as it mounts, as React's autoFocus did. */
export const FocusField = Mount.make("FocusField", {}, (node: HTMLElement) =>
  Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop)),
);

/* ------------------------------------------------------------------ */
/* TrackTargets                                                        */
/* ------------------------------------------------------------------ */

/** The targeting options, as `useTargeting` took them, minus the two callbacks the mount reports as values. */
export interface TrackTargetsOptions {
  readonly active: boolean;
  /** Map the hovered element to a resolved target, or null (not targetable). */
  readonly resolveTarget: (element: HTMLElement) => ResolvedTarget<unknown> | null;
  readonly resolveSelected?: (() => HTMLElement[] | null) | undefined;
  readonly resolveToken?: unknown;
  readonly rangeModifier?: RangeModifier | undefined;
  readonly skipSelector?: string | undefined;
  readonly suppressHover?: boolean | undefined;
}

const isOptions = (value: unknown): value is TrackTargetsOptions =>
  typeof value === "object" && value !== null && typeof (value as { resolveTarget?: unknown }).resolveTarget === "function";
// The options hold the host's functions, so they compare by identity.
const TrackTargetsOptionsSchema = Schema.declare(isOptions).pipe(
  Schema.overrideToEquivalence(() => (a: TrackTargetsOptions, b: TrackTargetsOptions) => a === b),
);

/** What targeting reports: a click on a target, or a released text range. */
export type TargetingReport =
  | { readonly _tag: "SelectedTarget"; readonly resolved: ResolvedTarget<unknown> }
  | { readonly _tag: "SelectedRange"; readonly range: Range; readonly text: string };

/**
 * Hover/click/drag targeting on the element it mounts on, which must be
 * `position: relative`: the hover ring and label chip follow the pointer, the
 * selected ring follows `resolveSelected`, and a click or a released range is
 * reported. The rings, the chip and the stylesheet live inside the element
 * until it goes. New options (a new object) apply without a remount.
 */
export const TrackTargets = Mount.makeStream(
  "TrackTargets",
  { args: { options: TrackTargetsOptionsSchema } },
  (node: HTMLElement, { options }, changes) =>
    Stream.callback<TargetingReport>((queue) =>
      Effect.gen(function* () {
        const toController = (next: TrackTargetsOptions): TargetingOptions<unknown> => ({
          ...next,
          onTargetSelect: (resolved) => Queue.offerUnsafe(queue, { _tag: "SelectedTarget", resolved }),
          onRangeSelect: ({ range, text }) => Queue.offerUnsafe(queue, { _tag: "SelectedRange", range, text }),
        });
        const controller = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const created = createTargetingController(node, toController(options));
            const listeners = [
              ["mousedown", created.mouseDown],
              ["mousemove", created.mouseMove],
              ["mouseleave", created.mouseLeave],
              ["click", created.click],
              ["mouseup", created.mouseUp],
              ["keyup", created.keyUp],
            ] as const;
            for (const [type, listener] of listeners) node.addEventListener(type, listener as EventListener);
            return { created, listeners };
          }),
          ({ created, listeners }) =>
            Effect.sync(() => {
              for (const [type, listener] of listeners) node.removeEventListener(type, listener as EventListener);
              created.dispose();
            }),
        );
        yield* Stream.runForEach(changes, ({ options: next }) =>
          Effect.sync(() => controller.created.update(toController(next))),
        ).pipe(Effect.forkScoped);
      }),
    ),
);

/* ------------------------------------------------------------------ */
/* HostSlot                                                            */
/* ------------------------------------------------------------------ */

/**
 * Host slots: a place in an Effect UI view where a React host puts its own
 * React content, as the panel's `emptyState` node. The view draws an empty
 * element with the `HostSlot` mount, which hands the element to the
 * `HostSlots` service while the element lives. With no React host,
 * `HostSlots.none` drops the element.
 *
 * Wave 5 deletes this with the mount entry.
 */
export class HostSlots extends Context.Service<
  HostSlots,
  {
    readonly attach: (name: string, element: HTMLElement) => Effect.Effect<void>;
    readonly detach: (name: string, element: HTMLElement) => Effect.Effect<void>;
  }
>()("annotations/HostSlots") {
  /** No host content. */
  static readonly none = Layer.succeed(this, { attach: () => Effect.void, detach: () => Effect.void });
}

/** Lends its element to the host's content named `name` for as long as the element lives. */
export const HostSlot = Mount.make("HostSlot", { args: { name: Schema.String } }, (node: HTMLElement, { name }) =>
  Effect.gen(function* () {
    const slots = yield* HostSlots;
    // The mount's Scope closes when the element goes, and the release hands it back.
    yield* Effect.acquireRelease(slots.attach(name, node), () => slots.detach(name, node));
    return Component.noop;
  }),
);
