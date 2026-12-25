/**
 * Generic annotation panel — composer + grouped annotation list over a host's
 * annotations. Target-agnostic: each row carries its target's grouping key
 * (also the `data-plannotator-target` attribute value) and label, and the
 * host's dangling reason, so the panel never inspects targets itself.
 *
 * Dangling targets (host says the target no longer resolves) never crash —
 * such annotations render a clearly-marked inert state instead of throwing
 * or silently disappearing.
 *
 * The writes go to the host through `AnnotationHost`. The panel keeps the
 * composer draft, the reply composer, and each annotation's agent run and
 * undo state.
 *
 * DOM contract: the `data-plannotator*` attributes and visible strings are a
 * compat surface inherited from the docs-system Plannotator; hosts (and their
 * tests) select on them.
 */
import { placeAttrs } from "@codecaine-ai/design-system/place";
import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AnnotationHost, AnnotationRow, IntentOption } from "./domain";
import { Icon } from "./icons";
import { HostSlot } from "./mounts";
import { Badge, Button, cn, Textarea } from "./primitives";

export const DEFAULT_INTENT_OPTIONS: ReadonlyArray<IntentOption> = [
  { value: "note", label: "Note", hint: "Just a note — no action requested." },
  { value: "agent-request", label: "Agent request", hint: "Ask an agent to act on this." },
];

const DEFAULT_EMPTY_STATE = "No annotations yet. Select a block or canvas object to start one.";

export const AnnotationPanelProps = Schema.Struct({
  /** All annotations for the current document (raw, unfiltered by status). */
  annotations: Schema.Array(AnnotationRow),
  /** The pending selection, by its label, or null. The composer files against it. */
  selection: Schema.NullOr(Schema.Struct({ label: Schema.String })),
  /**
   * Composer intent choices. Defaults to the note / agent-request pair; the
   * first option is the initial (and post-submit reset) intent.
   */
  intentOptions: Schema.optionalKey(Schema.Array(IntentOption)),
  /** Group labels ask the host to focus their target. */
  canFocusTarget: Schema.optionalKey(Schema.Boolean),
  /** The host can run an agent: open agent requests get a Run agent button. */
  canRunAgent: Schema.optionalKey(Schema.Boolean),
  /** The host can undo an agent patch: agent runs get an Undo button. */
  canUndoPatch: Schema.optionalKey(Schema.Boolean),
  /** The host takes replies: every open annotation gets a Reply affordance. */
  canReply: Schema.optionalKey(Schema.Boolean),
  isSubmitting: Schema.optionalKey(Schema.Boolean),
  className: Schema.optionalKey(Schema.String),
  /**
   * Render the inline composer for the pending selection. Default true. Hosts
   * using the anchored composer popover instead pass false.
   */
  showComposer: Schema.optionalKey(Schema.Boolean),
  /** Empty-list text. Defaults to the standard "No annotations yet" copy. */
  emptyState: Schema.optionalKey(Schema.String),
  /** A React host draws its own empty-list content in the "emptyState" host slot. */
  emptyStateSlot: Schema.optionalKey(Schema.Boolean),
});
export type AnnotationPanelProps = typeof AnnotationPanelProps.Type;

const AnnotationPanelModel = Schema.Struct({
  body: Schema.String,
  intent: Schema.String,
  /** Last submit error. Cleared on the next submit attempt. */
  error: Schema.NullOr(Schema.String),
  /** In-flight agent runs and undos, counted by annotation id. */
  running: Schema.Record(Schema.String, Schema.Number),
  undoing: Schema.Record(Schema.String, Schema.Number),
  /** The patch of the last undo, by annotation id. A later agent run brings a new patch. */
  undoPatchIds: Schema.Record(Schema.String, Schema.String),
  /** Annotation ids whose `undoPatchIds` patch was undone while the panel lived. */
  undone: Schema.Array(Schema.String),
  agentErrors: Schema.Record(Schema.String, Schema.String),
  /** The annotation whose reply composer is open: one at a time. */
  replyingId: Schema.NullOr(Schema.String),
  replyBody: Schema.String,
  replyError: Schema.NullOr(Schema.String),
  /** Annotation ids with a reply write in flight. */
  pendingReplies: Schema.Array(Schema.String),
  /** Bumped each time a reply composer opens or closes, so a late result knows its draft is gone. */
  replySession: Schema.Number,
});
type AnnotationPanelModel = typeof AnnotationPanelModel.Type;

