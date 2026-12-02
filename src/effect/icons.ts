/**
 * The icons the annotation UI draws: the lucide glyphs it used through
 * lucide-react 0.563 (ISC license, https://lucide.dev), as data, drawn by one
 * view function. The output matches lucide-react's: a 24px grid stroked with
 * currentColor, the classes `lucide lucide-<name>`, and aria-hidden.
 */
import type { Html } from "@effect/ui/html";

type Part = readonly ["path" | "circle", Readonly<Record<string, string>>];

const glyphs = {
  Check: { file: "check", parts: [["path",{"d":"M20 6 9 17l-5-5"}]] },
  Sparkles: { file: "sparkles", parts: [["path",{"d":"M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"}],["path",{"d":"M20 2v4"}],["path",{"d":"M22 4h-4"}],["circle",{"cx":"4","cy":"20","r":"2"}]] },
  TriangleAlert: { file: "triangle-alert", parts: [["path",{"d":"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"}],["path",{"d":"M12 9v4"}],["path",{"d":"M12 17h.01"}]] },
  X: { file: "x", parts: [["path",{"d":"M18 6 6 18"}],["path",{"d":"m6 6 12 12"}]] },
  MessageSquarePlus: { file: "message-square-plus", parts: [["path",{"d":"M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"}],["path",{"d":"M12 8v6"}],["path",{"d":"M9 11h6"}]] },
} as const satisfies Record<string, { readonly file: string; readonly parts: ReadonlyArray<Part> }>;

export type IconName = keyof typeof glyphs;

const Part = <M>(h: Html.H<M>, [tag, attrs]: Part) => (tag === "path" ? h.path : h.circle).attrs(attrs);

/** One icon, hidden from assistive tech: the control around it carries the name. */
export const Icon = <M>(h: Html.H<M>, name: IconName, className: string) =>
  h.svg
    .attrs({
      xmlns: "http://www.w3.org/2000/svg",
      width: "24",
      height: "24",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class("lucide", `lucide-${glyphs[name].file}`, className)
    .children(...glyphs[name].parts.map((part, index) => Part(h, part).key(String(index))));
