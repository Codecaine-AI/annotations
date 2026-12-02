/**
 * Effect UI entry — the annotation panel, the anchored composer popover and
 * the targeting mount, for Effect UI hosts. The host provides `AnnotationHost`
 * (the panel's writes), `ComposerHost` (the popover's anchors and write) and
 * `HostSlots.none`.
 */
export {
  AnnotationPanel,
  AnnotationPanelEvents,
  AnnotationPanelProps,
  DEFAULT_INTENT_OPTIONS,
} from "./AnnotationPanel";
export {
  AnnotationComposerPopover,
  AnnotationComposerPopoverEvents,
  AnnotationComposerPopoverProps,
  ComposerScope,
} from "./AnnotationComposerPopover";
export {
  AnnotationHost,
  AnnotationHostError,
  AnnotationRow,
  ComposerHost,
  IntentOption,
  type RunAgentResult,
  type UndoPatchResult,
} from "./domain";
export { HostSlots, TrackTargets, type TargetingReport, type TrackTargetsOptions } from "./mounts";
export {
  DEFAULT_SKIP_SELECTOR,
  TARGETING_CSS,
  measureUnionRect,
  type OverlayRect,
  type RangeModifier,
  type ResolvedTarget,
} from "../targeting/geometry";