export const AnnotationPanelMessage = UiSchema.TaggedEnum({
  ClickedCancelComposer: {},
  ClickedIntent: { value: Schema.String },
  UpdatedBody: { body: Schema.String },
  /** The Post button, or Cmd/Ctrl+Enter in the composer. */
  RequestedSubmit: {},
  SucceededAddAnnotation: {},
  FailedAddAnnotation: { reason: Schema.String },
  ClickedTarget: { annotationId: Schema.String },
  ClickedResolve: { annotationId: Schema.String },
  ClickedRunAgent: { annotationId: Schema.String },
  SucceededRunAgent: { annotationId: Schema.String },
  FailedRunAgent: { annotationId: Schema.String, reason: Schema.String },
  ClickedUndo: {
    annotationId: Schema.String,
    patchId: Schema.String,
    changedIds: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  SucceededUndoPatch: { annotationId: Schema.String },
  FailedUndoPatch: { annotationId: Schema.String, reason: Schema.String },
  ClickedReply: { annotationId: Schema.String },
  UpdatedReplyBody: { body: Schema.String },
  ClickedCancelReply: {},
  /** The Reply button, or Cmd/Ctrl+Enter in the reply field. */
  RequestedSubmitReply: { annotationId: Schema.String },
  SucceededAddReply: { annotationId: Schema.String, session: Schema.Number },
  FailedAddReply: { annotationId: Schema.String, session: Schema.Number, reason: Schema.String },
});
export type AnnotationPanelMessage = typeof AnnotationPanelMessage.Type;

export const AnnotationPanelEvents = UiSchema.TaggedEnum({
  /** Clear the pending selection: the composer was cancelled, or its annotation was filed. */
  RequestedClearSelection: {},
  /** Focus the target of the group the annotation heads. */
  RequestedFocusTarget: { annotationId: Schema.String },
});
export type AnnotationPanelEvents = typeof AnnotationPanelEvents.Type;

const Message = AnnotationPanelMessage;
const Events = AnnotationPanelEvents;

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

export class AddAnnotation extends Command.Service<AddAnnotation>()("annotations/AddAnnotation", {
  args: { body: Schema.String, intent: Schema.String },
  success: AnnotationPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AnnotationHost;
      return ({ body, intent }) =>
        host.addAnnotation({ body, intent }).pipe(
          Effect.match({
            onSuccess: () => Message.SucceededAddAnnotation(),
            onFailure: (error) => Message.FailedAddAnnotation({ reason: error.text("Failed to add annotation.") }),
          }),
        );
    }),
  );
}

export class ResolveAnnotation extends Command.Service<ResolveAnnotation>()("annotations/ResolveAnnotation", {
  args: { annotationId: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AnnotationHost;
      // The panel shows no resolve error: a failed write is logged, as the React panel's rejection was.
      return ({ annotationId }) =>
        host.resolveAnnotation(annotationId).pipe(Effect.catch((error) => Effect.logError("Resolve failed", error.cause)));
    }),
  );
}

export class RunAgent extends Command.Service<RunAgent>()("annotations/RunAgent", {
  args: { annotationId: Schema.String },
  success: AnnotationPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AnnotationHost;
      return ({ annotationId }) =>
        host.runAgent(annotationId).pipe(
          Effect.match({
            onSuccess: (result) =>
              result.ok
                ? Message.SucceededRunAgent({ annotationId })
                : Message.FailedRunAgent({ annotationId, reason: result.detail }),
            onFailure: (error) => Message.FailedRunAgent({ annotationId, reason: error.text("Failed to run agent.") }),
          }),
        );
    }),
  );
}

export class UndoPatch extends Command.Service<UndoPatch>()("annotations/UndoPatch", {
  args: { annotationId: Schema.String, patchId: Schema.String, changedIds: Schema.optionalKey(Schema.Array(Schema.String)) },
  success: AnnotationPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AnnotationHost;
      return ({ annotationId, patchId, changedIds }) =>
        host.undoPatch(patchId, changedIds).pipe(
          Effect.match({
            onSuccess: (result) =>
              result.ok
                ? Message.SucceededUndoPatch({ annotationId })
                : Message.FailedUndoPatch({ annotationId, reason: result.detail }),
            onFailure: (error) => Message.FailedUndoPatch({ annotationId, reason: error.text("Failed to undo patch.") }),
          }),
        );
    }),
  );
}

