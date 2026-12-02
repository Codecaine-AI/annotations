/**
 * The browser-check page of src/effect/mounts.browser.test.ts. Bun bundles it
 * after the leak probes, and the test drives it in Chromium through
 * `globalThis.__t`:
 *
 * - a React 19 host under StrictMode that mounts the React `AnnotationPanel`
 *   and `AnnotationComposerPopover` (the mount entry), owns the annotations,
 *   and records every callback;
 * - an Effect UI host of `TrackTargets`, which reports what it targeted;
 * - a direct Effect UI mount of the panel with a fiber probe.
 */
import { Mount, UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Exit, Layer, Metric, Schema, Scope } from "effect";
import { StrictMode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Annotation } from "../core/index";
import { AnnotationPanel as EffectAnnotationPanel } from "../effect/AnnotationPanel";
import { AnnotationHost } from "../effect/domain";
import { HostSlots, TrackTargets, type TrackTargetsOptions } from "../effect/mounts";
import { AnnotationComposerPopover, AnnotationPanel } from "./index";

type Target = { kind: "block"; id: string };
const AT = "2026-11-30T12:00:00.000Z";
const seed: Array<Annotation<Target>> = [
  { id: "a1", target: { kind: "block", id: "intro" }, body: "Tighten this intro.", intent: "note", author: "ford", status: "open", createdAt: AT },
  { id: "a2", target: { kind: "block", id: "summary" }, body: "Shorten the summary.", intent: "agent-request", author: "ford", status: "open", createdAt: AT },
];

const calls: Array<string> = [];
let show: (next: boolean) => void = () => {};

function Host() {
  const [shown, setShown] = useState(false);
  const [annotations, setAnnotations] = useState(seed);
  const [selection, setSelection] = useState<{ target: Target } | null>({ target: { kind: "block", id: "intro" } });
  const [anchors, setAnchors] = useState<Array<HTMLElement> | null>(null);
  const para = useRef<HTMLParagraphElement>(null);
  show = setShown;
  useEffect(() => setAnchors(shown && para.current ? [para.current] : null), [shown]);
  if (!shown) return null;
  return (
    <main style={{ display: "grid", gridTemplateColumns: "1fr 420px", gap: 24 }}>
      <section data-testid="document" style={{ position: "relative", width: 600, height: 500 }}>
        <p ref={para} style={{ marginTop: 100, height: 40 }}>
          Intro paragraph of the host document.
        </p>
        <AnnotationComposerPopover
          anchorElements={anchors}
          targetLabel="Intro paragraph"
          onSubmit={async ({ body, intent }) => {
            calls.push(`popover:${intent}:${body}`);
          }}
          onCancel={() => calls.push("popover:cancel")}
        />
      </section>
      <AnnotationPanel<Target>
        annotations={annotations}
        selection={selection}
        targetKey={(target) => target.id}
        targetLabel={(target) => `Block ${target.id}`}
        onClearSelection={() => {
          calls.push("clear");
          setSelection(null);
        }}
        onAddAnnotation={async ({ target, body, intent }) => {
          calls.push(`add:${target.id}:${intent}:${body}`);
          setAnnotations((list) => [...list, { id: `a${list.length + 1}`, target, body, intent, author: "ford", status: "open", createdAt: AT }]);
        }}
        onResolveAnnotation={async (id) => {
          calls.push(`resolve:${id}`);
          setAnnotations((list) => list.map((a) => (a.id === id ? { ...a, status: "resolved" } : a)));
        }}
        onFocusTarget={(target) => calls.push(`focus:${target.id}`)}
        onRunAgent={async (id) => {
          calls.push(`run:${id}`);
          return { ok: false, detail: "No agent here." };
        }}
        onAddReply={async (id, body) => {
          calls.push(`reply:${id}:${body}`);
          setAnnotations((list) =>
            list.map((a) => (a.id === id ? { ...a, replies: [...(a.replies ?? []), { id: `r${id}`, author: "ford", body, createdAt: AT }] } : a)),
          );
        }}
        emptyState={<em>Nothing yet.</em>}
      />
    </main>
  );
}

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

// ---- the page's handle -----------------------------------------------------

/** Installs `globalThis.__t`. The package is side-effect free, so the page calls this itself. */
export function start() {
const reactNode = document.getElementById("react")!;
let reactRoot: Root | undefined;
const effectNode = document.getElementById("effect")!;
let effectScope: Scope.Closeable | undefined;

(globalThis as unknown as { __t: unknown }).__t = {
  mountReact: () => {
    reactRoot ??= createRoot(reactNode);
    flushSync(() =>
      reactRoot!.render(
        <StrictMode>
          <Host />
        </StrictMode>,
      ),
    );
  },
  show: (next: boolean) => flushSync(() => show(next)),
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
    const panel = EffectAnnotationPanel.pipe((component) => component);
    await Effect.runPromise(
      Effect.gen(function* () {
        const services = yield* Layer.buildWithScope(Layer.merge(memoryHost, HostSlots.none), scope);
        yield* (BrowserHost.mountEffect as unknown as (
          component: unknown,
          props: unknown,
          container: Element,
          options: { readonly head: boolean; readonly key: string },
        ) => Effect.Effect<unknown, never, Scope.Scope>)(
          panel,
          { annotations: [], selection: { label: "Intro" } },
          node,
          { head: false, key: "direct" },
        ).pipe(Effect.provideContext(services));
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
