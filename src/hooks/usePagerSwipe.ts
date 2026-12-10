import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Category, MenuItem } from '../../shared/types.js';

const EDGE_RESISTANCE_FACTOR = 0.35;
const COMMIT_DISTANCE_RATIO = 0.25;
const COMMIT_VELOCITY_PX_PER_MS = 0.4;
const VELOCITY_WINDOW_MS = 100;
const SETTLE_DURATION_MS = 240;
const TRIGGER_SLIDE_DURATION_MS = 220;
const TRANSITION_FALLBACK_BUFFER_MS = 60;
const SETTLE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const NUDGE_DELAY_MS = 700;
const NUDGE_OUT_DURATION_MS = 260;
const NUDGE_SPRING_BACK_DELAY_MS = 280;
const NUDGE_SPRING_BACK_DURATION_MS = 280;
const NUDGE_FINISH_DELAY_MS = 290;
const NUDGE_OFFSET_RATIO = 0.17;
const BLOCKED_SWIPE_TARGET_SELECTOR =
  'textarea, input, select, [contenteditable="true"], [data-no-swipe="true"]';
const CLICKABLE_CONTROL_SELECTOR = 'button, a, label, [role="button"]';

export const DISH_SWIPE_HINT_STORAGE_KEY = 'dishSwipeHintSeen';
export const DEFAULT_PEEK_PAGE_WIDTH_RATIO = 0.8;
export const DEFAULT_PEEK_GAP_PX = 8;

export interface PagerMetrics {
  pageWidth: number;
  step: number;
  restOffset: number;
}

/**
 * Computes pixel track geometry for the 3-slot pager carousel, supporting both
 * full-width pages (`pageWidthRatio = 1, gapPx = 0`) and Edge Peek layouts.
 */
export function computePagerMetrics(
  viewportWidth: number,
  pageWidthRatio = 1,
  gapPx = 0
): PagerMetrics {
  const pageWidth = viewportWidth * pageWidthRatio;
  const step = pageWidth + gapPx;
  const restOffset = (viewportWidth - pageWidth) / 2 - step;
  return { pageWidth, step, restOffset };
}

/**
 * Returns the CSS `translate3d(...)` transform string that centers slot 1 at rest.
 */
export function getRestTransformCss(pageWidthRatio = 1, gapPx = 0): string {
  if (pageWidthRatio === 1 && gapPx === 0) {
    return 'translate3d(-100%, 0, 0)';
  }
  const restPercent = Number((((1 - 3 * pageWidthRatio) / 2) * 100).toFixed(6));
  return `translate3d(calc(${restPercent}% - ${gapPx}px), 0, 0)`;
}

/**
 * Safely checks whether the user has already seen or dismissed the first-time swipe hint.
 */
export function hasSeenSwipeHint(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Safely persists that the first-time swipe hint has been seen.
 */
export function markSwipeHintSeen(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(DISH_SWIPE_HINT_STORAGE_KEY, '1');
  } catch {
    // Ignore storage write failures in private browsing or restricted environments.
  }
}

export type AxisLock = 'horizontal' | 'vertical' | 'undecided';

/**
 * Decides the gesture axis lock with a horizontal bias tailored to natural thumb arcs
 * on touchscreens.
 */
export function decideAxisLock(dx: number, dy: number): AxisLock {
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  if (absDx > 6 && absDx > absDy * 0.8) {
    return 'horizontal';
  }
  if (absDy > 10 && absDy > absDx * 1.5) {
    return 'vertical';
  }
  return 'undecided';
}

/**
 * Returns the sign mapping horizontal physical drag delta (dx) to logical navigation direction.
 *
 * Direction semantics:
 * - RTL (Hebrew): the menu grid reads right-to-left, so the NEXT dish lives on the LEFT of the
 *   current page. Dragging the page RIGHT (`dragDelta > 0`) reveals NEXT coming in from the left.
 *   Dragging LEFT (`dragDelta < 0`) reveals PREVIOUS coming in from the right.
 * - LTR (English): the NEXT dish lives on the RIGHT. Dragging LEFT (`dragDelta < 0`) reveals NEXT
 *   coming in from the right; dragging RIGHT (`dragDelta > 0`) reveals PREVIOUS from the left.
 *
 * Physical 3-slot track (`dir="ltr"` on the track element, each slot `w-full shrink-0`):
 * - RTL slot order: `[Next, Current, Prev]`
 * - LTR slot order: `[Prev, Current, Next]`
 * - Resting offset in BOTH languages is `baseOffset = -pageWidth` (`-100%`), centering slot 1 (`Current`).
 * - Target offset for NEXT is `-pageWidth + dirSign * pageWidth` (`0` in RTL -> slot 0 = Next;
 *   `-2 * pageWidth` in LTR -> slot 2 = Next).
 * - Target offset for PREV is `-pageWidth - dirSign * pageWidth` (`-2 * pageWidth` in RTL -> slot 2 = Prev;
 *   `0` in LTR -> slot 0 = Prev).
 */