export class AddReply extends Command.Service<AddReply>()("annotations/AddReply", {
  args: { annotationId: Schema.String, body: Schema.String, session: Schema.Number },
  success: AnnotationPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AnnotationHost;
      return ({ annotationId, body, session }) =>
        host.addReply(annotationId, body).pipe(
          Effect.match({
            onSuccess: () => Message.SucceededAddReply({ annotationId, session }),
            onFailure: (error) =>
              Message.FailedAddReply({ annotationId, session, reason: error.text("Failed to add reply.") }),
          }),
        );
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const intentOptionsOf = (props: AnnotationPanelProps) => props.intentOptions ?? DEFAULT_INTENT_OPTIONS;
const defaultIntentOf = (props: AnnotationPanelProps) => intentOptionsOf(props)[0]?.value ?? "note";

const bump = (counts: Readonly<Record<string, number>>, id: string, delta: 1 | -1) => {
  const count = (counts[id] ?? 0) + delta;
  const next = { ...counts };
  if (count > 0) next[id] = count;
  else delete next[id];
  return next;
};

const withoutKey = (record: Readonly<Record<string, string>>, key: string) => {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
};

const withoutId = (ids: ReadonlyArray<string>, id: string) => ids.filter((each) => each !== id);

/** Groups annotations by target key, in first-appearance order. */
const groupByTarget = (annotations: ReadonlyArray<AnnotationRow>) => {
  const groups = new Map<string, Array<AnnotationRow>>();
  for (const annotation of annotations) {
    const existing = groups.get(annotation.targetKey);
    if (existing) existing.push(annotation);
    else groups.set(annotation.targetKey, [annotation]);
  }
  return groups;
};

const closedReply = (model: AnnotationPanelModel) =>
  ({ replyingId: null, replyBody: "", replyError: null, replySession: model.replySession + 1 }) as const;

const ReplyField = Html.ref("ReplyField", "textarea");

const INTENT_CLASS = "flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors";
const INTENT_ON = "border-primary bg-primary/10 text-primary";
const INTENT_OFF = "border-border text-muted-foreground hover:bg-muted/50";

/* ------------------------------------------------------------------ */
/* The component                                                       */
/* ------------------------------------------------------------------ */

const AnnotationPanelDef = Html.component({
  name: "AnnotationPanel",
  props: AnnotationPanelProps,
  model: AnnotationPanelModel,
  message: AnnotationPanelMessage,
  events: AnnotationPanelEvents,
});

const panelView = AnnotationPanelDef.view((h, model) => {
  const props = h.props;
  const intentOptions = intentOptionsOf(props);
  const groups = groupByTarget(props.annotations);
  const replySubmitting = model.replyingId !== null && model.pendingReplies.includes(model.replyingId);

  const Composer = (selection: { readonly label: string }) =>
    h.div
      .class("flex flex-col gap-2 rounded-md border bg-popover p-3 shadow-sm")
      .attr("data-plannotator", "composer")
      .children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.span.class("text-xs font-medium text-muted-foreground").children(`Annotating: ${selection.label}`),
          Button(h, { variant: "ghost", size: "xs" }).on("click", Message.ClickedCancelComposer()).children("Cancel"),
        ),
        intentOptions.length > 1 &&
          h.div.class("flex gap-1").children(
            intentOptions.map((option) =>
              h.button
                .key(option.value)
                .attr("type", "button")
                .attr("data-plannotator-intent", option.value)
                .attr("aria-pressed", model.intent === option.value ? "true" : "false")
                .attr("title", option.hint)
                .on("click", Message.ClickedIntent({ value: option.value }))
                .class(cn(INTENT_CLASS, model.intent === option.value ? INTENT_ON : INTENT_OFF))
                .children(option.value === "agent-request" && Icon(h, "Sparkles", "h-3 w-3"), option.label),
            ),
          ),
        Textarea(h, "min-h-20 resize-none text-sm")
          .attr("rows", "3")
          .attr(
            "placeholder",
            model.intent === "agent-request" ? "Describe what you want an agent to do..." : "Add an annotation...",
          )
          .value(model.body)
          .on("input", ({ value }) => Message.UpdatedBody({ body: value }))
          .on(
            "keydown",
            ({ key, meta, ctrl }) =>
              (meta || ctrl) && key === "Enter" ? Message.RequestedSubmit() : undefined,
            { preventDefault: true },
          ),
        model.error !== null && h.div.class("text-xs text-destructive").children(model.error),
        h.div.class("flex justify-end").children(
          Button(h, { size: "sm" })
            .disabled(model.body.trim().length === 0 || props.isSubmitting === true)
            .on("click", Message.RequestedSubmit())
            .children(
              Icon(h, "MessageSquarePlus", "h-3.5 w-3.5"),
              props.isSubmitting ? "Posting..." : "Post annotation",
            ),
        ),
      );

  const Reply = (reply: NonNullable<AnnotationRow["replies"]>[number]) =>
    h.div
      .key(reply.id)
      .class("flex flex-col gap-0.5 rounded-sm bg-muted/20 p-1.5")
      .attr("data-annotation-reply-id", reply.id)
      .children(
        h.div.class("flex items-center gap-1.5 text-[11px] text-muted-foreground").children(
          h.span.class("font-medium text-foreground").children(reply.author),
          h.span(new Date(reply.createdAt).toLocaleString()),
        ),
        h.p.class("whitespace-pre-wrap text-xs").children(reply.body),
      );

  const ReplyComposer = (annotationId: string) =>
    h.div.class("flex flex-col gap-1").attr("data-plannotator-reply-composer", "").children(
      Textarea(h, "min-h-12 resize-none text-xs")
        .ref(ReplyField)
        .attr("rows", "2")
        .attr("placeholder", "Reply...")
        .value(model.replyBody)
        .on("input", ({ value }) => Message.UpdatedReplyBody({ body: value }))
        .on(
          "keydown",
          ({ key, meta, ctrl }) =>
            (meta || ctrl) && key === "Enter" ? Message.RequestedSubmitReply({ annotationId }) : undefined,
          { preventDefault: true },
        ),
      model.replyError !== null &&
        h.div.class("text-xs text-destructive").attr("data-plannotator-reply-error", "").children(model.replyError),
      h.div.class("flex justify-end gap-1").children(
        Button(h, { variant: "ghost", size: "xs" }).on("click", Message.ClickedCancelReply()).children("Cancel"),
        Button(h, { size: "xs" })
          .attr("data-plannotator-reply-submit", "")
          .disabled(model.replyBody.trim().length === 0 || replySubmitting)
          .on("click", Message.RequestedSubmitReply({ annotationId }))
          .children(replySubmitting ? "Replying..." : "Reply"),
      ),
    );

  const Row = (annotation: AnnotationRow) => {
    const open = annotation.status === "open";
    const agentRun = annotation.agentRun;
    const running = (model.running[annotation.id] ?? 0) > 0;
    const undoing = (model.undoing[annotation.id] ?? 0) > 0;
    const undone = model.undone.includes(annotation.id) && model.undoPatchIds[annotation.id] === agentRun?.patchId;
    const agentError = model.agentErrors[annotation.id];
    return h.div
      .key(annotation.id)
      .attrs(placeAttrs("annotation", annotation.id))
      .class("flex flex-col gap-1 rounded-sm border bg-muted/20 p-2")
      .attr("data-plannotator-annotation-id", annotation.id)
      .attr("data-plannotator-annotation-status", annotation.status)
      .children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.div.class("flex items-center gap-1.5 text-xs text-muted-foreground").children(
            h.span.class("font-medium text-foreground").children(annotation.author),
            annotation.intent === "agent-request" &&
              Badge(h, { variant: "outline", className: "gap-1" }).children(
                Icon(h, "Sparkles", "h-3 w-3"),
                "Agent request",
              ),
            h.span(new Date(annotation.createdAt).toLocaleString()),
          ),
          open &&
            Button(h, { variant: "ghost", size: "xs" })
              .on("click", Message.ClickedResolve({ annotationId: annotation.id }))
              .children(Icon(h, "Check", "h-3.5 w-3.5"), "Resolve"),
          annotation.status === "resolved" &&
            Badge(h, { variant: "secondary", className: "gap-1" }).children(Icon(h, "Check", "h-3 w-3"), "Resolved"),
          annotation.intent === "agent-request" &&
            open &&
            agentRun === undefined &&
            props.canRunAgent === true &&
            Button(h, { variant: "ghost", size: "xs" })
              .disabled(running)
              .on("click", Message.ClickedRunAgent({ annotationId: annotation.id }))
              .children(Icon(h, "Sparkles", "h-3.5 w-3.5"), running ? "Running..." : "Run agent"),
        ),
        h.p.class("whitespace-pre-wrap text-sm").children(annotation.body),
        agentRun !== undefined &&
          h.div.class("flex items-center justify-between gap-2").children(
            h.div.class("text-xs text-muted-foreground").children(`Agent run: ${agentRun.summary}`),
            props.canUndoPatch === true &&
              Button(h, { variant: "ghost", size: "xs" })
                .disabled(undoing || undone)
                .on(
                  "click",
                  Message.ClickedUndo({
                    annotationId: annotation.id,
                    patchId: agentRun.patchId,
                    ...(agentRun.changedIds === undefined ? {} : { changedIds: agentRun.changedIds }),
                  }),
                )
                .children(undone ? "Undone" : undoing ? "Undoing..." : "Undo"),
          ),
        agentError !== undefined &&
          h.div.class("text-xs text-destructive").attr("data-plannotator-agent-error", "").children(agentError),
        annotation.replies !== undefined &&
          annotation.replies.length > 0 &&
          h.div
            .class("mt-1 flex flex-col gap-1.5 border-l-2 border-border pl-2")
            .style({ marginLeft: "4px", paddingLeft: "8px", borderLeft: "2px solid rgba(128, 128, 128, 0.25)" })
            .attr("data-plannotator-replies", "")
            .children(annotation.replies.map(Reply)),
        props.canReply === true &&
          open &&
          (model.replyingId === annotation.id
            ? ReplyComposer(annotation.id)
            : h.div.class("flex justify-start").children(
                Button(h, { variant: "ghost", size: "xs" })
                  .attr("data-plannotator-reply-open", "")
                  .on("click", Message.ClickedReply({ annotationId: annotation.id }))
                  .children("Reply"),
              )),
      );
  };

  const Group = (key: string, group: ReadonlyArray<AnnotationRow>) => {
    const first = group[0]!;
    const openCount = group.filter((annotation) => annotation.status === "open").length;
    const dangling = group.find((annotation) => annotation.danglingReason !== undefined);
    return h.div
      .key(key)
      .class("flex flex-col gap-2 rounded-md border p-3")
      .attr("data-plannotator-target", key)
      .children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.button
            .attr("type", "button")
            .class("text-left text-xs font-medium text-muted-foreground hover:text-foreground")
            .disabled(props.canFocusTarget !== true || dangling !== undefined)
            .on("click", Message.ClickedTarget({ annotationId: first.id }))
            .children(first.targetLabel),
          h.div.class("flex items-center gap-1").children(
            dangling !== undefined &&
              Badge(h, { variant: "destructive", className: "gap-1" }).children(
                Icon(h, "TriangleAlert", "h-3 w-3"),
                "Target removed",
              ),
            openCount > 0 && Badge(h, { variant: "secondary" }).children(`${openCount} open`),
          ),
        ),
        dangling !== undefined &&
          h.div
            .class("text-xs text-muted-foreground")
            .attr("data-plannotator-dangling-reason", "")
            .children(dangling.danglingReason),
        h.div.class("flex flex-col gap-2").children(group.map(Row)),
      );
  };

  const showComposer = props.showComposer !== false;
  return h.div
    .class(cn("flex flex-col gap-4", props.className))
    .attr("data-plannotator", "root")
    .children(
      showComposer && props.selection !== null && Composer(props.selection),
      h.div.class("flex flex-col gap-3").attr("data-plannotator", "list").children(
        groups.size === 0 &&
          (props.emptyStateSlot === true
            ? h.div.class("text-sm text-muted-foreground").onMount(HostSlot({ name: "emptyState" }).pipe(Mount.map(() => Component.noop)))
            : h.div.class("text-sm text-muted-foreground").children(props.emptyState ?? DEFAULT_EMPTY_STATE)),
        Array.from(groups.entries()).map(([key, group]) => Group(key, group)),
      ),
    );
});

