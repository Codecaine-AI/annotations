/**
 * The browser-check page of src/effect/mounts.browser.test.ts. Bun bundles it
 * after the leak probes, and the test drives it in Chromium through
 * `globalThis.__t`:
 *
 * - an Effect UI host that renders `AnnotationPanel` and
 *   `AnnotationComposerPopover` as children, owns the annotations, and
 *   records every write and event;
 * - an Effect UI host of `TrackTargets`, which reports what it targeted;
 * - a direct Effect UI mount of the panel with a fiber probe.
 */
import { Mount, UiSchema, type Renderer } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Exit, Layer, Metric, Schema, Scope } from "effect";
import { AnnotationComposerPopover } from "./AnnotationComposerPopover";
import { AnnotationPanel } from "./AnnotationPanel";
import { AnnotationHost, AnnotationRow, ComposerHost } from "./domain";
import { HostSlots, TrackTargets, type TrackTargetsOptions } from "./mounts";

const AT = "2026-11-30T12:00:00.000Z";
const row = (id: string, target: string, body: string, intent: string): AnnotationRow => ({
  id,
  targetKey: target,
  targetLabel: `Block ${target}`,
  body,
  intent,
  author: "ford",
  status: "open",
  createdAt: AT,
});
const seed: Array<AnnotationRow> = [
  row("a1", "intro", "Tighten this intro.", "note"),
  row("a2", "summary", "Shorten the summary.", "agent-request"),
];

const calls: Array<string> = [];

// ---- the panel and popover in an Effect UI host ------------------------------

const HostProps = Schema.Struct({
  shown: Schema.Boolean,
  annotations: Schema.Array(AnnotationRow),
  selection: Schema.NullOr(Schema.String),
});
type HostProps = typeof HostProps.Type;
const HostMessage = UiSchema.TaggedEnum({
  RequestedClearSelection: {},
  RequestedFocusTarget: { annotationId: Schema.String },
  RequestedCancel: {},
});
type HostMessage = typeof HostMessage.Type;
const Host = Html.component({ name: "Host", props: HostProps, model: Schema.Null, message: HostMessage, events: HostMessage }).make({
  init: () => null,
  update: {
    RequestedClearSelection: ($) => $.emit(HostMessage.RequestedClearSelection()),
    RequestedFocusTarget: ($, { annotationId }) => $.emit(HostMessage.RequestedFocusTarget({ annotationId })),
    RequestedCancel: ($) => $.emit(HostMessage.RequestedCancel()),
  },
  view: (h) =>
    h.div.children(
      h.props.shown &&
        h.main.style({ display: "grid", gridTemplateColumns: "1fr 420px", gap: "24px" }).children(
          h.section
            .attr("data-testid", "document")
            .style({ position: "relative", width: "600px", height: "500px" })
            .children(
              h.p.attr("id", "intro").style({ marginTop: "100px", height: "40px" }).children("Intro paragraph of the host document."),
              AnnotationComposerPopover(h, {
                props: { hasAnchors: true, anchorsVersion: 1, targetLabel: "Intro paragraph" },
                onEmit: { RequestedCancel: () => HostMessage.RequestedCancel(), RequestedScope: () => HostMessage.RequestedCancel() },
              }),
            ),
          AnnotationPanel(h, {
            props: {
              annotations: h.props.annotations,
              selection: h.props.selection === null ? null : { label: `Block ${h.props.selection}` },
              canFocusTarget: true,
              canRunAgent: true,
              canReply: true,
              emptyState: "Nothing yet.",
            },
            onEmit: {
              RequestedClearSelection: () => HostMessage.RequestedClearSelection(),
              RequestedFocusTarget: ({ annotationId }) => HostMessage.RequestedFocusTarget({ annotationId }),
            },
          }),
        ),
    ),
});

const state: { shown: boolean; annotations: Array<AnnotationRow>; selection: string | null } = {
  shown: false,
  annotations: seed,
  selection: "intro",
};
let hostRoot: Renderer.Root<unknown, never, HostProps> | undefined;
const render = () => hostRoot?.setProps({ ...state });

const pageHost = Layer.mergeAll(
  Layer.succeed(AnnotationHost, {
    addAnnotation: ({ body, intent }) =>
      Effect.sync(() => {
        calls.push(`add:${state.selection}:${intent}:${body}`);
        const next = row(`a${state.annotations.length + 1}`, state.selection ?? "none", body, intent);
        state.annotations = [...state.annotations, next];
        render();
      }),
    resolveAnnotation: (id) =>
      Effect.sync(() => {
        calls.push(`resolve:${id}`);
        state.annotations = state.annotations.map((each) => (each.id === id ? { ...each, status: "resolved" } : each));
        render();
      }),
    runAgent: (id) =>
      Effect.sync(() => {
        calls.push(`run:${id}`);
        return { ok: false as const, detail: "No agent here." };
      }),
    undoPatch: () => Effect.succeed({ ok: true as const }),
    addReply: (id, body) =>
      Effect.sync(() => {
        calls.push(`reply:${id}:${body}`);
        state.annotations = state.annotations.map((each) =>
          each.id === id ? { ...each, replies: [...(each.replies ?? []), { id: `r${id}`, author: "ford", body, createdAt: AT }] } : each,
        );
        render();
      }),
  }),
  Layer.succeed(ComposerHost, {
    submit: ({ body, intent }) => Effect.sync(() => void calls.push(`popover:${intent}:${body}`)),
    anchors: () => {
      const intro = document.getElementById("intro");
      return intro === null ? null : [intro];
    },
  }),
  HostSlots.none,
);

