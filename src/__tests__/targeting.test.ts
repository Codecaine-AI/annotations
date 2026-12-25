import { afterEach, describe, expect, it } from "bun:test";
import { createTargetingController, type TargetingController, type TargetingOptions } from "../targeting/controller";

type Report = string | undefined;

/** One container with two blocks, the second holding a drawing, and a controller on it. */
function setUp(options: Partial<TargetingOptions<Report>> = {}) {
  document.body.innerHTML = `
    <div id="host">
      <p data-block="one">First</p>
      <figure data-block="two"><svg><path d="M0 0h9"></path></svg><svg data-skip><path d="M0 0h9"></path></svg></figure>
      <button data-block="three"><svg><path d="M0 0h9"></path></svg></button>
    </div>`;
  const host = document.querySelector<HTMLElement>("#host")!;
  const clicked: Array<Report> = [];
  const all: TargetingOptions<Report> = {
    active: true,
    resolveTarget: (element) => {
      const block = element.closest<HTMLElement>("[data-block]");
      return block && { elements: [block], target: block.dataset["block"], label: `Block ${block.dataset["block"]}` };
    },
    onTargetSelect: (resolved) => clicked.push(resolved.target),
    skipSelector: "[data-skip]",
    ...options,
  };
  controller = createTargetingController(host, all);
  const event = (selector: string) => ({
    target: host.querySelector(selector),
    button: 0, detail: 1, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault() {},
  });
  return { host, clicked, all, controller, event, chip: () => host.querySelector("[data-annotation-chip]")?.textContent };
}

let controller: TargetingController<Report>;
afterEach(() => {
  controller.dispose();
  document.body.innerHTML = "";
});

describe("targeting", () => {
  it("a drawing inside a block hovers and clicks as that block, unless it sits in a skipped element", () => {
    const { controller, event, chip, clicked } = setUp();
    controller.mouseMove(event("[data-block=one]"));
    controller.mouseMove(event("[data-block=two] svg:not([data-skip]) path"));
    expect(chip()).toBe("Block two");
    controller.click(event("[data-block=two] svg:not([data-skip]) path"));
    expect(clicked).toEqual(["two"]);

    for (const skipped of ["[data-skip] path", "button path"]) {
      controller.mouseMove(event("[data-block=one]"));
      controller.mouseMove(event(skipped));
      expect(chip()).toBeUndefined();
      controller.click(event(skipped));
    }
    expect(clicked).toEqual(["two"]);
  });

  it("a new resolveToken moves the selected ring with a target that content above pushed down", () => {
    const { host, all, controller } = setUp({ resolveToken: 1, resolveSelected: () => [document.querySelector<HTMLElement>("[data-block=one]")!] });
    const block = host.querySelector<HTMLElement>("[data-block=one]")!;
    const ringTop = () => host.querySelector<HTMLElement>("[data-annotation-ui=selected-ring]")?.style.top;
    expect(ringTop()).toBe("-3px");

    block.getBoundingClientRect = () => new DOMRect(0, 140, 100, 20);
    controller.update({ ...all, resolveToken: 2 });
    expect(ringTop()).toBe("137px");
  });
});