export function getSwipeDirectionSign(isRtl: boolean): 1 | -1 {
  return isRtl ? 1 : -1;
}

/**
 * Applies rubber-band edge resistance (0.35x) when dragging past the first or last item
 * where no adjacent item exists in the drag direction.
 */
export function applyEdgeResistance(
  dragDelta: number,
  isRtl: boolean,
  hasPrev: boolean,
  hasNext: boolean
): number {
  const logicalDelta = dragDelta * getSwipeDirectionSign(isRtl);
  if ((logicalDelta > 0 && !hasNext) || (logicalDelta < 0 && !hasPrev)) {
    return dragDelta * EDGE_RESISTANCE_FACTOR;
  }
  return dragDelta;
}

export interface DecideSwipeCommitParams {
  dragDelta: number;
  pageWidth: number;
  velocityPxPerMs: number;
  isRtl: boolean;
  hasPrev: boolean;
  hasNext: boolean;
}

/**
 * Decides whether a completed horizontal drag should commit to the next item,
 * commit to the previous item, or spring back to the current item.
 */
export function decideSwipeCommit(params: DecideSwipeCommitParams): 'next' | 'prev' | 'stay' {
  const { dragDelta, pageWidth, velocityPxPerMs, isRtl, hasPrev, hasNext } = params;
  const dirSign = getSwipeDirectionSign(isRtl);
  const logicalDelta = dragDelta * dirSign;
  const logicalVelocity = velocityPxPerMs * dirSign;
  const distanceThreshold = pageWidth > 0 ? pageWidth * COMMIT_DISTANCE_RATIO : Number.POSITIVE_INFINITY;

  if (logicalDelta > 0 || (logicalDelta === 0 && logicalVelocity > 0)) {
    if (hasNext && (logicalDelta > distanceThreshold || logicalVelocity > COMMIT_VELOCITY_PX_PER_MS)) {
      return 'next';
    }
    return 'stay';
  }

  if (logicalDelta < 0 || (logicalDelta === 0 && logicalVelocity < 0)) {
    if (hasPrev && (-logicalDelta > distanceThreshold || -logicalVelocity > COMMIT_VELOCITY_PX_PER_MS)) {
      return 'prev';
    }
    return 'stay';
  }

  return 'stay';
}

export interface CategoryNavListResult {
  items: MenuItem[];
  currentIndex: number;
  prevItem: MenuItem | null;
  nextItem: MenuItem | null;
}

export type CategoryNavList = CategoryNavListResult;
export type AllDishesNavList = CategoryNavList;

/**
 * Computes the navigable list of available dishes across all categories in display order,
 * preserving the exact order from the grouped grid.
 */
export function getAllDishesNavList(
  groupedItems: Partial<Record<Category, MenuItem[]>>,
  categoryOrder: readonly Category[],
  currentItem: MenuItem | null
): CategoryNavList {
  if (!currentItem) {
    return { items: [], currentIndex: -1, prevItem: null, nextItem: null };
  }

  const items: MenuItem[] = [];
  for (const cat of categoryOrder) {
    const categoryItems = groupedItems[cat] || [];
    for (const item of categoryItems) {
      if (item.availability_status !== false) {
        items.push(item);
      }
    }
  }

  const currentIndex = items.findIndex((item) => item.id === currentItem.id);

  if (currentIndex === -1 || items.length <= 1) {
    return { items, currentIndex, prevItem: null, nextItem: null };
  }

  return {
    items,
    currentIndex,
    prevItem: currentIndex > 0 ? items[currentIndex - 1] : null,
    nextItem: currentIndex < items.length - 1 ? items[currentIndex + 1] : null,
  };
}

export interface PagerSwipeDebugEvent {
  event: string;
  axis: AxisLock;
  dx: number;
  dy: number;
  captured?: boolean;
}

export interface UsePagerSwipeOptions {
  enabled: boolean;
  isRtl: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onNavigate: (direction: 'prev' | 'next') => void;
  onDebugEvent?: (info: PagerSwipeDebugEvent) => void;
  pageWidthRatio?: number;
  gapPx?: number;
  enableFirstTimeNudge?: boolean;
}

export interface UsePagerSwipeResult {
  viewportRef: React.RefObject<HTMLDivElement>;
  trackRef: React.RefObject<HTMLDivElement>;
  isAnimating: boolean;
  triggerSlide: (direction: 'prev' | 'next') => void;
  pointerHandlers: {
    onPointerDown: React.PointerEventHandler<HTMLDivElement>;
    onPointerMove: React.PointerEventHandler<HTMLDivElement>;
    onPointerUp: React.PointerEventHandler<HTMLDivElement>;
    onPointerCancel: React.PointerEventHandler<HTMLDivElement>;
    onLostPointerCapture: React.PointerEventHandler<HTMLDivElement>;
  };
}

