/**
 * The annotation UI's primitives as view functions: the button, badge and
 * textarea variants the panel and the composer use, with class strings
 * identical to the shadcn-style primitives in host apps, so the UI renders
 * the same when a host's Tailwind theme is present. Each returns its builder,
 * so the caller adds handlers and children.
 */
import type { Html } from "@effect/ui/html";
import { cva } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { IntentOption } from "./domain";

export const cn = (...inputs: ReadonlyArray<ClassValue>) => twMerge(clsx(inputs));

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium font-sans transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        ghost: "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
      },
      size: {
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5",
      },
    },
  },
);

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-md border border-transparent px-2 py-0.5 text-xs font-medium font-display uppercase tracking-wider w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        secondary: "bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90",
        destructive:
          "bg-destructive text-white [a&]:hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline: "border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
      },
    },
  },
);

const TEXTAREA_CLASS = [
  "placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input field-sizing-content min-h-16 w-full min-w-0 rounded-md border bg-transparent px-3 py-2 text-base transition-[color,box-shadow] outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
  "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
  "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
];

export const Button = <M>(
  h: Html.H<M>,
  { variant = "default", size }: { readonly variant?: "default" | "ghost"; readonly size: "xs" | "sm" },
) => {
  return h.button
    .attr("type", "button")
    .attr("data-slot", "button")
    .attr("data-variant", variant)
    .attr("data-size", size)
    .class(cn(buttonVariants({ variant, size })));
};

export const Badge = <M>(
  h: Html.H<M>,
  { variant, className }: { readonly variant: "secondary" | "destructive" | "outline"; readonly className?: string },
) =>
  h.span
    .attr("data-slot", "badge")
    .attr("data-variant", variant)
    .class(cn(badgeVariants({ variant }), className));

const INTENT_CLASS = "flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors";
const INTENT_ON = "border-primary bg-primary/10 text-primary";
const INTENT_OFF = "border-border text-muted-foreground hover:bg-muted/50";

/** One choice of the composer's intent picker. The caller adds its own data attribute, handler and children. */
export const IntentButton = <M>(h: Html.H<M>, option: IntentOption, selected: boolean) =>
  h.button
    .key(option.value)
    .attr("type", "button")
    .attr("aria-pressed", selected ? "true" : "false")
    .attr("title", option.hint)
    .class(cn(INTENT_CLASS, selected ? INTENT_ON : INTENT_OFF));

export const Textarea = <M>(h: Html.H<M>, className: string) =>
  h.textarea.attr("data-slot", "textarea").class(cn(...TEXTAREA_CLASS, className));
