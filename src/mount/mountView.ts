/**
 * The mount entry's Effect side, with no React: it mounts one Effect UI view
 * of the annotations package into a host element for a React host (src/react). Props
 * arrive Schema-encoded and are decoded at this boundary. The view's events go
 * to `onEmit`. Services the view needs from the host (its Promise callbacks
 * as Effect services) come in as a Layer. `dispose` closes the mount's Scope:
 * that unmounts the tree, interrupts its Commands and Subscriptions and
 * removes its listeners.
 *
 * Wave 5 deletes this module with src/react when the last React host flips.
 */
import type { Component, Renderer } from "@effect/ui";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Exit, Fiber, Layer, Metric, Schema, Scope } from "effect";

/** One view a React host can mount: the component and the Schema of its props as host data. */
export interface MountableView<Props, Encoded, Events, R> {
  readonly component: Component.Members<string, Props, any, any, Events, R, any, any>;
  readonly props: Schema.Codec<Props, Encoded>;
}

export interface MountViewOptions<Events, R> {
  readonly onEmit: (event: Events) => void;
  /** Host data that does not decode: the props stay as they were. */
  readonly onInvalidProps: (message: string) => void;
  /** The services the view needs from its host. */
  readonly layer: Layer.Layer<R>;
  /** A distinct key for each mount of one view in a document. */
  readonly key?: string | undefined;
  /** A test's fiber counter. */
  readonly fiberMetrics?: Metric.FiberRuntimeMetricsService | undefined;
}

export interface MountedView<Encoded> {
  /** New host props. They replace the old ones without a remount. */
  readonly update: (props: Encoded) => void;
  /** Unmounts the view. Resolves when every finalizer has run. */
  readonly dispose: () => Promise<void>;
}

export const mountView = <Props, Encoded, Events, R>(
  container: Element,
  view: MountableView<Props, Encoded, Events, R>,
  initial: Encoded,
  options: MountViewOptions<Events, R>,
): MountedView<Encoded> => {
  const decode = Schema.decodeUnknownExit(view.props);
  const decoded = (encoded: Encoded): Props | undefined => {
    const exit = decode(encoded);
    if (Exit.isSuccess(exit)) return exit.value;
    options.onInvalidProps(String(exit.cause));
    return undefined;
  };

  let latest = decoded(initial);
  let setProps: ((props: Props) => void) | undefined;
  let disposed = false;
  const scope = Scope.makeUnsafe("sequential");

  // The view's requirements are R. The host's Layer provides them: it is built once, in the mount's Scope.
  const mountEffect = BrowserHost.mountEffect as unknown as (
    component: unknown,
    props: Props,
    container: Element,
    options: { readonly head: boolean; readonly key: string | undefined; readonly onEmit: (event: Events) => void },
  ) => Effect.Effect<Renderer.Root<unknown, unknown, Props>, never, R | Scope.Scope>;

  const start = Effect.gen(function* () {
    if (latest === undefined) return;
    const services = yield* Layer.buildWithScope(options.layer, scope);
    const root = yield* mountEffect(view.component, latest, container, {
      head: false,
      key: options.key,
      onEmit: options.onEmit,
    }).pipe(Effect.provideContext(services));
    setProps = (props) => root.setProps(props);
  }).pipe(Scope.provide(scope));

  const fiber = Effect.runFork(
    options.fiberMetrics === undefined ? start : Effect.provideService(start, Metric.FiberRuntimeMetrics, options.fiberMetrics),
  );

  return {
    update: (encoded) => {
      const next = decoded(encoded);
      if (next === undefined || disposed) return;
      latest = next;
      setProps?.(next);
    },
    dispose: () => {
      if (disposed) return Promise.resolve();
      disposed = true;
      setProps = undefined;
      return new Promise<void>((resolve) => {
        Effect.runFork(Effect.andThen(Fiber.interrupt(fiber), Scope.close(scope, Exit.void))).addObserver(() => resolve());
      });
    },
  };
};