interface PointerSample {
  x: number;
  t: number;
}

interface DragState {
  active: boolean;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  axis: AxisLock;
  viewportWidth: number;
  pageWidth: number;
  step: number;
  restOffset: number;
  samples: PointerSample[];
  capturedElement: HTMLDivElement | null;
  hasCapture: boolean;
  startedOnControl: boolean;
}

interface NudgeState {
  delayTimer: ReturnType<typeof setTimeout> | null;
  springBackTimer: ReturnType<typeof setTimeout> | null;
  finishTimer: ReturnType<typeof setTimeout> | null;
  animating: boolean;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function computeVelocityPxPerMs(samples: PointerSample[]): number {
  if (samples.length < 2) {
    return 0;
  }
  const oldest = samples[0];
  const newest = samples[samples.length - 1];
  const dt = newest.t - oldest.t;
  if (dt <= 0) {
    return 0;
  }
  return (newest.x - oldest.x) / dt;
}

function resetTrackToCenter(
  track: HTMLDivElement | null,
  pageWidthRatio = 1,
  gapPx = 0
): void {
  if (!track) return;
  track.style.transition = 'none';
  track.style.transform = getRestTransformCss(pageWidthRatio, gapPx);
  track.style.willChange = '';
}

function isBlockedSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest(BLOCKED_SWIPE_TARGET_SELECTOR) !== null;
}

function isClickableControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest(CLICKABLE_CONTROL_SELECTOR) !== null;
}

/**
 * GPU-accelerated horizontal swipe pager hook for a 3-slot carousel track (`dir="ltr"`).
 * Uses direct DOM transform writes via requestAnimationFrame during drag for zero per-frame React renders.
 */
