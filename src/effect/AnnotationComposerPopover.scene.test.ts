import { describe, it } from "bun:test";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect, type Scope } from "effect";
import {
  AnnotationComposerPopoverEvents,
  AnnotationComposerPopoverMessage,
  AnnotationComposerPopoverNoDeps,
  SubmitComposer,
} from "./AnnotationComposerPopover";
import { FocusField, PlaceComposer } from "./mounts";

const run = (scene: Effect.Effect<void, never, Scope.Scope>) => Effect.runSync(Effect.scoped(scene));

const Message = AnnotationComposerPopoverMessage;
const Events = AnnotationComposerPopoverEvents;
const props = { hasAnchors: true, anchorsVersion: 1, targetLabel: "Block p1" };

describe("AnnotationComposerPopover", () => {
  it("scene: renders nothing without anchors, and the label, field and Annotate button with them", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationComposerPopoverNoDeps, { ...props, hasAnchors: false });
        s.expect(Locator.attr("data-annotation-composer")).toBeAbsent()
          .props(props)
          .expectMount(PlaceComposer({ anchorsVersion: 1 }))
          .expectMount(FocusField())
          .expect(Locator.attr("data-annotation-composer-label")).toHaveText("Block p1")
          .expect(Locator.attr("data-annotation-composer-intent")).toBeAbsent()
          .expect(HtmlLocator.role("button", { name: "Annotate" })).toBeDisabled()
          .mounted(PlaceComposer, { top: 128, left: 20, placement: "above" })
          .expect(Locator.attr("data-annotation-composer-placement", "above")).toExist();
      }),
    ));

  it("scene: files the trimmed body with the picked intent, and clears the draft on success", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationComposerPopoverNoDeps, {
          ...props,
          intentOptions: [
            { value: "note", label: "Note", hint: "Just a note." },
            { value: "agent-request", label: "Agent request", hint: "Ask an agent." },
          ],
        });
        s.expectMount(PlaceComposer({ anchorsVersion: 1 }))
          .expectMount(FocusField())
          .click(HtmlLocator.role("button", { name: "Agent request" }))
          .type(HtmlLocator.role("textbox"), "  Tighten it.  ")
          .click(HtmlLocator.role("button", { name: "Annotate" }))
          .expectExact(SubmitComposer.make({ body: "Tighten it.", intent: "agent-request" }))
          .resolve(SubmitComposer, Message.SucceededSubmitComposer())
          .expect(HtmlLocator.role("textbox")).toHaveValue("")
          .expect(HtmlLocator.role("button", { name: "Note" })).toHaveAttribute("aria-pressed", "true");
      }),
    ));

  it("scene: Cmd+Enter submits, a failure shows and keeps the draft, and isSubmitting holds the shortcut", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationComposerPopoverNoDeps, props);
        s.expectMount(PlaceComposer({ anchorsVersion: 1 }))
          .expectMount(FocusField())
          .type(HtmlLocator.role("textbox"), "Draft")
          .keydown(HtmlLocator.role("textbox"), "Enter", { meta: true })
          .expectExact(SubmitComposer.make({ body: "Draft", intent: "agent-request" }))
          .resolve(SubmitComposer, Message.FailedSubmitComposer({ reason: "write failed" }))
          .expect(Locator.attr("data-annotation-composer-error")).toHaveText("write failed")
          .expect(HtmlLocator.role("textbox")).toHaveValue("Draft")
          .props({ ...props, isSubmitting: true })
          .expectMount(PlaceComposer({ anchorsVersion: 1 }))
          .expect(HtmlLocator.role("button", { name: "Posting..." })).toBeDisabled()
          .keydown(HtmlLocator.role("textbox"), "Enter", { ctrl: true })
          .expectNone();
      }),
    ));

  it("scene: the breadcrumb marks the active scope and reports a picked one; the X asks to cancel", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AnnotationComposerPopoverNoDeps, {
          ...props,
          scopes: [
            { key: "item", label: "List item" },
            { key: "list", label: "Bullet list" },
          ],
          activeScopeKey: "item",
        });
        s.expectMount(PlaceComposer({ anchorsVersion: 1 }))
          .expectMount(FocusField())
          .expect(Locator.attr("data-annotation-composer-label")).toBeAbsent()
          .expect(HtmlLocator.role("button", { name: "List item" })).toHaveAttribute("aria-pressed", "true")
          .click(HtmlLocator.role("button", { name: "Bullet list" }))
          .emitted(Events.RequestedScope({ key: "list" }))
          .click(HtmlLocator.role("button", { name: "Cancel" }))
          .emitted(Events.RequestedCancel());
      }),
    ));
});
