/**
 * Anchored annotation composer — a popover that sits next to the pinned
 * target (the elements the host just clicked) instead of living in a side
 * panel. It renders inside the same `position: relative` container as the
 * targeting overlays, and `PlaceComposer` measures the anchors' union rect
 * relative to its positioned ancestor.
 *
 * Positioning: below the anchor rect (rect.bottom + gap), clamped inside the
 * container horizontally, flipped above when there is no room below.
 *
 * The host's side is `ComposerHost`: the anchors, and the write that files
 * the note. Each new anchor set comes with a new `anchorsVersion`.
 */
import { Command, Component, Mount, UiSchema, View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { ComposerHost, IntentOption } from "./domain";
import { Icon } from "./icons";
import { ComposerPosition, FocusField, PlaceComposer } from "./mounts";
import { Button, cn, Textarea } from "./primitives";

const DEFAULT_INTENT_OPTIONS: ReadonlyArray<IntentOption> = [
  { value: "agent-request", label: "Agent request", hint: "Ask an agent to act on this." },
];

/**
 * One entry in the composer's scope breadcrumb — an ancestor of the pinned
 * target the user can widen the annotation to (bullet → whole list →
 * section).
 */
export const ComposerScope = Schema.Struct({ key: Schema.String, label: Schema.String });
export type ComposerScope = typeof ComposerScope.Type;

export const AnnotationComposerPopoverProps = Schema.Struct({
  /** False while the host has no anchors: the popover renders nothing. */
  hasAnchors: Schema.Boolean,
  /** Bumped by the host for each new anchor set, so the popover measures again. */
  anchorsVersion: Schema.Number,
  /** Label of what's being annotated, shown in the popover header. */
  targetLabel: Schema.String,
  /**
   * Single fixed intent (no picker) OR multiple options (picker shown) —
   * same option shape as the panel. Default: single "agent-request".
   */
  intentOptions: Schema.optionalKey(Schema.Array(IntentOption)),
  isSubmitting: Schema.optionalKey(Schema.Boolean),
  placeholder: Schema.optionalKey(Schema.String),
  /**
   * Ancestor chain of the pinned target, ordered leaf-first (e.g. list item →
   * bullet list → section). With 2+ entries the header renders a clickable
   * breadcrumb instead of the plain `targetLabel`.
   */
  scopes: Schema.optionalKey(Schema.Array(ComposerScope)),
  /** Key of the currently-active scope segment (highlighted, `aria-pressed`). */
  activeScopeKey: Schema.optionalKey(Schema.String),
});
export type AnnotationComposerPopoverProps = typeof AnnotationComposerPopoverProps.Type;

const AnnotationComposerPopoverModel = Schema.Struct({
  body: Schema.String,
  intent: Schema.String,
  error: Schema.NullOr(Schema.String),
  /** Where `PlaceComposer` last put the popover, or null before it measured. */
  position: Schema.NullOr(ComposerPosition),
});

export const AnnotationComposerPopoverMessage = UiSchema.TaggedEnum({
  ClickedCancel: {},
  ClickedIntent: { value: Schema.String },
  ClickedScope: { key: Schema.String },
  UpdatedBody: { body: Schema.String },
  /** The Annotate button, or Cmd/Ctrl+Enter in the field. */
  RequestedSubmit: {},
  SucceededSubmitComposer: {},
  FailedSubmitComposer: { reason: Schema.String },
  CompletedPlaceComposer: { position: ComposerPosition },
});
export type AnnotationComposerPopoverMessage = typeof AnnotationComposerPopoverMessage.Type;

export const AnnotationComposerPopoverEvents = UiSchema.TaggedEnum({
  RequestedCancel: {},
  /**
   * A scope segment was clicked. The HOST re-anchors/re-targets (its ring
   * moves through its own selected-ring update); the popover only reports.
   */
  RequestedScope: { key: Schema.String },
});
export type AnnotationComposerPopoverEvents = typeof AnnotationComposerPopoverEvents.Type;

const Message = AnnotationComposerPopoverMessage;
const Events = AnnotationComposerPopoverEvents;

export class SubmitComposer extends Command.Service<SubmitComposer>()("annotations/SubmitComposer", {
  args: { body: Schema.String, intent: Schema.String },
  success: AnnotationComposerPopoverMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* ComposerHost;
      return ({ body, intent }) =>
        host.submit({ body, intent }).pipe(
          Effect.match({
            onSuccess: () => Message.SucceededSubmitComposer(),
            onFailure: (error) => Message.FailedSubmitComposer({ reason: error.text("Failed to add annotation.") }),
          }),
        );
    }),
  );
}

const intentOptionsOf = (props: AnnotationComposerPopoverProps) => props.intentOptions ?? DEFAULT_INTENT_OPTIONS;
const defaultIntentOf = (props: AnnotationComposerPopoverProps) => intentOptionsOf(props)[0]?.value ?? "agent-request";

const AnnotationComposerPopoverDef = Html.component({
  name: "AnnotationComposerPopover",
  props: AnnotationComposerPopoverProps,
  model: AnnotationComposerPopoverModel,
  message: AnnotationComposerPopoverMessage,
  events: AnnotationComposerPopoverEvents,
});