export function usePagerSwipe(options: UsePagerSwipeOptions): UsePagerSwipeResult {
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [isAnimating, setIsAnimating] = useState(false);

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const pageWidthRatio = options.pageWidthRatio ?? 1;
  const gapPx = options.gapPx ?? 0;
  const enableFirstTimeNudge = options.enableFirstTimeNudge ?? false;

  const isAnimatingRef = useRef(false);
  const needsTrackResetRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const pendingTransformPxRef = useRef<number | null>(null);
  const cleanupSettleRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nudgeRef = useRef<NudgeState>({
    delayTimer: null,
    springBackTimer: null,
    finishTimer: null,
    animating: false,
  });

  const dragRef = useRef<DragState>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    lastX: 0,
    axis: 'undecided',
    viewportWidth: 0,
    pageWidth: 0,
    step: 0,
    restOffset: 0,
    samples: [],
    capturedElement: null,
    hasCapture: false,
    startedOnControl: false,
  });

  const emitDebug = useCallback((info: PagerSwipeDebugEvent) => {
    optionsRef.current.onDebugEvent?.(info);
  }, []);

  const armClickSuppression = useCallback(() => {
    suppressNextClickRef.current = true;
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
  }, []);

  const scheduleClickSuppressionReset = useCallback(() => {
    if (!suppressNextClickRef.current) return;
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 0);
  }, []);

  const cancelPendingRaf = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingTransformPxRef.current = null;
  }, []);

  const releaseCaptureIfHeld = useCallback(() => {
    const drag = dragRef.current;
    if (drag.capturedElement) {
      try {
        if (drag.capturedElement.hasPointerCapture(drag.pointerId)) {
          drag.capturedElement.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore capture release errors on detached or synthetic pointer targets.
      }
      drag.capturedElement = null;
    }
    drag.hasCapture = false;
  }, []);

  const clearDragState = useCallback(() => {
    releaseCaptureIfHeld();
    dragRef.current.active = false;
    dragRef.current.pointerId = -1;
    dragRef.current.axis = 'undecided';
    dragRef.current.samples = [];
    dragRef.current.startedOnControl = false;
  }, [releaseCaptureIfHeld]);

  const cancelNudge = useCallback((resetTrackIfAnimating = true) => {
    const nudge = nudgeRef.current;
    if (nudge.delayTimer !== null) {
      clearTimeout(nudge.delayTimer);
      nudge.delayTimer = null;
    }
    if (nudge.springBackTimer !== null) {
      clearTimeout(nudge.springBackTimer);
      nudge.springBackTimer = null;
    }
    if (nudge.finishTimer !== null) {
      clearTimeout(nudge.finishTimer);
      nudge.finishTimer = null;
    }
    if (nudge.animating) {
      nudge.animating = false;
      if (resetTrackIfAnimating) {
        resetTrackToCenter(
          trackRef.current,
          optionsRef.current.pageWidthRatio ?? 1,
          optionsRef.current.gapPx ?? 0
        );
      }
    }
  }, []);

  // Keep the track centered at rest on initial mount and whenever layout metrics change while idle.
  useLayoutEffect(() => {
    if (!dragRef.current.active && !isAnimatingRef.current) {
      resetTrackToCenter(trackRef.current, pageWidthRatio, gapPx);
    }
  }, [pageWidthRatio, gapPx]);

  // Synchronously snap the track back to rest in the same commit as onNavigate so there is no flicker.
  useLayoutEffect(() => {
    if (!needsTrackResetRef.current) return;
    needsTrackResetRef.current = false;
    resetTrackToCenter(
      trackRef.current,
      optionsRef.current.pageWidthRatio ?? 1,
      optionsRef.current.gapPx ?? 0
    );
  }, [isAnimating]);

  const runSettleAnimation = useCallback(
    (
      decision: 'next' | 'prev' | 'stay',
      durationMs: number,
      metrics: PagerMetrics,
      currentOffsetDeltaPx: number
    ) => {
      cancelPendingRaf();

      if (cleanupSettleRef.current) {
        cleanupSettleRef.current();
        cleanupSettleRef.current = null;
      }

      const track = trackRef.current;
      const effectiveDuration = prefersReducedMotion() ? 0 : durationMs;
      const currentRatio = optionsRef.current.pageWidthRatio ?? 1;
      const currentGap = optionsRef.current.gapPx ?? 0;

      if (!track || effectiveDuration <= 0) {
        resetTrackToCenter(track, currentRatio, currentGap);
        isAnimatingRef.current = false;
        setIsAnimating(false);
        if (decision !== 'stay') {
          optionsRef.current.onNavigate(decision);
        }
        return;
      }

      // Skip transition when springing back from a zero-displacement drag (transitionend would not fire).
      if (decision === 'stay' && Math.abs(currentOffsetDeltaPx) < 0.5) {
        resetTrackToCenter(track, currentRatio, currentGap);
        isAnimatingRef.current = false;
        setIsAnimating(false);
        return;
      }

      const dirSign = getSwipeDirectionSign(optionsRef.current.isRtl);
      let targetTransform: string;
      if (decision === 'next') {
        const targetPx = metrics.restOffset + dirSign * metrics.step;
        targetTransform = `translate3d(${targetPx}px, 0, 0)`;
      } else if (decision === 'prev') {
        const targetPx = metrics.restOffset - dirSign * metrics.step;
        targetTransform = `translate3d(${targetPx}px, 0, 0)`;
      } else {
        targetTransform = `translate3d(${metrics.restOffset}px, 0, 0)`;
      }

      isAnimatingRef.current = true;
      setIsAnimating(true);

      let finished = false;
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        if (finished) return;
        finished = true;

        track.removeEventListener('transitionend', handleTransitionEnd);
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        cleanupSettleRef.current = null;

        isAnimatingRef.current = false;
        needsTrackResetRef.current = true;
        if (decision !== 'stay') {
          optionsRef.current.onNavigate(decision);
        }
        setIsAnimating(false);
      };

      const handleTransitionEnd = (event: TransitionEvent) => {
        if (event.target === track && event.propertyName === 'transform') {
          finish();
        }
      };

      cleanupSettleRef.current = () => {
        finished = true;
        track.removeEventListener('transitionend', handleTransitionEnd);
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
      };

      track.addEventListener('transitionend', handleTransitionEnd);
      fallbackTimer = setTimeout(finish, effectiveDuration + TRANSITION_FALLBACK_BUFFER_MS);

      track.style.willChange = 'transform';
      track.style.transition = `transform ${effectiveDuration}ms ${SETTLE_EASING}`;
      track.style.transform = targetTransform;
    },
    [cancelPendingRaf]
  );

  const abortDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag.active) return;

    const wasHorizontal = drag.axis === 'horizontal';
    const currentRatio = optionsRef.current.pageWidthRatio ?? 1;
    const currentGap = optionsRef.current.gapPx ?? 0;
    const viewportWidth = drag.viewportWidth || viewportRef.current?.clientWidth || 0;
    const metrics: PagerMetrics =
      drag.pageWidth > 0
        ? { pageWidth: drag.pageWidth, step: drag.step, restOffset: drag.restOffset }
        : computePagerMetrics(viewportWidth, currentRatio, currentGap);
    const rawDx = drag.lastX - drag.startX;
    const { isRtl, hasPrev, hasNext } = optionsRef.current;
    const resistedDx = applyEdgeResistance(rawDx, isRtl, hasPrev, hasNext);

    clearDragState();
    scheduleClickSuppressionReset();

    if (wasHorizontal && metrics.pageWidth > 0) {
      runSettleAnimation('stay', SETTLE_DURATION_MS, metrics, resistedDx);
    } else {
      cancelPendingRaf();
    }
  }, [cancelPendingRaf, clearDragState, runSettleAnimation, scheduleClickSuppressionReset]);

  const triggerSlide = useCallback(
    (direction: 'prev' | 'next') => {
      const { enabled, hasPrev, hasNext } = optionsRef.current;
      if (!enabled || isAnimatingRef.current || dragRef.current.active) {
        return;
      }
      if (direction === 'prev' && !hasPrev) return;
      if (direction === 'next' && !hasNext) return;

      cancelNudge(true);

      const track = trackRef.current;
      const viewportWidth = viewportRef.current?.clientWidth ?? 0;
      const currentRatio = optionsRef.current.pageWidthRatio ?? 1;
      const currentGap = optionsRef.current.gapPx ?? 0;
      const metrics = computePagerMetrics(viewportWidth, currentRatio, currentGap);

      if (!track || metrics.pageWidth <= 0 || prefersReducedMotion()) {
        resetTrackToCenter(track, currentRatio, currentGap);
        optionsRef.current.onNavigate(direction);
        return;
      }

      // Establish pixel-exact starting position before transitioning to the target slot.
      track.style.willChange = 'transform';
      track.style.transition = 'none';
      track.style.transform = `translate3d(${metrics.restOffset}px, 0, 0)`;
      // Force layout so the browser commits the starting transform before animating.
      void track.offsetWidth;

      runSettleAnimation(direction, TRIGGER_SLIDE_DURATION_MS, metrics, metrics.step);
    },
    [cancelNudge, runSettleAnimation]
  );

  const onPointerDown = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      if (!optionsRef.current.enabled || isAnimatingRef.current || dragRef.current.active) {
        return;
      }
      cancelNudge(true);
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      if (isBlockedSwipeTarget(e.target)) {
        return;
      }

      const viewportWidth = viewportRef.current?.clientWidth ?? 0;
      if (viewportWidth <= 0) {
        return;
      }

      const metrics = computePagerMetrics(
        viewportWidth,
        optionsRef.current.pageWidthRatio ?? 1,
        optionsRef.current.gapPx ?? 0
      );

      const startedOnControl = isClickableControl(e.target);
      let capturedElement: HTMLDivElement | null = null;
      let hasCapture = false;

      // Capture touch drags immediately on non-button surfaces so browsers cannot cancel the gesture.
      // For buttons/chips, defer capture until horizontal lock so normal taps always deliver click.
      if (e.pointerType === 'touch' && !startedOnControl) {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
          capturedElement = e.currentTarget;
          hasCapture = true;
        } catch {
          // Ignore pointer capture failures on unsupported or synthetic events.
        }
      }

      const now = e.timeStamp || performance.now();
      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        axis: 'undecided',
        viewportWidth,
        pageWidth: metrics.pageWidth,
        step: metrics.step,
        restOffset: metrics.restOffset,
        samples: [{ x: e.clientX, t: now }],
        capturedElement,
        hasCapture,
        startedOnControl,
      };

      emitDebug({
        event: 'pointerdown',
        axis: 'undecided',
        dx: 0,
        dy: 0,
        captured: hasCapture,
      });
    },
    [cancelNudge, emitDebug]
  );

  const onPointerMove = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      const drag = dragRef.current;
      if (!drag.active || e.pointerId !== drag.pointerId) {
        return;
      }

      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;

      if (drag.axis === 'vertical') {
        return;
      }

      if (drag.axis === 'undecided') {
        const nextAxis = decideAxisLock(dx, dy);
        if (nextAxis === 'undecided') {
          return;
        }

        if (nextAxis === 'vertical') {
          drag.axis = 'vertical';
          releaseCaptureIfHeld();
          drag.active = false;
          emitDebug({
            event: 'axis-lock',
            axis: 'vertical',
            dx,
            dy,
            captured: false,
          });
          return;
        }

        drag.axis = 'horizontal';
        if (!drag.hasCapture) {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.capturedElement = e.currentTarget;
            drag.hasCapture = true;
          } catch {
            // Ignore pointer capture failures on unsupported or synthetic events.
          }
        }
        if (drag.startedOnControl) {
          armClickSuppression();
        }

        const track = trackRef.current;
        if (track) {
          track.style.willChange = 'transform';
          track.style.transition = 'none';
        }

        emitDebug({
          event: 'axis-lock',
          axis: 'horizontal',
          dx,
          dy,
          captured: drag.hasCapture,
        });
      }

      drag.lastX = e.clientX;
      const now = e.timeStamp || performance.now();
      drag.samples.push({ x: e.clientX, t: now });
      const cutoff = now - VELOCITY_WINDOW_MS;
      while (drag.samples.length > 1 && drag.samples[0].t < cutoff) {
        drag.samples.shift();
      }

      const { isRtl, hasPrev, hasNext } = optionsRef.current;
      const resistedDx = applyEdgeResistance(dx, isRtl, hasPrev, hasNext);
      pendingTransformPxRef.current = drag.restOffset + resistedDx;

      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          const track = trackRef.current;
          const offsetPx = pendingTransformPxRef.current;
          if (track && offsetPx !== null) {
            track.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
          }
        });
      }
    },
    [armClickSuppression, emitDebug, releaseCaptureIfHeld]
  );

  const onPointerUp = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      const drag = dragRef.current;
      if (!drag.active || e.pointerId !== drag.pointerId) {
        return;
      }

      const wasHorizontal = drag.axis === 'horizontal';
      const metrics: PagerMetrics = {
        pageWidth: drag.pageWidth,
        step: drag.step,
        restOffset: drag.restOffset,
      };
      const rawDx = e.clientX - drag.startX;
      const rawDy = e.clientY - drag.startY;
      const now = e.timeStamp || performance.now();

      emitDebug({
        event: 'pointerup',
        axis: drag.axis,
        dx: rawDx,
        dy: rawDy,
        captured: drag.hasCapture,
      });

      drag.samples.push({ x: e.clientX, t: now });
      const cutoff = now - VELOCITY_WINDOW_MS;
      while (drag.samples.length > 1 && drag.samples[0].t < cutoff) {
        drag.samples.shift();
      }
      const velocityPxPerMs = computeVelocityPxPerMs(drag.samples);

      clearDragState();
      scheduleClickSuppressionReset();

      if (!wasHorizontal) {
        return;
      }

      const { isRtl, hasPrev, hasNext } = optionsRef.current;
      const resistedDx = applyEdgeResistance(rawDx, isRtl, hasPrev, hasNext);
      const decision = decideSwipeCommit({
        dragDelta: rawDx,
        pageWidth: metrics.pageWidth,
        velocityPxPerMs,
        isRtl,
        hasPrev,
        hasNext,
      });

      if (decision === 'next' || decision === 'prev') {
        markSwipeHintSeen();
      }

      runSettleAnimation(decision, SETTLE_DURATION_MS, metrics, resistedDx);
    },
    [clearDragState, emitDebug, runSettleAnimation, scheduleClickSuppressionReset]
  );

  const onPointerCancel = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      const drag = dragRef.current;
      if (!drag.active || e.pointerId !== drag.pointerId) {
        return;
      }

      let captureLost = !drag.hasCapture;
      if (drag.hasCapture && drag.capturedElement) {
        try {
          if (
            typeof drag.capturedElement.hasPointerCapture === 'function' &&
            !drag.capturedElement.hasPointerCapture(e.pointerId)
          ) {
            captureLost = true;
          }
        } catch {
          // Keep tracked drag.hasCapture when synthetic targets do not support hasPointerCapture.
        }
      }

      emitDebug({
        event: 'pointercancel',
        axis: drag.axis,
        dx: e.clientX - drag.startX,
        dy: e.clientY - drag.startY,
        captured: !captureLost,
      });

      // Keep tracking an active captured horizontal drag; only abort if undecided without capture or capture was lost.
      if (drag.axis === 'horizontal' && !captureLost) {
        return;
      }

      if ((drag.axis === 'undecided' && captureLost) || captureLost) {
        abortDrag();
      }
    },
    [abortDrag, emitDebug]
  );

  const onLostPointerCapture = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      const drag = dragRef.current;
      if (!drag.active || e.pointerId !== drag.pointerId) {
        return;
      }

      drag.hasCapture = false;
      drag.capturedElement = null;

      emitDebug({
        event: 'lostpointercapture',
        axis: drag.axis,
        dx: e.clientX - drag.startX,
        dy: e.clientY - drag.startY,
        captured: false,
      });

      abortDrag();
    },
    [abortDrag, emitDebug]
  );

  // Suppress trailing click events after a horizontal drag that started on a button or chip.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !options.enabled) return;

    const handleCaptureClick = (event: MouseEvent) => {
      if (!suppressNextClickRef.current) return;
      suppressNextClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      event.preventDefault();
      event.stopPropagation();
    };

    viewport.addEventListener('click', handleCaptureClick, true);
    return () => {
      viewport.removeEventListener('click', handleCaptureClick, true);
    };
  }, [options.enabled]);

  // Touch-event fallback for older browsers without PointerEvent support.
  useEffect(() => {
    if (typeof window === 'undefined' || 'PointerEvent' in window) {
      return;
    }
    const viewport = viewportRef.current;
    if (!viewport || !options.enabled) {
      return;
    }

    const findTrackedTouch = (touches: TouchList, id: number): Touch | null => {
      for (let i = 0; i < touches.length; i += 1) {
        const touch = touches.item(i);
        if (touch && touch.identifier === id) {
          return touch;
        }
      }
      return null;
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (!optionsRef.current.enabled || isAnimatingRef.current || dragRef.current.active) {
        return;
      }
      cancelNudge(true);
      if (e.touches.length !== 1) {
        return;
      }
      if (isBlockedSwipeTarget(e.target)) {
        return;
      }

      const viewportWidth = viewport.clientWidth;
      if (viewportWidth <= 0) {
        return;
      }

      const touch = e.touches.item(0);
      if (!touch) return;

      const metrics = computePagerMetrics(
        viewportWidth,
        optionsRef.current.pageWidthRatio ?? 1,
        optionsRef.current.gapPx ?? 0
      );

      const now = e.timeStamp || performance.now();
      dragRef.current = {
        active: true,
        pointerId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        axis: 'undecided',
        viewportWidth,
        pageWidth: metrics.pageWidth,
        step: metrics.step,
        restOffset: metrics.restOffset,
        samples: [{ x: touch.clientX, t: now }],
        capturedElement: null,
        hasCapture: false,
        startedOnControl: isClickableControl(e.target),
      };

      emitDebug({
        event: 'touchstart',
        axis: 'undecided',
        dx: 0,
        dy: 0,
        captured: false,
      });
    };

    const handleTouchMove = (e: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag.active) return;

      const touch = findTrackedTouch(e.touches, drag.pointerId);
      if (!touch) return;

      const dx = touch.clientX - drag.startX;
      const dy = touch.clientY - drag.startY;

      if (drag.axis === 'vertical') {
        return;
      }

      if (drag.axis === 'undecided') {
        const nextAxis = decideAxisLock(dx, dy);
        if (nextAxis === 'undecided') {
          return;
        }
        if (nextAxis === 'vertical') {
          drag.axis = 'vertical';
          drag.active = false;
          emitDebug({
            event: 'axis-lock',
            axis: 'vertical',
            dx,
            dy,
            captured: false,
          });
          return;
        }

        drag.axis = 'horizontal';
        if (drag.startedOnControl) {
          armClickSuppression();
        }
        const track = trackRef.current;
        if (track) {
          track.style.willChange = 'transform';
          track.style.transition = 'none';
        }
        emitDebug({
          event: 'axis-lock',
          axis: 'horizontal',
          dx,
          dy,
          captured: false,
        });
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      drag.lastX = touch.clientX;
      const now = e.timeStamp || performance.now();
      drag.samples.push({ x: touch.clientX, t: now });
      const cutoff = now - VELOCITY_WINDOW_MS;
      while (drag.samples.length > 1 && drag.samples[0].t < cutoff) {
        drag.samples.shift();
      }

      const { isRtl, hasPrev, hasNext } = optionsRef.current;
      const resistedDx = applyEdgeResistance(dx, isRtl, hasPrev, hasNext);
      pendingTransformPxRef.current = drag.restOffset + resistedDx;

      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          const track = trackRef.current;
          const offsetPx = pendingTransformPxRef.current;
          if (track && offsetPx !== null) {
            track.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
          }
        });
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag.active) return;

      const touch = findTrackedTouch(e.changedTouches, drag.pointerId);
      if (!touch) return;

      const wasHorizontal = drag.axis === 'horizontal';
      const metrics: PagerMetrics = {
        pageWidth: drag.pageWidth,
        step: drag.step,
        restOffset: drag.restOffset,
      };
      const rawDx = touch.clientX - drag.startX;
      const rawDy = touch.clientY - drag.startY;
      const now = e.timeStamp || performance.now();

      emitDebug({
        event: 'touchend',
        axis: drag.axis,
        dx: rawDx,
        dy: rawDy,
        captured: false,
      });

      drag.samples.push({ x: touch.clientX, t: now });
      const cutoff = now - VELOCITY_WINDOW_MS;
      while (drag.samples.length > 1 && drag.samples[0].t < cutoff) {
        drag.samples.shift();
      }
      const velocityPxPerMs = computeVelocityPxPerMs(drag.samples);

      clearDragState();
      scheduleClickSuppressionReset();

      if (!wasHorizontal) {
        return;
      }

      const { isRtl, hasPrev, hasNext } = optionsRef.current;
      const resistedDx = applyEdgeResistance(rawDx, isRtl, hasPrev, hasNext);
      const decision = decideSwipeCommit({
        dragDelta: rawDx,
        pageWidth: metrics.pageWidth,
        velocityPxPerMs,
        isRtl,
        hasPrev,
        hasNext,
      });

      if (decision === 'next' || decision === 'prev') {
        markSwipeHintSeen();
      }

      runSettleAnimation(decision, SETTLE_DURATION_MS, metrics, resistedDx);
    };

    const handleTouchCancel = () => {
      if (dragRef.current.active) {
        emitDebug({
          event: 'touchcancel',
          axis: dragRef.current.axis,
          dx: dragRef.current.lastX - dragRef.current.startX,
          dy: 0,
          captured: false,
        });
        abortDrag();
      }
    };

    viewport.addEventListener('touchstart', handleTouchStart, { passive: true });
    viewport.addEventListener('touchmove', handleTouchMove, { passive: false });
    viewport.addEventListener('touchend', handleTouchEnd, { passive: true });
    viewport.addEventListener('touchcancel', handleTouchCancel, { passive: true });

    return () => {
      viewport.removeEventListener('touchstart', handleTouchStart);
      viewport.removeEventListener('touchmove', handleTouchMove);
      viewport.removeEventListener('touchend', handleTouchEnd);
      viewport.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, [
    abortDrag,
    armClickSuppression,
    cancelNudge,
    clearDragState,
    emitDebug,
    options.enabled,
    runSettleAnimation,
    scheduleClickSuppressionReset,
  ]);

  // First-time nudge animation hinting horizontal swipe affordance once per user.
  useEffect(() => {
    if (!options.enabled || !enableFirstTimeNudge || (!options.hasNext && !options.hasPrev)) {
      return;
    }
    if (hasSeenSwipeHint()) {
      return;
    }
    if (prefersReducedMotion()) {
      markSwipeHintSeen();
      return;
    }

    nudgeRef.current.delayTimer = setTimeout(() => {
      nudgeRef.current.delayTimer = null;
      if (hasSeenSwipeHint() || dragRef.current.active || isAnimatingRef.current) {
        return;
      }

      const viewport = viewportRef.current;
      const track = trackRef.current;
      if (!viewport || !track) {
        return;
      }

      const viewportWidth = viewport.clientWidth;
      if (viewportWidth <= 0) {
        return;
      }

      const metrics = computePagerMetrics(viewportWidth, pageWidthRatio, gapPx);
      const dirSign = getSwipeDirectionSign(options.isRtl);
      const nudgeSign = options.hasNext ? dirSign : -dirSign;
      const nudgeX = metrics.restOffset + nudgeSign * metrics.step * NUDGE_OFFSET_RATIO;

      nudgeRef.current.animating = true;
      track.style.willChange = 'transform';
      track.style.transition = `transform ${NUDGE_OUT_DURATION_MS}ms ${SETTLE_EASING}`;
      track.style.transform = `translate3d(${nudgeX}px, 0, 0)`;

      nudgeRef.current.springBackTimer = setTimeout(() => {
        nudgeRef.current.springBackTimer = null;
        if (!nudgeRef.current.animating || dragRef.current.active || isAnimatingRef.current) {
          return;
        }
        const activeTrack = trackRef.current;
        if (!activeTrack) {
          nudgeRef.current.animating = false;
          return;
        }

        activeTrack.style.transition = `transform ${NUDGE_SPRING_BACK_DURATION_MS}ms ${SETTLE_EASING}`;
        activeTrack.style.transform = getRestTransformCss(pageWidthRatio, gapPx);

        nudgeRef.current.finishTimer = setTimeout(() => {
          nudgeRef.current.finishTimer = null;
          nudgeRef.current.animating = false;
          const settledTrack = trackRef.current;
          if (settledTrack && !dragRef.current.active && !isAnimatingRef.current) {
            settledTrack.style.transition = 'none';
            settledTrack.style.willChange = '';
          }
          markSwipeHintSeen();
        }, NUDGE_FINISH_DELAY_MS);
      }, NUDGE_SPRING_BACK_DELAY_MS);
    }, NUDGE_DELAY_MS);

    return () => {
      cancelNudge(true);
    };
  }, [
    cancelNudge,
    enableFirstTimeNudge,
    gapPx,
    options.enabled,
    options.hasNext,
    options.hasPrev,
    options.isRtl,
    pageWidthRatio,
  ]);

  // Abort active drag if pager becomes disabled.
  useEffect(() => {
    if (!options.enabled && dragRef.current.active) {
      abortDrag();
    }
  }, [options.enabled, abortDrag]);

  // Abort active drag on orientation change or width-changing resize (ignore height-only URL bar/keyboard resizes).
  useEffect(() => {
    if (!options.enabled) return;

    const handleOrientationChange = () => {
      if (dragRef.current.active) {
        abortDrag();
      }
    };

    const handleResize = () => {
      const drag = dragRef.current;
      if (!drag.active) return;

      const currentWidth = viewportRef.current?.clientWidth || window.innerWidth;
      if (Math.abs(currentWidth - drag.viewportWidth) > 2) {
        abortDrag();
      }
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleOrientationChange);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleOrientationChange);
    };
  }, [options.enabled, abortDrag]);

  // Clean up any pending animation frames, listeners, or timers on unmount.
  useEffect(() => {
    return () => {
      cancelPendingRaf();
      cancelNudge(false);
      if (suppressClickTimerRef.current !== null) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      if (cleanupSettleRef.current) {
        cleanupSettleRef.current();
        cleanupSettleRef.current = null;
      }
      clearDragState();
    };
  }, [cancelNudge, cancelPendingRaf, clearDragState]);

  const pointerHandlers = useMemo(
    () => ({
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
    }),
    [onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture]
  );

  return {
    viewportRef,
    trackRef,
    isAnimating,
    triggerSlide,
    pointerHandlers,
  };
}
