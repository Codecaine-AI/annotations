import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Annotation } from "../core/index";
import { AnnotationComposerPopover, AnnotationPanel } from "./index";

afterEach(() => {
  cleanup();
});

/** The Effect UI view renders each event's update in a microtask: let it. */
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

type TestTarget = { kind: "block"; blockId: string };

const targetKey = (target: TestTarget) => `block:${target.blockId}`;
const targetLabel = (target: TestTarget) => `Block ${target.blockId}`;

function annotation(overrides: Partial<Annotation<TestTarget>> = {}): Annotation<TestTarget> {
  return {
    id: "c1",
    target: { kind: "block", blockId: "p1" },
    body: "Please clarify this.",
    intent: "note",
    author: "ford",
    status: "open",
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

const noop = () => {};
const asyncNoop = async () => {};

describe("AnnotationPanel", () => {
  it("posts a note on numeric target zero", async () => {
    const targets: number[] = [];
    render(
      <AnnotationPanel<number>
        annotations={[]}
        selection={{ target: 0 }}
        targetKey={String}
        targetLabel={String}
        onAddAnnotation={async ({ target }) => { targets.push(target); }}
        onResolveAnnotation={asyncNoop}
        onClearSelection={noop}
      />,
    );
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "First row" } });
    await flush();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Post annotation" }));
      await flush();
    });
    expect(targets).toEqual([0]);
  });

  it("renders an empty state when there are no annotations and no selection", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
      />,
    );
    expect(screen.getByText(/No annotations yet/)).toBeTruthy();
  });

  it("groups annotations by target with open counts and target data attributes", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[
          annotation(),
          annotation({ id: "c2", status: "resolved", body: "Looks good now." }),
        ]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
      />,
    );
    expect(screen.getByText("1 open")).toBeTruthy();
    expect(screen.getByText("Please clarify this.")).toBeTruthy();
    expect(screen.getByText("Looks good now.")).toBeTruthy();
    expect(screen.getByText("Resolved")).toBeTruthy();
    expect(document.querySelector('[data-plannotator-target="block:p1"]')).toBeTruthy();
  });

  it("submits the composer with the toggled intent, then clears the selection", async () => {
    let received: { target: unknown; body: string; intent: string } | null = null;
    let cleared = false;

    render(
      <AnnotationPanel<TestTarget>
        annotations={[]}
        selection={{ target: { kind: "block", blockId: "p1" }, label: "Intro paragraph" }}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={() => {
          cleared = true;
        }}
        onAddAnnotation={async (input) => {
          received = input;
        }}
        onResolveAnnotation={asyncNoop}
      />,
    );

    expect(screen.getByText(/Annotating: Intro paragraph/)).toBeTruthy();

    const agentToggle = screen.getByText("Agent request");
    expect(agentToggle.closest("button")?.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(agentToggle);
    await flush();
    expect(agentToggle.closest("button")?.getAttribute("aria-pressed")).toBe("true");

    const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.input(textarea, { target: { value: "  Please refactor this block.  " } });
    await flush();
    fireEvent.click(screen.getByText("Post annotation"));
    await flush();

    await waitFor(() => {
      expect(received).toEqual({
        target: { kind: "block", blockId: "p1" },
        body: "Please refactor this block.",
        intent: "agent-request",
      });
    });
    expect(cleared).toBe(true);
  });

  it("calls onResolveAnnotation when Resolve is clicked on an open annotation", async () => {
    let resolvedId: string | null = null;
    render(
      <AnnotationPanel<TestTarget>
        annotations={[annotation()]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={async (id) => {
          resolvedId = id;
        }}
      />,
    );
    fireEvent.click(screen.getByText("Resolve"));
    await flush();
    await waitFor(() => {
      expect(resolvedId).toBe("c1");
    });
  });

  it("hides the composer and shows custom empty state with showComposer={false}", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[]}
        selection={{ target: { kind: "block", blockId: "p1" }, label: "Intro paragraph" }}
        targetKey={targetKey}
        targetLabel={targetLabel}
        showComposer={false}
        emptyState="No annotations yet. Click a block to annotate it in place."
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
      />,
    );

    expect(document.querySelector('[data-plannotator="composer"]')).toBeFalsy();
    expect(screen.queryByText(/Annotating:/)).toBeFalsy();
    expect(document.querySelector("textarea")).toBeFalsy();
    expect(screen.getByText(/Click a block to annotate it in place/)).toBeTruthy();
    expect(screen.queryByText(/Select a block or canvas object/)).toBeFalsy();
  });

  it("hides the intent picker row for a single intent option and submits with it", async () => {
    let received: { body: string; intent: string } | null = null;
    render(
      <AnnotationPanel<TestTarget>
        annotations={[]}
        selection={{ target: { kind: "block", blockId: "p1" } }}
        targetKey={targetKey}
        targetLabel={targetLabel}
        intentOptions={[
          { value: "agent-request", label: "Agent request", hint: "Ask an agent." },
        ]}
        onClearSelection={noop}
        onAddAnnotation={async (input) => {
          received = { body: input.body, intent: input.intent };
        }}
        onResolveAnnotation={asyncNoop}
      />,
    );

    expect(document.querySelector("[data-plannotator-intent]")).toBeFalsy();

    const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.input(textarea, { target: { value: "Do the thing" } });
    await flush();
    fireEvent.click(screen.getByText("Post annotation"));
    await flush();

    await waitFor(() => {
      expect(received).toEqual({ body: "Do the thing", intent: "agent-request" });
    });
  });

  it("renders an annotation's replies as a read-only thread without onAddReply", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[
          annotation({
            replies: [
              {
                id: "r1",
                author: "agent",
                body: "Done — tightened the section.",
                createdAt: "2026-07-02T00:00:00.000Z",
              },
              {
                id: "r2",
                author: "ford",
                body: "Looks right, thanks.",
                createdAt: "2026-07-02T01:00:00.000Z",
              },
            ],
          }),
        ]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
      />,
    );

    expect(document.querySelector("[data-plannotator-replies]")).toBeTruthy();
    expect(document.querySelector('[data-annotation-reply-id="r1"]')).toBeTruthy();
    expect(document.querySelector('[data-annotation-reply-id="r2"]')).toBeTruthy();
    expect(screen.getByText("Done — tightened the section.")).toBeTruthy();
    expect(screen.getByText("Looks right, thanks.")).toBeTruthy();
    // Read-only: no reply affordance without onAddReply.
    expect(document.querySelector("[data-plannotator-reply-open]")).toBeFalsy();
  });

  it("shows the Reply affordance only for open annotations when onAddReply is provided", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[
          annotation(),
          annotation({ id: "c2", status: "resolved", body: "Old one." }),
        ]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
        onAddReply={async () => {}}
      />,
    );

    const openButtons = document.querySelectorAll("[data-plannotator-reply-open]");
    expect(openButtons.length).toBe(1);
    expect(
      openButtons[0]!.closest("[data-plannotator-annotation-id]")?.getAttribute("data-plannotator-annotation-id"),
    ).toBe("c1");
  });

  it("submits a trimmed reply body to onAddReply and clears the inline composer", async () => {
    let received: { annotationId: string; body: string } | null = null;
    render(
      <AnnotationPanel<TestTarget>
        annotations={[annotation()]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
        onAddReply={async (annotationId, body) => {
          received = { annotationId, body };
        }}
      />,
    );

    fireEvent.click(document.querySelector("[data-plannotator-reply-open]")!);
    await flush();
    const composer = document.querySelector("[data-plannotator-reply-composer]")!;
    const textarea = composer.querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.input(textarea, { target: { value: "  Also fix the heading.  " } });
    await flush();
    fireEvent.click(document.querySelector("[data-plannotator-reply-submit]")!);
    await flush();

    await waitFor(() => {
      expect(received).toEqual({ annotationId: "c1", body: "Also fix the heading." });
    });
    // Cleared and closed on success.
    expect(document.querySelector("[data-plannotator-reply-composer]")).toBeFalsy();
    expect(document.querySelector("[data-plannotator-reply-open]")).toBeTruthy();
  });

  it("submits a reply on Cmd/Ctrl+Enter", async () => {
    let received: { annotationId: string; body: string } | null = null;
    render(
      <AnnotationPanel<TestTarget>
        annotations={[annotation()]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
        onAddReply={async (annotationId, body) => {
          received = { annotationId, body };
        }}
      />,
    );

    fireEvent.click(document.querySelector("[data-plannotator-reply-open]")!);
    await flush();
    const textarea = document
      .querySelector("[data-plannotator-reply-composer]")!
      .querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.input(textarea, { target: { value: "Ship it" } });
    await flush();
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });
    await flush();

    await waitFor(() => {
      expect(received).toEqual({ annotationId: "c1", body: "Ship it" });
    });
  });

  it("surfaces reply submit errors inline and keeps the draft", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[annotation()]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
        onAddReply={async () => {
          throw new Error("reply backend down");
        }}
      />,
    );

    fireEvent.click(document.querySelector("[data-plannotator-reply-open]")!);
    await flush();
    const textarea = document
      .querySelector("[data-plannotator-reply-composer]")!
      .querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.input(textarea, { target: { value: "Try this" } });
    await flush();
    fireEvent.click(document.querySelector("[data-plannotator-reply-submit]")!);
    await flush();

    await waitFor(() => {
      expect(screen.getByText("reply backend down")).toBeTruthy();
    });
    expect(document.querySelector("[data-plannotator-reply-error]")).toBeTruthy();
    expect(textarea.value).toBe("Try this");
  });

  it("renders a target-removed badge and reason for annotations listed in danglingReasons", async () => {
    render(
      <AnnotationPanel<TestTarget>
        annotations={[annotation()]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        danglingReasons={new Map([["c1", 'Block "p1" no longer exists.']])}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
      />,
    );
    expect(screen.getByText("Target removed")).toBeTruthy();
    expect(screen.getByText(/no longer exists/)).toBeTruthy();
    expect(document.querySelector("[data-plannotator-dangling-reason]")).toBeTruthy();
  });
});

