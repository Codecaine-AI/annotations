"use client";

/**
 * The React `useTargeting` hook, as hosts used it before the flip: the same
 * options and the same result, over the framework-free targeting controller
 * (src/targeting/controller.ts) that the Effect UI `TrackTargets` mount also
 * drives. The controller draws the rings, the chip and the stylesheet inside
 * the container itself, so `overlays` renders nothing.
 *
 * Wave 5 deletes this file with the mount entry.
 */

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  createTargetingController,
  type TargetingController,
  type TargetingOptions,
} from "../../targeting/controller";
import type { ResolvedTarget } from "../../targeting/geometry";

export {
  DEFAULT_SKIP_SELECTOR,
  TARGETING_CSS,
  measureSelectionRect,
  measureUnionRect,
  type OverlayRect,
  type RangeModifier,
  type ResolvedTarget,
} from "../../targeting/geometry";
export type { TargetingOptions } from "../../targeting/controller";

export interface TargetingContainerProps {
  /** Reflects `active` so hosts can attach cursor CSS. */
  "data-annotation-targeting": "true" | "false";
  onMouseDown: (event: ReactMouseEvent<HTMLElement>) => void;
  onMouseMove: (event: ReactMouseEvent<HTMLElement>) => void;
  onMouseLeave: () => void;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
  onMouseUp: (event: ReactMouseEvent<HTMLElement>) => void;
  onKeyUp: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

export interface Targeting<TTarget> {
  containerRef: RefObject<HTMLDivElement | null>;
  /** Delegated mouse/key handlers + the `data-annotation-targeting` attr. */
  containerProps: TargetingContainerProps;
  hoverTarget: ResolvedTarget<TTarget> | null;
  /**
   * Kept for hosts that render it inside the container. The controller draws
   * the hover ring, label chip, selected ring and `<style>` into the
   * container itself (it must be `position: relative`), so this is null.
   */
  overlays: ReactNode;
}

export function useTargeting<TTarget>(options: TargetingOptions<TTarget>): Targeting<TTarget> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controller = useRef<TargetingController<TTarget> | null>(null);
  const [hoverTarget, setHoverTarget] = useState<ResolvedTarget<TTarget> | null>(null);
  const latest = useRef(options);
  latest.current = options;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const created = createTargetingController(container, latest.current, setHoverTarget);
    controller.current = created;
    return () => {
      controller.current = null;
      created.dispose();
    };
  }, []);

  // Each render hands the controller the host's latest options, as the hook's effects re-ran on them.
  useLayoutEffect(() => {
    controller.current?.update(options);
  });

  const onMouseDown = useCallback((event: ReactMouseEvent<HTMLElement>) => controller.current?.mouseDown(event), []);
  const onMouseMove = useCallback((event: ReactMouseEvent<HTMLElement>) => controller.current?.mouseMove(event), []);
  const onMouseLeave = useCallback(() => controller.current?.mouseLeave(), []);
  const onClick = useCallback((event: ReactMouseEvent<HTMLElement>) => controller.current?.click(event), []);
  const onMouseUp = useCallback((event: ReactMouseEvent<HTMLElement>) => controller.current?.mouseUp(event), []);
  const onKeyUp = useCallback((event: ReactKeyboardEvent<HTMLElement>) => controller.current?.keyUp(event), []);

  const containerProps = useMemo<TargetingContainerProps>(
    () => ({
      "data-annotation-targeting": options.active ? "true" : "false",
      onMouseDown,
      onMouseMove,
      onMouseLeave,
      onClick,
      onMouseUp,
      onKeyUp,
    }),
    [options.active, onMouseDown, onMouseMove, onMouseLeave, onClick, onMouseUp, onKeyUp],
  );

  return { containerRef, containerProps, hoverTarget, overlays: null };
}