export const AnnotationPanelNoDeps = AnnotationPanelDef.make({
  init: ($) =>
    $.set({
      body: "",
      intent: defaultIntentOf($.props),
      error: null,
      running: {},
      undoing: {},
      undoPatchIds: {},
      undone: [],
      agentErrors: {},
      replyingId: null,
      replyBody: "",
      replyError: null,
      pendingReplies: [],
      replySession: 0,
    }),
  update: {
    ClickedCancelComposer: ($) => $.emit(Events.RequestedClearSelection()),
    ClickedIntent: ($, { value }) => $.evolve({ intent: value }),
    UpdatedBody: ($, { body }) => $.evolve({ body }),
    RequestedSubmit: ($) => {
      const body = $.model.body.trim();
      // The host's isSubmitting holds every submit, the keyboard's included.
      if ($.props.selection === null || body.length === 0 || $.props.isSubmitting === true) return $.model;
      return $.evolve({ error: null }).run(AddAnnotation.make({ body, intent: $.model.intent }));
    },
    SucceededAddAnnotation: ($) =>
      $.evolve({ body: "", intent: defaultIntentOf($.props) }).emit(Events.RequestedClearSelection()),
    FailedAddAnnotation: ($, { reason }) => $.evolve({ error: reason }),
    ClickedTarget: ($, { annotationId }) => $.emit(Events.RequestedFocusTarget({ annotationId })),
    ClickedResolve: ($, { annotationId }) => $.run(ResolveAnnotation.make({ annotationId }).pipe(Command.asNoop)),
    ClickedRunAgent: ($, { annotationId }) =>
      $.evolve({
        running: (counts) => bump(counts, annotationId, 1),
        agentErrors: (errors) => withoutKey(errors, annotationId),
      }).run(RunAgent.make({ annotationId })),
    SucceededRunAgent: ($, { annotationId }) => $.evolve({ running: (counts) => bump(counts, annotationId, -1) }),
    FailedRunAgent: ($, { annotationId, reason }) =>
      $.evolve({
        running: (counts) => bump(counts, annotationId, -1),
        agentErrors: (errors) => ({ ...errors, [annotationId]: reason }),
      }),
    ClickedUndo: ($, { annotationId, patchId, changedIds }) =>
      $.evolve({
        undoing: (counts) => bump(counts, annotationId, 1),
        undoPatchIds: (ids) => ({ ...ids, [annotationId]: patchId }),
        undone: (ids) => ($.model.undoPatchIds[annotationId] === patchId ? ids : withoutId(ids, annotationId)),
        agentErrors: (errors) => withoutKey(errors, annotationId),
      }).run(UndoPatch.make({ annotationId, patchId, ...(changedIds === undefined ? {} : { changedIds }) })),
    SucceededUndoPatch: ($, { annotationId }) =>
      $.evolve({
        undoing: (counts) => bump(counts, annotationId, -1),
        undone: (ids) => (ids.includes(annotationId) ? ids : [...ids, annotationId]),
      }),
    FailedUndoPatch: ($, { annotationId, reason }) =>
      $.evolve({
        undoing: (counts) => bump(counts, annotationId, -1),
        agentErrors: (errors) => ({ ...errors, [annotationId]: reason }),
      }),
    ClickedReply: ($, { annotationId }) =>
      $.evolve({ replyingId: annotationId, replyBody: "", replyError: null, replySession: (n) => n + 1 }).run(
        HtmlCommand.Focus.make({ ref: ReplyField }).pipe(Command.asNoop),
      ),
    UpdatedReplyBody: ($, { body }) => $.evolve({ replyBody: body }),
    ClickedCancelReply: ($) => $.evolve(closedReply($.model)),
    RequestedSubmitReply: ($, { annotationId }) => {
      // A write outlives its draft and blocks a second submission for that annotation.
      if ($.props.canReply !== true || $.model.pendingReplies.includes(annotationId)) return $.model;
      const body = $.model.replyBody.trim();
      if (body.length === 0) return $.model;
      return $.evolve({ replyError: null, pendingReplies: (ids) => [...ids, annotationId] }).run(
        AddReply.make({ annotationId, body, session: $.model.replySession }),
      );
    },
    SucceededAddReply: ($, { annotationId, session }) =>
      $.evolve({
        pendingReplies: (ids) => withoutId(ids, annotationId),
        ...(session === $.model.replySession ? closedReply($.model) : {}),
      }),
    FailedAddReply: ($, { annotationId, session, reason }) =>
      $.evolve({
        pendingReplies: (ids) => withoutId(ids, annotationId),
        ...(session === $.model.replySession ? { replyError: reason } : {}),
      }),
  },
  view: panelView,
});

/** The panel with its Commands. The host provides `AnnotationHost` and `HostSlots` (`HostSlots.none` with no React host). */
export const AnnotationPanel = AnnotationPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(AddAnnotation.layer, ResolveAnnotation.layer, RunAgent.layer, UndoPatch.layer, AddReply.layer),
  ),
);