// ---- TrackTargets in an Effect UI host -------------------------------------

const resolveTarget = (element: HTMLElement) => {
  const hit = element.closest<HTMLElement>("[data-block]");
  return hit === null ? null : { elements: [hit], target: hit.dataset["block"], label: `Block ${hit.dataset["block"]}` };
};
const targetingOptions: TrackTargetsOptions = { active: true, resolveTarget, rangeModifier: "meta" };

const TargetsHostMessage = UiSchema.TaggedEnum({
  SelectedTarget: { label: Schema.String },
  SelectedRange: { text: Schema.String },
});
const TargetsHost = Html.component({
  name: "TargetsHost",
  model: Schema.Struct({ reports: Schema.Array(Schema.String) }),
  message: TargetsHostMessage,
}).make({
  init: () => ({ reports: [] }),
  update: {
    SelectedTarget: ($, { label }) => $.evolve({ reports: (reports) => [...reports, `target:${label}`] }),
    SelectedRange: ($, { text }) => $.evolve({ reports: (reports) => [...reports, `range:${text}`] }),
  },
  view: (h, model) =>
    h.div.children(
      h.div
        .attr("data-testid", "targets")
        .style({ position: "relative", width: "500px", padding: "40px" })
        .onMount(
          TrackTargets({ options: targetingOptions }).pipe(
            Mount.map((report) =>
              report._tag === "SelectedTarget"
                ? TargetsHostMessage.SelectedTarget({ label: report.resolved.label })
                : TargetsHostMessage.SelectedRange({ text: report.text }),
            ),
          ),
        )
        .children(
          h.p.attr("data-block", "one").children("First block of text"),
          h.p.attr("data-block", "two").children("Second block of text"),
        ),
      h.output.attr("data-testid", "reports").children(model.reports.join("|")),
    ),
});

// ---- fibers ----------------------------------------------------------------

let started = 0;
let ended = 0;
const fiberMetrics = { recordFiberStart: () => void started++, recordFiberEnd: () => void ended++ };
const memoryHost = Layer.succeed(AnnotationHost, {
  addAnnotation: () => Effect.void,
  resolveAnnotation: () => Effect.void,
  runAgent: () => Effect.succeed({ ok: false as const, detail: "none" }),
  undoPatch: () => Effect.succeed({ ok: true as const }),
  addReply: () => Effect.void,
});

// The page mounts components whose services it provides itself, so their requirements are erased here.
const mountWith = BrowserHost.mountEffect as unknown as (
  component: unknown,
  props: unknown,
  container: Element,
  options: { readonly head: boolean; readonly key: string; readonly onEmit?: (event: HostMessage) => void },
) => Effect.Effect<unknown, never, Scope.Scope>;

/** The host's events, as the page's state. */
const onHostEvent = (event: HostMessage) => {
  switch (event._tag) {
    case "RequestedClearSelection":
      calls.push("clear");
      state.selection = null;
      return render();
    case "RequestedFocusTarget":
      calls.push(`focus:${state.annotations.find((each) => each.id === event.annotationId)?.targetKey}`);
      return;
    case "RequestedCancel":
      calls.push("popover:cancel");
      return;
  }
};

// ---- the page's handle -----------------------------------------------------

/** Installs `globalThis.__t`. The package is side-effect free, so the page calls this itself. */
export function start() {
  const hostNode = document.getElementById("host")!;
  const effectNode = document.getElementById("effect")!;
  let hostScope: Scope.Closeable | undefined;
  let effectScope: Scope.Closeable | undefined;

  (globalThis as unknown as { __t: unknown }).__t = {
    mountHost: async () => {
      hostScope = Scope.makeUnsafe("sequential");
      hostRoot = (await Effect.runPromise(
        Effect.gen(function* () {
          const services = yield* Layer.buildWithScope(pageHost, hostScope!);
          return yield* mountWith(Host, { ...state }, hostNode, { head: false, key: "host", onEmit: onHostEvent }).pipe(Effect.provideContext(services));
        }).pipe(Scope.provide(hostScope)),
      )) as Renderer.Root<unknown, never, HostProps>;
    },
    show: (next: boolean) => {
      state.shown = next;
      if (next) {
        state.annotations = seed;
        state.selection = "intro";
      }
      render();
    },
    calls: () => [...calls],
    mountTargets: async () => {
      effectScope = Scope.makeUnsafe("sequential");
      await Effect.runPromise(
        BrowserHost.mountEffect(TargetsHost, {}, effectNode, { head: false, key: "targets" }).pipe(Scope.provide(effectScope)),
      );
    },
    unmountTargets: async () => {
      await Effect.runPromise(Scope.close(effectScope!, Exit.void));
      effectScope = undefined;
    },
    directCycle: async () => {
      const node = document.createElement("div");
      document.body.append(node);
      const scope = Scope.makeUnsafe("sequential");
      await Effect.runPromise(
        Effect.gen(function* () {
          const services = yield* Layer.buildWithScope(Layer.merge(memoryHost, HostSlots.none), scope);
          yield* mountWith(AnnotationPanel, { annotations: [], selection: { label: "Intro" } }, node, {
            head: false,
            key: "direct",
          }).pipe(Effect.provideContext(services));
        }).pipe(Scope.provide(scope), Effect.provideService(Metric.FiberRuntimeMetrics, fiberMetrics)),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      const drawn = node.querySelectorAll("textarea").length;
      const whileMounted = started - ended;
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await new Promise((resolve) => setTimeout(resolve, 50));
      const result = { drawn, whileMounted, started, live: started - ended, nodes: node.childNodes.length };
      node.remove();
      return result;
    },
  };
}