const popoverView = AnnotationComposerPopoverDef.view((h, model) => {
  const props = h.props;
  if (!props.hasAnchors) return View.text("");
  const intentOptions = intentOptionsOf(props);
  const scopes = props.scopes ?? [];
  const showScopes = scopes.length >= 2;
  const position = model.position;
  return h.div
      .attr("data-annotation-ui", "composer-popover")
      .attr("data-annotation-composer", "")
      .attr("data-annotation-composer-placement", position?.placement ?? "below")
      .class(
        "absolute z-40 flex w-[360px] max-w-[90%] flex-col gap-2 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-lg",
      )
      .style({ top: `${position?.top ?? 0}px`, left: `${position?.left ?? 0}px` })
      .onMount(
        PlaceComposer({ anchorsVersion: props.anchorsVersion }).pipe(
          Mount.map((placed) => Message.CompletedPlaceComposer({ position: placed })),
        ),
      )
      .children(
        h.div.attr("data-annotation-composer-header", "").class("flex items-center justify-between gap-2").children(
          showScopes
            ? h.div.attr("data-annotation-scopes", "").class("flex min-w-0 flex-wrap items-center gap-0.5").children(
                scopes.map((scope, index) =>
                  h.span.key(scope.key).class("flex items-center gap-0.5").children(
                    index > 0 && h.span.attr("aria-hidden", "true").children("›"),
                    h.button
                      .attr("type", "button")
                      .attr("data-annotation-scope", scope.key)
                      .attr("aria-pressed", scope.key === props.activeScopeKey ? "true" : "false")
                      .on("click", Message.ClickedScope({ key: scope.key }))
                      .class(
                        cn(
                          "rounded-sm px-0.5 text-xs font-medium",
                          scope.key === props.activeScopeKey ? "text-primary" : "text-muted-foreground hover:text-foreground",
                        ),
                      )
                      .children(scope.label),
                  ),
                ),
              )
            : h.span
                .attr("data-annotation-composer-label", "")
                .class("overflow-hidden text-ellipsis whitespace-nowrap text-xs font-medium text-muted-foreground")
                .children(props.targetLabel),
          Button(h, { variant: "ghost", size: "xs" })
            .attr("aria-label", "Cancel")
            .on("click", Message.ClickedCancel())
            .children(Icon(h, "X", "h-3.5 w-3.5")),
        ),
        intentOptions.length > 1 &&
          h.div.class("flex gap-1").children(
            intentOptions.map((option) =>
              h.button
                .key(option.value)
                .attr("type", "button")
                .attr("data-annotation-composer-intent", option.value)
                .attr("aria-pressed", model.intent === option.value ? "true" : "false")
                .attr("title", option.hint)
                .on("click", Message.ClickedIntent({ value: option.value }))
                .class(
                  cn(
                    "flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                    model.intent === option.value
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:bg-muted/50",
                  ),
                )
                .children(option.value === "agent-request" && Icon(h, "Sparkles", "h-3 w-3"), option.label),
            ),
          ),
        Textarea(h, "min-h-20 resize-none text-sm")
          .attr("rows", "3")
          .attr(
            "placeholder",
            props.placeholder ??
              (model.intent === "agent-request" ? "Describe what you want an agent to do..." : "Add an annotation..."),
          )
          .value(model.body)
          .on("input", ({ value }) => Message.UpdatedBody({ body: value }))
          .on(
            "keydown",
            ({ key, meta, ctrl }) =>
              (meta || ctrl) && key === "Enter" ? Message.RequestedSubmit() : undefined,
            { preventDefault: true },
          )
          .onMount(FocusField().pipe(Mount.map(() => Component.noop))),
        model.error !== null &&
          h.div.attr("data-annotation-composer-error", "").class("text-xs text-destructive").children(model.error),
        h.div.attr("data-annotation-composer-footer", "").class("flex justify-end").children(
          Button(h, { size: "sm" })
            .disabled(model.body.trim().length === 0 || props.isSubmitting === true)
            .on("click", Message.RequestedSubmit())
            .children(Icon(h, "MessageSquarePlus", "h-3.5 w-3.5"), props.isSubmitting ? "Posting..." : "Annotate"),
        ),
      );
});

export const AnnotationComposerPopoverNoDeps = AnnotationComposerPopoverDef.make({
  init: ($) => $.set({ body: "", intent: defaultIntentOf($.props), error: null, position: null }),
  update: {
    ClickedCancel: ($) => $.emit(Events.RequestedCancel()),
    ClickedIntent: ($, { value }) => $.evolve({ intent: value }),
    ClickedScope: ($, { key }) => $.emit(Events.RequestedScope({ key })),
    UpdatedBody: ($, { body }) => $.evolve({ body }),
    RequestedSubmit: ($) => {
      const body = $.model.body.trim();
      // The host's isSubmitting holds every submit, the keyboard's included.
      if (body.length === 0 || $.props.isSubmitting === true) return $.model;
      return $.evolve({ error: null }).run(SubmitComposer.make({ body, intent: $.model.intent }));
    },
    SucceededSubmitComposer: ($) => $.evolve({ body: "", intent: defaultIntentOf($.props) }),
    FailedSubmitComposer: ($, { reason }) => $.evolve({ error: reason }),
    CompletedPlaceComposer: ($, { position }) => $.evolve({ position }),
  },
  view: popoverView,
});

/** The popover with its Command. The host provides `ComposerHost`. */
export const AnnotationComposerPopover = AnnotationComposerPopoverNoDeps.pipe(Component.provide(SubmitComposer.layer));
