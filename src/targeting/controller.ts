/**
 * Generic hover/click targeting, with no framework — the Plannotator
 * targeting UX (hover an element -> a highlight ring glides to it with a
 * floating label chip; click -> the host pins the target; drag text -> range
 * selection) extracted from docs-system's DocTargetingLayer, minus every docs
 * specific (block registry, anchors, popovers, marks). Hosts supply
 * `resolveTarget` to map raw DOM elements to their own target type.
 *
 * One controller owns one container. It draws the rings, the chip and the
 * stylesheet inside the container, keeps them measured, and listens on the
 * window and the document while it is active. The container's own pointer
 * and key events come in through its handlers: the Effect UI mount
 * (`TrackTargets`) passes its native listeners. Every DOM read goes through the container's document and window.
 */
import {
  CHIP_LIFT,
  DEFAULT_SKIP_SELECTOR,
  measureSelectionRect,
  measureUnionRect,
  rectsEqual,
  RING_INSET,
  sameElementList,
  TARGETING_CSS,
  type OverlayRect,
  type RangeModifier,
  type ResolvedTarget,
} from "./geometry";

export interface TargetingOptions<TTarget> {
  /** Master switch — when false, no listeners, no overlays, zero cost. */
  active: boolean;
  /**
   * Map the hovered element to a resolved target, or null (not targetable).
   * Called with the raw event target element.
   */
  resolveTarget: (element: HTMLElement) => ResolvedTarget<TTarget> | null;
  /** Click on a resolved target. */
  onTargetSelect?: ((resolved: ResolvedTarget<TTarget>) => void) | undefined;
  /**
   * Non-collapsed text selection released inside the container (mouseup /
   * keyup). Host builds a range target from the DOM Range. Optional — omit
   * to ignore drags.
   */
  onRangeSelect?: ((selection: { range: Range; text: string }) => void) | undefined;
  /**
   * Modifier gating `onRangeSelect`. Default `"none"` — every non-collapsed
   * selection fires (the original behavior). `"meta"` accepts either the meta
   * key (Cmd on macOS) or Ctrl, so one setting covers both platforms. A
   * mouse drag counts as modified when the modifier was held at ANY point of
   * the drag — mousedown, any mousemove, or the releasing mouseup — so
   * letting go of Cmd a beat before the mouse does not silently drop the
   * range. Keyboard selections check the releasing keyup. When the drag never
   * carried the modifier the selection is simply ignored — the native browser
   * selection may remain visible, but no range target is reported.
   */
  rangeModifier?: RangeModifier | undefined;
  /**
   * Controlled selected ring: resolve the currently-selected target to
   * elements, or null for no ring. Re-resolved on annotations/content
   * changes via `resolveToken`.
   */
  resolveSelected?: (() => HTMLElement[] | null) | undefined;
  /** Change this value to force `resolveSelected` to re-run. */
  resolveToken?: unknown;
  /**
   * Elements to never target (buttons, inputs, ...). Merged with the built-in
   * default (`DEFAULT_SKIP_SELECTOR`).
   */
  skipSelector?: string | undefined;
  /**
   * When true, the hover ring + label chip do not render and mousemove
   * resolution is skipped entirely (the `data-annotation-targeting` cursor
   * attribute is unaffected); the selected ring still renders. Hosts set
   * this while their composer popover is open so the hover affordance does
   * not float over it.
   */
  suppressHover?: boolean | undefined;
}

/** The fields the handlers read from a mouse event on the container. */
interface TargetingMouseEvent {
  readonly target: EventTarget | null;
  readonly button: number;
  readonly detail: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  preventDefault(): void;
}

