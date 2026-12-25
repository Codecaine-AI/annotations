import { describe, expect, it } from "bun:test";
import { checkPlaceIds, type PlaceTestElement } from "@codecaine-ai/design-system/place";
import { Component } from "@effect/ui";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  AddAnnotation,
  AddReply,
  AnnotationPanelEvents,
  AnnotationPanelMessage,
  AnnotationPanelNoDeps,
  ResolveAnnotation,
  RunAgent,
  UndoPatch,
} from "./AnnotationPanel";
import type { AnnotationRow } from "./domain";

const row = (overrides: Partial<AnnotationRow> = {}): AnnotationRow => ({
  id: "c1",
  targetKey: "block:p1",
  targetLabel: "Block p1",
  body: "Please clarify this.",
  intent: "note",
  author: "ford",
  status: "open",
  createdAt: "2026-07-01T00:00:00.000Z",
  ...overrides,
});

const run = (scene: Effect.Effect<void, never, import("effect").Scope.Scope>) => Effect.runSync(Effect.scoped(scene));

const Message = AnnotationPanelMessage;
const Events = AnnotationPanelEvents;

describe("AnnotationPanel", () => {
  it("scene: the composer files the trimmed draft with the picked intent, then asks to clear the selection", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, { annotations: [], selection: { label: "Intro" } });
        s.expect(Locator.text("Annotating: Intro")).toExist()
          .expect(HtmlLocator.role("button", { name: "Post annotation" })).toBeDisabled()
          .click(HtmlLocator.role("button", { name: "Agent request" }))
          .expect(HtmlLocator.role("button", { name: "Agent request" })).toHaveAttribute("aria-pressed", "true")
          .type(HtmlLocator.role("textbox"), "  Refactor this.  ")
          .click(HtmlLocator.role("button", { name: "Post annotation" }))
          .expectExact(AddAnnotation.make({ body: "Refactor this.", intent: "agent-request" }))
          .resolve(AddAnnotation, Message.SucceededAddAnnotation())
          .emitted(Events.RequestedClearSelection())
          .expect(HtmlLocator.role("textbox")).toHaveValue("")
          .expect(HtmlLocator.role("button", { name: "Note" })).toHaveAttribute("aria-pressed", "true");
      }),
    ));

  it("scene: a failed write shows its reason and keeps the draft; Cmd+Enter submits; isSubmitting holds it", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, { annotations: [], selection: { label: "Intro" } });
        s.type(HtmlLocator.role("textbox"), "Draft")
          .keydown(HtmlLocator.role("textbox"), "Enter", { meta: true })
          .expectExact(AddAnnotation.make({ body: "Draft", intent: "note" }))
          .resolve(AddAnnotation, Message.FailedAddAnnotation({ reason: "backend down" }))
          .expect(Locator.text("backend down")).toExist()
          .expect(HtmlLocator.role("textbox")).toHaveValue("Draft")
          .props({ annotations: [], selection: { label: "Intro" }, isSubmitting: true })
          .expect(HtmlLocator.role("button", { name: "Posting..." })).toBeDisabled()
          .keydown(HtmlLocator.role("textbox"), "Enter", { ctrl: true })
          .expectNone();
      }),
    ));

  it("scene: groups by target with open counts, and a dangling group shows its reason and no focus", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, {
          annotations: [
            row(),
            row({ id: "c2", status: "resolved" }),
            row({ id: "c3", targetKey: "block:p2", targetLabel: "Block p2", danglingReason: "Block p2 was deleted." }),
          ],
          selection: null,
          canFocusTarget: true,
        });
        s.expect(Locator.text("1 open")).toExist()
          .expect(Locator.text("Resolved")).toExist()
          .expect(Locator.text("Target removed")).toExist()
          .expect(Locator.text("Block p2 was deleted.")).toExist()
          .expect(HtmlLocator.role("button", { name: "Block p2" })).toBeDisabled()
          .click(HtmlLocator.role("button", { name: "Block p1" }))
          .emitted(Events.RequestedFocusTarget({ annotationId: "c1" }));
        expect(s.all(Locator.attr("data-plannotator-target"))).toHaveLength(2);
        // Each card names the annotation it shows, resolved and dangling ones too.
        expect(s.all(Locator.attr("data-plannotator-annotation-id")).map((card) => card.attrs?.["id"]))
          .toEqual(["annotation:c1", "annotation:c2", "annotation:c3"]);
        expect(checkPlaceIds(s.root as PlaceTestElement)).toEqual([]);
      }),
    ));

  it("scene: resolve asks the host; run agent and undo track their state and show the host's failure", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, {
          annotations: [
            row({ intent: "agent-request" }),
            row({
              id: "c2",
              targetKey: "block:p2",
              targetLabel: "Block p2",
              agentRun: { sessionId: "s1", patchId: "p1", summary: "Cut two lines.", changedIds: ["p2"] },
            }),
          ],
          selection: null,
          canRunAgent: true,
          canUndoPatch: true,
        });
        s.click(HtmlLocator.role("button", { name: "Run agent" }))
          .expectExact(RunAgent.make({ annotationId: "c1" }))
          .expect(HtmlLocator.role("button", { name: "Running..." })).toBeDisabled()
          .resolve(RunAgent, Message.FailedRunAgent({ annotationId: "c1", reason: "No agent" }))
          .expect(Locator.text("No agent")).toExist()
          .click(HtmlLocator.role("button", { name: "Undo" }))
          .expectExact(UndoPatch.make({ annotationId: "c2", patchId: "p1", changedIds: ["p2"] }))
          .resolve(UndoPatch, Message.SucceededUndoPatch({ annotationId: "c2" }))
          .expect(HtmlLocator.role("button", { name: "Undone" })).toBeDisabled();
        s.click(Locator.inside(Locator.attr("data-plannotator-annotation-id", "c1"), HtmlLocator.role("button", { name: "Resolve" })))
          .expectExact(ResolveAnnotation.make({ annotationId: "c1" }))
          .resolve(ResolveAnnotation, Component.noop);
      }),
    ));

  it("scene: a patch from a later agent run can be undone after the first patch was", () =>
    run(
      Effect.gen(function* () {
        const withPatch = (patchId: string) => ({
          annotations: [row({ agentRun: { sessionId: "s1", patchId, summary: "Edited." } })],
          selection: null,
          canUndoPatch: true,
        });
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, withPatch("p1"));
        s.click(HtmlLocator.role("button", { name: "Undo" }))
          .resolve(UndoPatch, Message.SucceededUndoPatch({ annotationId: "c1" }))
          .expect(HtmlLocator.role("button", { name: "Undone" })).toBeDisabled()
          .props(withPatch("p2"))
          .click(HtmlLocator.role("button", { name: "Undo" }))
          .expectExact(UndoPatch.make({ annotationId: "c1", patchId: "p2" }))
          .expect(HtmlLocator.role("button", { name: "Undoing..." })).toBeDisabled()
          .resolve(UndoPatch, Message.FailedUndoPatch({ annotationId: "c1", reason: "Conflict" }))
          .expect(HtmlLocator.role("button", { name: "Undo" })).toExist();
      }),
    ));

  it("scene: a reply opens focused, files the trimmed body once, and closes on success", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, {
          annotations: [row({ replies: [{ id: "r1", author: "agent", body: "Will do.", createdAt: "2026-07-01T00:00:00.000Z" }] })],
          selection: null,
          canReply: true,
        });
        s.expect(Locator.text("Will do.")).toExist()
          .click(HtmlLocator.role("button", { name: "Reply" }))
          .expectExact(HtmlCommand.Focus)
          .resolve(HtmlCommand.Focus, { found: true })
          .type(HtmlLocator.role("textbox"), "  Thanks  ")
          .keydown(HtmlLocator.role("textbox"), "Enter", { ctrl: true })
          .expectExact(AddReply.make({ annotationId: "c1", body: "Thanks", session: 1 }))
          .expect(HtmlLocator.role("button", { name: "Replying..." })).toBeDisabled()
          .keepPending(AddReply)
          // A repeat of the shortcut while the write runs files nothing more.
          .keydown(HtmlLocator.role("textbox"), "Enter", { ctrl: true })
          .expectExact(AddReply)
          .resolve(AddReply, Message.SucceededAddReply({ annotationId: "c1", session: 1 }))
          .expect(HtmlLocator.role("textbox")).toBeAbsent();
      }),
    ));

  it("scene: a failed reply shows inline and keeps the draft; with no selection or annotations, the empty copy shows", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationPanelNoDeps, { annotations: [row()], selection: null, canReply: true });
        s.click(HtmlLocator.role("button", { name: "Reply" }))
          .resolve(HtmlCommand.Focus, { found: true })
          .type(HtmlLocator.role("textbox"), "Try this")
          .click(HtmlLocator.role("button", { name: "Reply" }))
          .resolve(AddReply, Message.FailedAddReply({ annotationId: "c1", session: 1, reason: "reply backend down" }))
          .expect(Locator.text("reply backend down")).toExist()
          .expect(HtmlLocator.role("textbox")).toHaveValue("Try this")
          .props({ annotations: [], selection: null, emptyState: "Nothing here." })
          .expect(Locator.text("Nothing here.")).toExist();
      }),
    ));
});
