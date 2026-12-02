/**
 * The one mount entry for React hosts (wave 4). `AnnotationsMount` embeds one
 * Effect UI view of the annotations package in a React tree with no wrapper element: React
 * renders only an empty <template> anchor, the view mounts into the anchor's
 * parent, and its nodes stay right after the anchor, so host CSS that selects
 * the view's root as a child still matches. It passes new props without a remount, maps the view's
 * events to the host's callback, portals the host's React content into the
 * view's host slots, and unmounts the view, with all its listeners, fibers
 * and timers, when React unmounts it. Props cross as Schema-encoded data.
 *
 * The React components the package exported before the flip
 * (AnnotationPanel, AnnotationComposerPopover) are thin wrappers over it in
 * this folder, so React hosts keep their imports. Wave 5 deletes this folder
 * when the last React host flips.
 */
import { Effect, Layer } from "effect";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HostSlots } from "../effect/mounts";
import { mountView, type MountableView, type MountedView } from "../mount/mountView";

export interface AnnotationsMountProps<Props, Encoded, Events, R> {
  /** The view to mount. Changing it remounts. */
  readonly view: MountableView<Props, Encoded, Events, R>;
  /** The view's props, Schema-encoded. */
  readonly props: Encoded;
  /** The view's events, in emission order. */
  readonly onEvent?: ((event: Events) => void) | undefined;
  /**
   * The services the view needs from the host, built once per mount. Read the
   * host's latest callbacks through refs inside it: the Layer is not rebuilt
   * when they change.
   */
  readonly layer: Layer.Layer<Exclude<R, HostSlots>>;
  /** React content for the view's host slots, by slot name. */
  readonly slots?: Readonly<Record<string, ReactNode>> | undefined;
}

/** React's own nodes carry its fiber key. The view's nodes do not. */
const fromReact = (node: Node) => Object.keys(node).some((key) => key.startsWith("__reactFiber"));

/**
 * Keeps the view's nodes in the host's parent right after the anchor, in their
 * order, when React adds siblings around them. Returns the stop function.
 */
const keepAfter = (anchor: HTMLTemplateElement, parent: Element, preexisting: ReadonlySet<Node>) => {
  const place = () => {
    let at: ChildNode = anchor;
    for (const node of [...parent.childNodes]) {
      if (node === anchor || preexisting.has(node) || fromReact(node)) continue;
      if (at.nextSibling !== node) at.after(node);
      at = node as ChildNode;
    }
  };
  const observer = new MutationObserver(place);
  observer.observe(parent, { childList: true });
  place();
  return () => observer.disconnect();
};

export function AnnotationsMount<Props, Encoded, Events, R>({
  view,
  props,
  onEvent,
  layer,
  slots,
}: AnnotationsMountProps<Props, Encoded, Events, R>) {
  const anchor = useRef<HTMLTemplateElement>(null);
  const mounted = useRef<MountedView<Encoded> | null>(null);
  const latest = useRef({ props, onEvent, layer });
  latest.current = { props, onEvent, layer };
  const key = useId();
  const [slotElements, setSlotElements] = useState<ReadonlyMap<string, HTMLElement>>(new Map());

  useLayoutEffect(() => {
    const element = anchor.current?.parentElement ?? null;
    if (anchor.current === null || element === null) return;
    const preexisting = new Set(element.childNodes);
    const hostSlots = Layer.succeed(HostSlots, {
      attach: (name, node) => Effect.sync(() => setSlotElements((current) => new Map(current).set(name, node))),
      detach: (name, node) =>
        Effect.sync(() =>
          setSlotElements((current) => {
            if (current.get(name) !== node) return current;
            const next = new Map(current);
            next.delete(name);
            return next;
          }),
        ),
    });
    const handle = mountView(element, view, latest.current.props, {
      key: `AnnotationsMount${key}`,
      layer: Layer.merge(latest.current.layer, hostSlots) as Layer.Layer<R>,
      onEmit: (event) => latest.current.onEvent?.(event),
      onInvalidProps: (message) => {
        console.error(`AnnotationsMount: the props do not decode: ${message}`);
      },
    });
    mounted.current = handle;
    const stopPlacing = keepAfter(anchor.current, element, preexisting);
    return () => {
      stopPlacing();
      mounted.current = null;
      setSlotElements(new Map());
      void handle.dispose();
    };
  }, [view, key]);

  useLayoutEffect(() => {
    mounted.current?.update(props);
  }, [props]);

  return (
    <>
      <template ref={anchor} data-annotations-mount="" />
      {slots === undefined
        ? null
        : [...slotElements].map(([name, element]) =>
            slots[name] === undefined ? null : createPortal(slots[name], element, name),
          )}
    </>
  );
}