it.each(["resolves", "rejects"] as const)(
  "preserves the next reply draft when the previous reply %s",
  async (outcome) => {
    let settle!: () => void;
    const reply = new Promise<void>((resolve, reject) => {
      settle = outcome === "resolves" ? resolve : () => reject(new Error("First reply failed"));
    });
    render(
      <AnnotationPanel
        annotations={[annotation(), annotation({ id: "c2", body: "Second annotation" })]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
        onAddReply={() => reply}
      />,
    );

    const [first, second] = screen.getAllByRole("button", { name: "Reply" });
    fireEvent.click(first!);
    await flush();
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "First draft" } });
    await flush();
    fireEvent.click(document.querySelector("[data-plannotator-reply-submit]")!);
    await flush();
    fireEvent.click(second!);
    await flush();
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "Second draft" } });
    await flush();
    await act(async () => settle());

    expect(screen.queryByDisplayValue("Second draft")).toBeTruthy();
    expect(screen.queryByDisplayValue("Second draft")?.closest("[data-plannotator-reply-composer]")?.textContent).not.toContain("First reply failed");
  },
);

it.each(["resolves", "rejects"] as const)(
  "blocks a second reply to the same annotation until the first %s",
  async (outcome) => {
    const first = Promise.withResolvers<void>();
    const posted: string[] = [];
    render(
      <AnnotationPanel
        annotations={[annotation()]}
        selection={null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={asyncNoop}
        onResolveAnnotation={asyncNoop}
        onAddReply={async (_id, text) => {
          posted.push(text);
          if (posted.length === 1) await first.promise;
        }}
      />,
    );
    const openAndType = async (value: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await flush();
      fireEvent.input(screen.getByRole("textbox"), { target: { value } });
      await flush();
    };
    const shortcut = () => fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", metaKey: true });

    try {
      await openAndType("First draft");
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await flush();
      await openAndType("Replacement draft");
      await flush();

      const submit = document.querySelector("[data-plannotator-reply-submit]")!;
      fireEvent.click(submit);
      await flush();
      shortcut();
      await flush();
      expect(posted).toEqual(["First draft"]);
      expect(submit.hasAttribute("disabled")).toBe(true);

      await act(async () => {
        if (outcome === "resolves") first.resolve();
        else first.reject(new Error("Old draft failed"));
      });
      expect(screen.queryByDisplayValue("Replacement draft")).toBeTruthy();
      expect(screen.queryByText("Old draft failed")).toBeNull();
      expect(submit.hasAttribute("disabled")).toBe(false);

      await act(async () => shortcut());
      expect(posted).toEqual(["First draft", "Replacement draft"]);
      expect(screen.queryByRole("textbox")).toBeNull();
    } finally {
      await act(async () => first.resolve());
    }
  },
);

it.each(["panel", "popover", "reply"] as const)(
  "%s submits only once when the keyboard shortcut repeats during posting",
  async (editor) => {
    let submissions = 0;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const post = () => { submissions++; return pending; };
    const anchor = document.body.appendChild(document.createElement("span"));
    const view = (isSubmitting: boolean) => editor === "popover" ? (
      <AnnotationComposerPopover anchorElements={[anchor]} targetLabel="Block p1"
        onSubmit={post} onCancel={noop} isSubmitting={isSubmitting} />
    ) : (
      <AnnotationPanel
        annotations={[annotation()]}
        selection={editor === "panel" ? { target: annotation().target } : null}
        targetKey={targetKey}
        targetLabel={targetLabel}
        onClearSelection={noop}
        onAddAnnotation={post}
        onResolveAnnotation={asyncNoop}
        onAddReply={post}
        isSubmitting={isSubmitting}
      />
    );

    try {
      const ui = render(view(false));
      await flush();
      if (editor === "reply") fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await flush();
      const draft = screen.getByRole("textbox");
      fireEvent.input(draft, { target: { value: "Ready to send" } });
      await flush();
      const shortcut = () => fireEvent.keyDown(draft, { key: "Enter", ctrlKey: true });
      shortcut();
      await flush();
      if (editor !== "reply") ui.rerender(view(true));
      await flush();
      const submit = screen.getByRole("button", { name: editor === "reply" ? "Replying..." : "Posting..." });
      expect(submit.hasAttribute("disabled")).toBe(true);
      shortcut();
      await flush();
      expect(submissions).toBe(1);
    } finally {
      await act(async () => finish());
      anchor.remove();
    }
  },
);
