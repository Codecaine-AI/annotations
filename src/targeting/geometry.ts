/**
 * The targeting geometry and styles, with no framework: the shared stylesheet,
 * the skip selector, and the union-rect math that the targeting overlays and
 * the anchored composer popover both use. The React hook (`./react`) and the
 * Effect UI mount (`./effect`) read them from here.
 */

export type ResolvedTarget<TTarget> = {
  /**
   * Element(s) to outline — multiple for row-based surfaces where one logical
   * node spans several row divs; the ring covers the union rect.
   */
  elements: HTMLElement[];
  target: TTarget;
  label: string;
};

/** See `TargetingOptions.rangeModifier`. */
export type RangeModifier = "meta" | "alt" | "shift" | "none";

/** Elements that are never targetable, merged with any host `skipSelector`. */
export const DEFAULT_SKIP_SELECTOR = [
  "button",
  "textarea",
  "input",
  "select",
  '[contenteditable="true"]',
  "[data-annotation-ui]",
].join(", ");

/**
 * The complete, self-contained stylesheet for the targeting overlays, label
 * chip and composer popover. Injected as a `<style>` tag by both the
 * targeting overlays and `AnnotationComposerPopover`, so every load-bearing
 * visual works even when the host's Tailwind build never scanned this
 * package's sources (utility classes on these elements are progressive
 * enhancement only).
 *
 * Tokens — hosts may override any `--annotation-*` custom property anywhere
 * up the tree; the fallbacks below stand alone (light + dark via
 * `prefers-color-scheme`):
 *   --annotation-accent   ring border / primary button   (#6366f1)
 *   --annotation-surface  popover + chip background      (#ffffff / #1c1c20)
 *   --annotation-text     popover + chip text            (#18181b / #e4e4e7)
 *   --annotation-muted    secondary text                 (#71717a / #a1a1aa)
 *   --annotation-border   chip/popover/input borders     (rgba(0,0,0,.15) / rgba(255,255,255,.14))
 *   --annotation-danger   inline error text              (#dc2626 / #f87171)
 *
 * Also includes the glide transition — repositioning the persistent ring div
 * animates top/left/width/height so the highlight border slides between
 * targets instead of jumping.
 */
export const TARGETING_CSS = `
  [data-annotation-ring],
  [data-annotation-ring-selected],
  [data-annotation-chip],
  [data-annotation-composer] {
    --_annotation-accent: var(--annotation-accent, #6366f1);
    --_annotation-surface: var(--annotation-surface, #ffffff);
    --_annotation-text: var(--annotation-text, #18181b);
    --_annotation-muted: var(--annotation-muted, #71717a);
    --_annotation-border: var(--annotation-border, rgba(0, 0, 0, 0.15));
    --_annotation-danger: var(--annotation-danger, #dc2626);
  }
  @media (prefers-color-scheme: dark) {
    [data-annotation-ring],
    [data-annotation-ring-selected],
    [data-annotation-chip],
    [data-annotation-composer] {
      --_annotation-surface: var(--annotation-surface, #1c1c20);
      --_annotation-text: var(--annotation-text, #e4e4e7);
      --_annotation-muted: var(--annotation-muted, #a1a1aa);
      --_annotation-border: var(--annotation-border, rgba(255, 255, 255, 0.14));
      --_annotation-danger: var(--annotation-danger, #f87171);
    }
  }

  [data-annotation-ui="hover-ring"],
  [data-annotation-ui="hover-chip"],
  [data-annotation-ui="selected-ring"] {
    transition:
      top 120ms ease-out,
      left 120ms ease-out,
      width 120ms ease-out,
      height 120ms ease-out;
  }

  /* Annotate mode annotates — it never shows the native text highlight. The
     selection still EXISTS (the range math depends on it); the dotted drag
     ring is the only visible feedback. */
  [data-annotation-targeting="true"] ::selection {
    background: transparent;
  }
  [data-annotation-targeting="true"]::selection {
    background: transparent;
  }

  /* Rings — below chip below popover. The dotted border is the ENTIRE
     affordance: every ring (hover, live drag, selected) is fill-free, so the
     targeted content is never washed out or tinted. */
  [data-annotation-ring],
  [data-annotation-ring-selected] {
    position: absolute;
    pointer-events: none;
    box-sizing: border-box;
    z-index: 20;
    background: transparent;
    border: 2px dotted var(--_annotation-accent);
    border-style: dotted;
    border-radius: var(--radius, 6px);
  }

  /* Label chip. */
  [data-annotation-chip] {
    position: absolute;
    pointer-events: none;
    z-index: 30;
  }
  [data-annotation-chip] > span {
    display: inline-block;
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: var(--_annotation-surface);
    color: var(--_annotation-text);
    border: 1px solid var(--_annotation-border);
    border-radius: 6px;
    padding: 2px 6px;
    font-size: 11px;
    line-height: 1.5;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
  }

  /* Composer popover — solid opaque surface, never host-CSS-dependent. */
  [data-annotation-composer] {
    position: absolute;
    z-index: 40;
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-sizing: border-box;
    width: 360px;
    max-width: 90%;
    padding: 12px;
    background: var(--_annotation-surface);
    color: var(--_annotation-text);
    border: 1px solid var(--_annotation-border);
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
    font-size: 13px;
    text-align: left;
  }
  [data-annotation-composer-header] {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }
  [data-annotation-composer-label] {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    font-weight: 500;
    color: var(--_annotation-muted);
  }
  [data-annotation-scopes] {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    min-width: 0;
    font-size: 11px;
    color: var(--_annotation-muted);
  }
  [data-annotation-scope] {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
    background: transparent;
    border: none;
    padding: 1px 4px;
    border-radius: 4px;
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    color: var(--_annotation-muted);
    cursor: pointer;
  }
  [data-annotation-scope]:hover {
    color: var(--_annotation-text);
    background: color-mix(in srgb, var(--_annotation-accent) 8%, transparent);
  }
  [data-annotation-scope][aria-pressed="true"] {
    color: var(--_annotation-accent);
    background: color-mix(in srgb, var(--_annotation-accent) 10%, transparent);
    cursor: default;
  }
  [data-annotation-composer] textarea {
    box-sizing: border-box;
    width: 100%;
    min-height: 80px;
    padding: 8px 10px;
    background: var(--_annotation-surface);
    color: var(--_annotation-text);
    border: 1px solid var(--_annotation-border);
    border-radius: 6px;
    font: inherit;
    font-size: 13px;
    resize: none;
  }
  [data-annotation-composer] textarea::placeholder {
    color: var(--_annotation-muted);
  }
  [data-annotation-composer] [data-slot="button"] {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    font-weight: 500;
  }
  [data-annotation-composer] [data-slot="button"][data-variant="default"] {
    background: var(--_annotation-accent);
    color: #ffffff;
    padding: 6px 12px;
  }
  [data-annotation-composer] [data-slot="button"][data-variant="ghost"] {
    background: transparent;
    color: var(--_annotation-muted);
    padding: 4px 6px;
  }
  [data-annotation-composer] [data-slot="button"]:disabled {
    opacity: 0.5;
    cursor: default;
    pointer-events: none;
  }
  [data-annotation-composer] svg {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }
  [data-annotation-composer-intent] {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: transparent;
    color: var(--_annotation-muted);
    border: 1px solid var(--_annotation-border);
    border-radius: 6px;
    padding: 4px 8px;
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  [data-annotation-composer-intent][aria-pressed="true"] {
    color: var(--_annotation-accent);
    border-color: var(--_annotation-accent);
    background: color-mix(in srgb, var(--_annotation-accent) 10%, transparent);
  }
  [data-annotation-composer-error] {
    font-size: 11px;
    color: var(--_annotation-danger);
  }
  [data-annotation-composer-footer] {
    display: flex;
    justify-content: flex-end;
  }
`;