/** The fields the handlers read from a key event on the container. */
interface TargetingKeyEvent {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export interface TargetingController<TTarget> {
  /** Applies new options, as a re-render of the host does. */
  readonly update: (options: TargetingOptions<TTarget>) => void;
  /** The host's result for the hovered target, or null. */
  readonly hoverTarget: () => ResolvedTarget<TTarget> | null;
  readonly mouseDown: (event: TargetingMouseEvent) => void;
  readonly mouseMove: (event: TargetingMouseEvent) => void;
  readonly mouseLeave: () => void;
  readonly click: (event: TargetingMouseEvent) => void;
  readonly mouseUp: (event: TargetingMouseEvent) => void;
  readonly keyUp: (event: TargetingKeyEvent) => void;
  /** Removes every listener, frame and overlay the controller added. */
  readonly dispose: () => void;
}

type Hover<TTarget> = { result: ResolvedTarget<TTarget>; elements: HTMLElement[]; label: string };

/**
 * The container plus every scrolling ancestor (overflow auto/scroll/overlay).
 * Walked once per listener attach — the docs layer only watched the
 * immediate parent and went stale inside nested scrollers.
 */
function scrollListenTargets(container: HTMLElement): HTMLElement[] {
  const targets: HTMLElement[] = [container];
  const win = container.ownerDocument.defaultView;
  let node = container.parentElement;
  while (node) {
    if (win) {
      const style = win.getComputedStyle(node);
      const overflow = `${style.overflow} ${style.overflowX} ${style.overflowY}`;
      if (/(auto|scroll|overlay)/.test(overflow)) targets.push(node);
    }
    node = node.parentElement;
  }
  return targets;
}

/**
 * The HTML element a pointer event is about, or null when it is outside the
 * container or inside a skipped element. An SVG drawing counts as the HTML
 * element that holds it, so a host's `resolveTarget` only sees HTML elements.
 */
function targetableElement(raw: EventTarget | null, selector: string, container: HTMLElement): HTMLElement | null {
  if (!(raw instanceof Element) || !container.contains(raw) || raw.closest(selector)) return null;
  let element: Element | null = raw;
  while (element && !(element instanceof HTMLElement)) element = element.parentElement;
  return element;
}

function nodeInsideSkip(node: Node, selector: string, container: HTMLElement): boolean {
  const element = node instanceof HTMLElement ? node : node.parentElement;
  const hit = element?.closest(selector);
  return !!hit && container.contains(hit);
}

/**
 * Was the configured range modifier held on the releasing event? Both mouse
 * and keyboard events expose the modifier booleans, so one check covers the
 * mouseup and keyup paths. `"meta"` accepts Ctrl as well — Cmd on macOS,
 * Ctrl everywhere else.
 */
function rangeModifierHeld(modifier: RangeModifier, event: TargetingKeyEvent): boolean {
  switch (modifier) {
    case "meta":
      return event.metaKey || event.ctrlKey;
    case "alt":
      return event.altKey;
    case "shift":
      return event.shiftKey;
    case "none":
      return true;
  }
}

/** The window's selection: the one a page script, or a test stub, replaces. */
function selectionOf(container: HTMLElement): Selection | null {
  const doc = container.ownerDocument;
  return doc.defaultView ? doc.defaultView.getSelection() : doc.getSelection();
}

function hasNonCollapsedSelectionIn(container: HTMLElement): boolean {
  const selection = selectionOf(container);
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  return container.contains(range.startContainer) || container.contains(range.endContainer);
}

const RING_CLASS = "pointer-events-none absolute z-20 border-2 border-dotted border-primary";

const px = (value: number) => `${value}px`;

/** Writes a ring's box: the rect grown by RING_INSET on every side. */
const placeRing = (ring: HTMLElement, rect: OverlayRect) => {
  ring.style.top = px(rect.top - RING_INSET);
  ring.style.left = px(rect.left - RING_INSET);
  ring.style.width = px(rect.width + RING_INSET * 2);
  ring.style.height = px(rect.height + RING_INSET * 2);
};

export function createTargetingController<TTarget>(
  container: HTMLElement,
  initial: TargetingOptions<TTarget>,
  onHoverChange?: (hover: ResolvedTarget<TTarget> | null) => void,
): TargetingController<TTarget> {
  const doc = container.ownerDocument;
  const win = doc.defaultView;

  let options: TargetingOptions<TTarget> = { ...initial, active: false };
  let hover: Hover<TTarget> | null = null;
  let selectedElements: HTMLElement[] | null = null;
  let hoverRect: OverlayRect | null = null;
  let selectedRect: OverlayRect | null = null;
  /**
   * The live drag ring geometry: the current selection's bounding rect while
   * a MODIFIED drag is in progress and the selection is non-collapsed. Null
   * during plain drags and outside drags entirely.
   */
  let dragRect: OverlayRect | null = null;
  /**
   * The in-progress mouse drag, or null. `modifier` records whether the
   * range modifier has been held at ANY point of the drag (sampled at
   * mousedown and re-sampled on every mousemove) — the releasing mouseup may
   * arrive after the user already let go of Cmd, and the range must not drop.
   */
  let drag: { modifier: boolean } | null = null;
  let rangeReleaseOwnsClick = false;
  let disposed = false;

  let measureFrame = 0;
  let scrollFrame = 0;
  let detachActive: (() => void) | null = null;
  let detachRange: (() => void) | null = null;

  const requestFrame = (run: () => void) => win?.requestAnimationFrame(run) ?? 0;
  const cancelFrame = (id: number) => {
    if (id !== 0) win?.cancelAnimationFrame(id);
  };

  const rangeModifier = () => options.rangeModifier ?? "none";
  const skipSelector = () =>
    options.skipSelector ? `${DEFAULT_SKIP_SELECTOR}, ${options.skipSelector}` : DEFAULT_SKIP_SELECTOR;

  // ---- overlays ------------------------------------------------------------

  const element = (attributes: Record<string, string>, className?: string) => {
    const node = doc.createElement("div");
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (className !== undefined) node.className = className;
    return node;
  };
  const style = doc.createElement("style");
  style.setAttribute("data-annotation-ui", "style");
  style.textContent = TARGETING_CSS;
  const hoverRing = element({ "data-annotation-ui": "hover-ring", "data-annotation-ring": "" }, RING_CLASS);
  hoverRing.style.borderStyle = "dotted";
  const hoverChip = element({ "data-annotation-ui": "hover-chip", "data-annotation-chip": "" }, "pointer-events-none absolute z-30");
  const chipLabel = doc.createElement("span");
  chipLabel.className =
    "inline-block max-w-[280px] overflow-hidden text-ellipsis whitespace-nowrap rounded-sm border bg-popover px-1.5 py-0.5 text-xs text-popover-foreground shadow-sm";
  hoverChip.append(chipLabel);
  // The live drag ring: the selected ring's styling, but its own
  // `data-annotation-ui` value keeps it OFF the glide transition so it tracks
  // the pointer without lag.
  const dragRing = element({ "data-annotation-ui": "drag-ring", "data-annotation-ring-selected": "" }, RING_CLASS);
  dragRing.style.borderStyle = "dotted";
  const selectedRing = element({ "data-annotation-ui": "selected-ring", "data-annotation-ring-selected": "" }, RING_CLASS);
  selectedRing.style.borderStyle = "dotted";
  const overlays = [style, hoverRing, hoverChip, dragRing, selectedRing] as const;

  /** Draws the overlays for the current state, keeping each node across draws so the rings glide. */
  const render = () => {
    if (disposed) return;
    container.setAttribute("data-annotation-targeting", options.active ? "true" : "false");
    const showHover = options.active && !options.suppressHover && !dragRect && hover !== null && hoverRect !== null;
    const shown = new Set<HTMLElement>();
    if (options.active) shown.add(style);
    if (showHover && hover && hoverRect) {
      const ringTop = hoverRect.top - RING_INSET;
      const ringLeft = hoverRect.left - RING_INSET;
      placeRing(hoverRing, hoverRect);
      // Chip placement: the chip normally floats above the ring; when that
      // would clamp past the container top (and overlap preceding content),
      // it renders inside the ring's top-left instead.
      const chipInside = ringTop - CHIP_LIFT < 0;
      hoverChip.setAttribute("data-annotation-chip-placement", chipInside ? "inside" : "above");
      hoverChip.style.top = px(chipInside ? ringTop + 4 : hoverRect.top - CHIP_LIFT);
      hoverChip.style.left = px(chipInside ? ringLeft + 4 : Math.max(0, ringLeft));
      if (chipLabel.textContent !== hover.label) chipLabel.textContent = hover.label;
      shown.add(hoverRing).add(hoverChip);
    }
    if (options.active && dragRect) {
      placeRing(dragRing, dragRect);
      shown.add(dragRing);
    }
    if (options.active && selectedRect) {
      placeRing(selectedRing, selectedRect);
      shown.add(selectedRing);
    }
    let previous: HTMLElement | null = null;
    for (const node of overlays) {
      if (!shown.has(node)) {
        node.remove();
        continue;
      }
      if (node.parentNode !== container) {
        if (previous === null) container.append(node);
        else previous.after(node);
      }
      previous = node;
    }
  };

  // ---- geometry ------------------------------------------------------------

  const measure = () => {
    if (disposed) return;
    const nextHoverRect = hover ? measureUnionRect(hover.elements, container) : null;
    if (!rectsEqual(hoverRect, nextHoverRect)) hoverRect = nextHoverRect;
    const nextSelectedRect =
      selectedElements && selectedElements.length > 0 ? measureUnionRect(selectedElements, container) : null;
    if (!rectsEqual(selectedRect, nextSelectedRect)) selectedRect = nextSelectedRect;
    render();
  };

  /** Measures at once, then once more on the next animation frame to catch late layout. */
  const measureSoon = () => {
    cancelFrame(measureFrame);
    measureFrame = 0;
    if (!options.active) {
      hoverRect = null;
      selectedRect = null;
      render();
      return;
    }
    measure();
    measureFrame = requestFrame(() => {
      measureFrame = 0;
      measure();
    });
  };

  // ---- state changes -------------------------------------------------------

  const setHover = (next: Hover<TTarget> | null) => {
    if (hover === next) return;
    hover = next;
    onHoverChange?.(next?.result ?? null);
    measureSoon();
  };

  const setDragRect = (next: OverlayRect | null) => {
    if (rectsEqual(dragRect, next)) return;
    dragRect = next;
    render();
  };

  const clearDrag = () => {
    drag = null;
    setDragRect(null);
  };

  // The shared tail of the mouseup/keyup paths: read the DOM selection,
  // validate it against the container and skip elements, and report it.
  const emitRangeSelection = (releaseTarget: EventTarget | null) => {
    const onRangeSelect = options.onRangeSelect;
    if (!options.active || !onRangeSelect) return;
    const selection = selectionOf(container);
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
    const skip = skipSelector();
    if (nodeInsideSkip(range.startContainer, skip, container) || nodeInsideSkip(range.endContainer, skip, container)) {
      return;
    }
    // An inside release can click the layer after the native selection is
    // cleared. An outside release's click stays outside the layer.
    if (releaseTarget instanceof Node && container.contains(releaseTarget)) rangeReleaseOwnsClick = true;
    onRangeSelect({ range, text: selection.toString() });
    // Annotate mode annotates: once the range is reported (whether or not the
    // host pinned it), the native selection has served its purpose. Clearing
    // it here keeps the document free of lingering highlights. (Guarded:
    // test-stubbed selections may not implement removeAllRanges.)
    if (typeof selection.removeAllRanges === "function") selection.removeAllRanges();
  };

  // ---- listeners while active ----------------------------------------------

  const attachActive = () => {
    // A mouseup ANYWHERE ends the drag — the pointer may be released outside
    // the container (or outside the window on browsers that still deliver the
    // event), and the live ring must not stick around. Window-level and in
    // bubble phase, so the container's own mouseup (which reads the drag
    // state) has already run.
    const clear = () => clearDrag();
    // A fresh pointer can produce a click even when the layer never sees a
    // mousedown, such as a touch tap or a child that stops mouse events.
    const clearCompanionClick = () => {
      rangeReleaseOwnsClick = false;
    };
    doc.addEventListener("pointerdown", clearCompanionClick, true);
    win?.addEventListener("mouseup", clear);

    // Geometry: track window resize/scroll plus the container and every
    // scrolling ancestor (passive, rAF-coalesced). The container listener is
    // CAPTURE-phase: `scroll` does not bubble, but it does capture-propagate,
    // so this is what catches DESCENDANT scrollers (a scrollable editor pane
    // inside the container) — without it the rings freeze in place while the
    // content scrolls under them.
    const schedule = () => {
      cancelFrame(scrollFrame);
      scrollFrame = requestFrame(() => {
        scrollFrame = 0;
        measure();
      });
    };
    const targets = scrollListenTargets(container);
    win?.addEventListener("resize", schedule);
    win?.addEventListener("scroll", schedule, { passive: true });
    container.addEventListener("scroll", schedule, { capture: true, passive: true });
    for (const target of targets) target.addEventListener("scroll", schedule, { passive: true });

    detachActive = () => {
      doc.removeEventListener("pointerdown", clearCompanionClick, true);
      win?.removeEventListener("mouseup", clear);
      cancelFrame(scrollFrame);
      scrollFrame = 0;
      win?.removeEventListener("resize", schedule);
      win?.removeEventListener("scroll", schedule);
      container.removeEventListener("scroll", schedule, { capture: true });
      for (const target of targets) target.removeEventListener("scroll", schedule);
      detachActive = null;
      clear();
    };
  };

  // A drag that starts inside the container frequently RELEASES outside it
  // (sweeping past an edge) — the container's mouseup never fires there,
  // which used to drop the range silently after the live ring had tracked the
  // whole drag. A document-level listener completes those drags. The
  // container handler nulls `drag` first thing, so a release inside the
  // container is never double-emitted here.
  const attachRange = () => {
    const completeDrag = (event: MouseEvent) => {
      const current = drag;
      if (!current) return;
      drag = null;
      setDragRect(null);
      if (!current.modifier && !rangeModifierHeld(rangeModifier(), event)) return;
      emitRangeSelection(event.button === 0 ? event.target : null);
    };
    doc.addEventListener("mouseup", completeDrag);
    detachRange = () => {
      doc.removeEventListener("mouseup", completeDrag);
      detachRange = null;
    };
  };

  const update = (next: TargetingOptions<TTarget>) => {
    if (disposed) return;
    const previous = options;
    options = next;
    let remeasure = false;

    if (previous.active !== next.active) {
      remeasure = true;
      if (next.active) {
        attachActive();
      } else {
        // Deactivation drops every piece of transient state.
        detachActive?.();
        hover = null;
        selectedElements = null;
        dragRect = null;
        drag = null;
        rangeReleaseOwnsClick = false;
        onHoverChange?.(null);
      }
    }

    const wantsRange = next.active && next.onRangeSelect !== undefined;
    if (wantsRange && detachRange === null) attachRange();
    if (!wantsRange) detachRange?.();

    // Hover suppression (host composer open) drops any lingering hover state.
    if (next.suppressHover && hover !== null) {
      hover = null;
      onHoverChange?.(null);
      remeasure = true;
    }

    const tokenChanged = !Object.is(previous.resolveToken, next.resolveToken);
    // Changed content can move the same elements.
    if (next.active && tokenChanged) remeasure = true;

    // Controlled selected ring: re-resolve on mount, on resolver change and
    // on `resolveToken` bumps (annotations/content changed underneath us).
    if (
      previous.active !== next.active ||
      previous.resolveSelected !== next.resolveSelected ||
      tokenChanged
    ) {
      const resolved = next.active && next.resolveSelected ? next.resolveSelected() : null;
      if (!sameElementList(selectedElements, resolved)) {
        selectedElements = resolved;
        remeasure = true;
      }
    }

    if (remeasure) measureSoon();
    else render();
  };

  const mouseDown = (event: TargetingMouseEvent) => {
    if (!options.active || event.button !== 0) return;
    const raw = event.target;
    if (!(raw instanceof Node) || !container.contains(raw)) return;
    rangeReleaseOwnsClick = false;
    // A fresh press starts a fresh potential drag. The modifier is sampled
    // NOW — holding Cmd when the drag starts is enough (see rangeModifier).
    drag = { modifier: rangeModifierHeld(rangeModifier(), event) };
    setDragRect(null);
  };

  const mouseMove = (event: TargetingMouseEvent) => {
    if (!options.active) return;
    const modifier = rangeModifier();

    // Live drag ring: while a modified drag is in progress and the native
    // selection is non-collapsed, the dotted ring tracks the selection's
    // bounding rect and the hover affordance stands down entirely.
    if (drag) {
      // Pressing the modifier mid-drag still counts for this drag.
      if (!drag.modifier) drag.modifier = rangeModifierHeld(modifier, event);
      if (modifier !== "none" && drag.modifier && options.onRangeSelect) {
        const rect = measureSelectionRect(selectionOf(container), container);
        if (rect) {
          setDragRect(rect);
          if (hover) setHover(null);
          return;
        }
        setDragRect(null);
      }
    }

    if (options.suppressHover) return;
    const pointed = targetableElement(event.target, skipSelector(), container);
    const resolved = pointed && options.resolveTarget(pointed);
    const elements = resolved?.elements;
    if (!resolved || !elements?.length) {
      if (hover) setHover(null);
      return;
    }
    const label = resolved.label;
    if (hover && hover.label === label && sameElementList(hover.elements, elements)) return;
    // Keep the host's result live while the ring uses an owned layout snapshot.
    setHover({ result: resolved, elements: [...elements], label });
  };

  const mouseLeave = () => {
    if (hover) setHover(null);
  };

  const click = (event: TargetingMouseEvent) => {
    const onTargetSelect = options.onTargetSelect;
    if (!options.active || !onTargetSelect) return;
    const pointed = targetableElement(event.target, skipSelector(), container);
    if (!pointed) return;
    if (event.detail > 0 && rangeReleaseOwnsClick) {
      rangeReleaseOwnsClick = false;
      event.preventDefault();
      return;
    }
    if (hasNonCollapsedSelectionIn(container)) return;
    const resolved = options.resolveTarget(pointed);
    if (!resolved || resolved.elements.length === 0) return;
    event.preventDefault();
    onTargetSelect(resolved);
  };

  const mouseUp = (event: TargetingMouseEvent) => {
    // The release always ends the drag (and retires the live ring), even
    // when the range is not reported.
    const current = drag;
    drag = null;
    setDragRect(null);
    if (!options.active) return;
    // Range selection may be gated behind a modifier ("annotation mode is
    // the selector; hold Cmd to drag"). The modifier counts if it was held
    // at any point of the drag OR on this release — letting go of Cmd a
    // beat before the mouse must not drop the range.
    if (!current?.modifier && !rangeModifierHeld(rangeModifier(), event)) return;
    emitRangeSelection(event.button === 0 ? event.target : null);
  };

  const keyUp = (event: TargetingKeyEvent) => {
    if (!options.active) return;
    // Keyboard selections check the releasing keyup's modifier state.
    if (!rangeModifierHeld(rangeModifier(), event)) return;
    emitRangeSelection(null);
  };

  const dispose = () => {
    if (disposed) return;
    detachActive?.();
    detachRange?.();
    cancelFrame(measureFrame);
    measureFrame = 0;
    disposed = true;
    for (const node of overlays) node.remove();
  };

  update(initial);

  return {
    update,
    hoverTarget: () => hover?.result ?? null,
    mouseDown,
    mouseMove,
    mouseLeave,
    click,
    mouseUp,
    keyUp,
    dispose,
  };
}