export type OverlayRect = { top: number; left: number; width: number; height: number };

/** How far the ring extends past the target's union rect on every side. */
export const RING_INSET = 3;
/** How far above the ring the label chip sits. */
export const CHIP_LIFT = 24;

export function rectsEqual(a: OverlayRect | null, b: OverlayRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height
  );
}

export function sameElementList(a: HTMLElement[] | null, b: HTMLElement[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((element, index) => element === b[index]);
}

/**
 * Union bounding rect of `elements`, in the content coordinates of the
 * positioned `container` (scroll offsets included). Shared by the targeting
 * overlays and the anchored composer popover — the single source of truth for
 * "where is this multi-element target" geometry.
 */
export function measureUnionRect(
  elements: HTMLElement[],
  container: HTMLElement,
): OverlayRect | null {
  let top = Infinity;
  let left = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let any = false;

  for (const element of elements) {
    if (!element.isConnected) continue;
    const rect = element.getBoundingClientRect();
    top = Math.min(top, rect.top);
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
    any = true;
  }

  if (!any) return null;
  const containerRect = container.getBoundingClientRect();
  return {
    top: top - containerRect.top + container.scrollTop,
    left: left - containerRect.left + container.scrollLeft,
    width: right - left,
    height: bottom - top,
  };
}

/**
 * Bounding rect of the live DOM selection, in the content coordinates of the
 * positioned `container` (scroll offsets included) — the geometry of the
 * in-progress drag ring. Union of the selection range's client rects, falling
 * back to the range's own bounding rect when the environment reports none.
 * Exported so tests can exercise it directly; happy-dom lacks real layout, so
 * tests stub `Range.getClientRects` / `Range.getBoundingClientRect`.
 */
export function measureSelectionRect(
  selection: Selection | null,
  container: HTMLElement,
): OverlayRect | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (
    !container.contains(range.startContainer) &&
    !container.contains(range.endContainer)
  ) {
    return null;
  }

  const rects: Array<Pick<DOMRect, "top" | "left" | "right" | "bottom">> = [];
  if (typeof range.getClientRects === "function") {
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width > 0 || rect.height > 0) rects.push(rect);
    }
  }
  if (rects.length === 0 && typeof range.getBoundingClientRect === "function") {
    const rect = range.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) rects.push(rect);
  }
  if (rects.length === 0) return null;

  let top = Infinity;
  let left = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    top = Math.min(top, rect.top);
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  const containerRect = container.getBoundingClientRect();
  return {
    top: top - containerRect.top + container.scrollTop,
    left: left - containerRect.left + container.scrollLeft,
    width: right - left,
    height: bottom - top,
  };
}
