// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import {
  applyEdgeResistance,
  computePagerMetrics,
  decideAxisLock,
  decideSwipeCommit,
  DEFAULT_PEEK_GAP_PX,
  DEFAULT_PEEK_PAGE_WIDTH_RATIO,
  DISH_SWIPE_HINT_STORAGE_KEY,
  getAllDishesNavList,
  getRestTransformCss,
  getSwipeDirectionSign,
  usePagerSwipe,
  type UsePagerSwipeOptions,
} from '../src/hooks/usePagerSwipe.js';
import {
  getBackButtonStackSize,
  resetBackButtonStackForTest,
  useBackButton,
} from '../src/hooks/useBackButton.js';
import { AccessibleModal } from '../src/components/AccessibleModal.js';
import type { Category, MenuItem } from '../shared/types.js';

function makeDish(overrides: Partial<MenuItem> & { id: string; category: Category }): MenuItem {
  return {
    name: `Dish ${overrides.id}`,
    name_en: `Dish ${overrides.id}`,
    description: 'Description',
    description_en: 'Description',
    price: 100,
    unit_type: 'tray',
    serves_min: 6,
    serves_max: 8,
    image_url: 'https://example.com/dish.jpg',
    is_premium: false,
    tags: [],
    availability_status: true,
    ...overrides,
  };
}

interface MockHistoryController {
  readonly pushCount: number;
  readonly backCount: number;
  readonly depth: number;
  simulateUserBack: () => Promise<void>;
  flush: () => Promise<void>;
  restore: () => void;
}

function installMockHistory(): MockHistoryController {
  const originalHistory = window.history;
  const entries: unknown[] = [{ initial: true }];
  let index = 0;
  let pushCount = 0;
  let backCount = 0;
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  const dispatchPopState = () => {
    const event = new PopStateEvent('popstate', { state: entries[index] });
    window.dispatchEvent(event);
  };

  const mockHistory = {
    get length() {
      return index + 1;
    },
    get state() {
      return entries[index];
    },
    scrollRestoration: 'auto' as ScrollRestoration,
    pushState(data: unknown) {
      pushCount += 1;
      entries.splice(index + 1);
      entries.push(data);
      index = entries.length - 1;
    },
    replaceState(data: unknown) {
      entries[index] = data;
    },
    back() {
      backCount += 1;
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        if (index > 0) {
          index -= 1;
        }
        dispatchPopState();
      }, 0);
      pendingTimers.add(timer);
    },
    forward() {
      if (index < entries.length - 1) {
        index += 1;
        dispatchPopState();
      }
    },
    go(delta?: number) {
      if (delta === -1) {
        this.back();
      }
    },
  };

  Object.defineProperty(window, 'history', {
    configurable: true,
    value: mockHistory,
  });

  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
      await Promise.resolve();
    });
  };

  const simulateUserBack = async () => {
    await act(async () => {
      if (index > 0) {
        index -= 1;
      }
      dispatchPopState();
      await Promise.resolve();
    });
    await flush();
  };

  return {
    get pushCount() {
      return pushCount;
    },
    get backCount() {
      return backCount;
    },
    get depth() {
      return index;
    },
    simulateUserBack,
    flush,
    restore() {
      for (const timer of pendingTimers) {
        clearTimeout(timer);
      }
      pendingTimers.clear();
      Object.defineProperty(window, 'history', {
        configurable: true,
        value: originalHistory,
      });
    },
  };
}

interface ModalHarnessProps {
  isOpen: boolean;
  onClose: () => void;
}

const ModalHarness: React.FC<ModalHarnessProps> = ({ isOpen, onClose }) => {
  useBackButton(isOpen, onClose);
  return null;
};

interface StackedHarnessProps {
  dishOpen: boolean;
  zoomOpen: boolean;
  onCloseDish: () => void;
  onCloseZoom: () => void;
}

const StackedHarness: React.FC<StackedHarnessProps> = ({
  dishOpen,
  zoomOpen,
  onCloseDish,
  onCloseZoom,
}) => {
  useBackButton(dishOpen, onCloseDish);
  useBackButton(zoomOpen, onCloseZoom);
  return null;
};

describe('decideAxisLock', () => {
  it('locks horizontal for pure horizontal drags', () => {
    expect(decideAxisLock(10, 2)).toBe('horizontal');
    expect(decideAxisLock(-10, 3)).toBe('horizontal');
  });

  it('locks horizontal for diagonal thumb arcs', () => {
    expect(decideAxisLock(10, 11)).toBe('horizontal');
    expect(decideAxisLock(-12, 12)).toBe('horizontal');
  });

  it('locks vertical for mostly vertical drags', () => {
    expect(decideAxisLock(4, 14)).toBe('vertical');
    expect(decideAxisLock(8, 15)).toBe('vertical');
  });

  it('stays undecided for small movements', () => {
    expect(decideAxisLock(3, 4)).toBe('undecided');
    expect(decideAxisLock(5, 8)).toBe('undecided');
  });
});

describe('getSwipeDirectionSign', () => {
  it('returns 1 for RTL and -1 for LTR', () => {
    expect(getSwipeDirectionSign(true)).toBe(1);
    expect(getSwipeDirectionSign(false)).toBe(-1);
  });
});

describe('applyEdgeResistance', () => {
  it('applies 0.35 resistance in RTL only when dragging past a missing neighbor', () => {
    expect(applyEdgeResistance(100, true, true, false)).toBeCloseTo(35, 5);
    expect(applyEdgeResistance(100, true, false, true)).toBe(100);
    expect(applyEdgeResistance(-100, true, false, true)).toBeCloseTo(-35, 5);
    expect(applyEdgeResistance(-100, true, true, false)).toBe(-100);
  });

  it('mirrors edge resistance in LTR', () => {
    expect(applyEdgeResistance(-100, false, true, false)).toBeCloseTo(-35, 5);
    expect(applyEdgeResistance(-100, false, false, true)).toBe(-100);
    expect(applyEdgeResistance(100, false, false, true)).toBeCloseTo(35, 5);
    expect(applyEdgeResistance(100, false, true, false)).toBe(100);
  });
});

describe('decideSwipeCommit', () => {
  const pageWidth = 400;

  it('commits next or prev when drag distance exceeds 25% of width in both RTL and LTR', () => {
    // RTL: right (+dx) -> next, left (-dx) -> prev
    expect(
      decideSwipeCommit({
        dragDelta: 110,
        pageWidth,
        velocityPxPerMs: 0.1,
        isRtl: true,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('next');

    expect(
      decideSwipeCommit({
        dragDelta: -110,
        pageWidth,
        velocityPxPerMs: -0.1,
        isRtl: true,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('prev');

    // LTR: left (-dx) -> next, right (+dx) -> prev
    expect(
      decideSwipeCommit({
        dragDelta: -110,
        pageWidth,
        velocityPxPerMs: -0.1,
        isRtl: false,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('next');

    expect(
      decideSwipeCommit({
        dragDelta: 110,
        pageWidth,
        velocityPxPerMs: 0.1,
        isRtl: false,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('prev');
  });

  it('commits next or prev on a fast flick (|velocity| > 0.4 px/ms) under 25% distance', () => {
    // RTL fast flicks
    expect(
      decideSwipeCommit({
        dragDelta: 40,
        pageWidth,
        velocityPxPerMs: 0.55,
        isRtl: true,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('next');

    expect(
      decideSwipeCommit({
        dragDelta: -40,
        pageWidth,
        velocityPxPerMs: -0.55,
        isRtl: true,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('prev');

    // LTR fast flicks
    expect(
      decideSwipeCommit({
        dragDelta: -40,
        pageWidth,
        velocityPxPerMs: -0.55,
        isRtl: false,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('next');

    expect(
      decideSwipeCommit({
        dragDelta: 40,
        pageWidth,
        velocityPxPerMs: 0.55,
        isRtl: false,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('prev');
  });

  it('returns stay for short slow drags', () => {
    expect(
      decideSwipeCommit({
        dragDelta: 50,
        pageWidth,
        velocityPxPerMs: 0.15,
        isRtl: true,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('stay');

    expect(
      decideSwipeCommit({
        dragDelta: -50,
        pageWidth,
        velocityPxPerMs: -0.15,
        isRtl: false,
        hasPrev: true,
        hasNext: true,
      })
    ).toBe('stay');
  });

  it('always returns stay when the target neighbor is missing, even with huge distance and velocity', () => {
    expect(
      decideSwipeCommit({
        dragDelta: 350,
        pageWidth,
        velocityPxPerMs: 2.5,
        isRtl: true,
        hasPrev: true,
        hasNext: false,
      })
    ).toBe('stay');

    expect(
      decideSwipeCommit({
        dragDelta: -350,
        pageWidth,
        velocityPxPerMs: -2.5,
        isRtl: true,
        hasPrev: false,
        hasNext: true,
      })
    ).toBe('stay');

    expect(
      decideSwipeCommit({
        dragDelta: -350,
        pageWidth,
        velocityPxPerMs: -2.5,
        isRtl: false,
        hasPrev: true,
        hasNext: false,
      })
    ).toBe('stay');

    expect(
      decideSwipeCommit({
        dragDelta: 350,
        pageWidth,
        velocityPxPerMs: 2.5,
        isRtl: false,
        hasPrev: false,
        hasNext: true,
      })
    ).toBe('stay');
  });
});

describe('getAllDishesNavList', () => {
  const salad1 = makeDish({ id: 's1', category: 'Salads' });
  const saladOut = makeDish({ id: 's-out', category: 'Salads', availability_status: false });
  const salad2 = makeDish({ id: 's2', category: 'Salads' });
  const pastry1 = makeDish({ id: 'p1', category: 'Pastries' });
  const dessert1 = makeDish({ id: 'ds1', category: 'Desserts' });
  const dessert2 = makeDish({ id: 'ds2', category: 'Desserts' });
  const filteredOutSalad = makeDish({ id: 's-filtered', category: 'Salads' });

  const categoryOrder: Category[] = ['Salads', 'Dips', 'Pastries', 'Desserts'];
  const grouped: Partial<Record<Category, MenuItem[]>> = {
    Salads: [salad1, saladOut, salad2],
    Dips: [],
    Pastries: [pastry1],
    Desserts: [dessert1, dessert2],
  };

  it('flattens available dishes across multiple categories in order, skipping empty categories and unavailable dishes', () => {
    const result = getAllDishesNavList(grouped, categoryOrder, pastry1);
    expect(result.items.map((i) => i.id)).toEqual(['s1', 's2', 'p1', 'ds1', 'ds2']);
    expect(result.currentIndex).toBe(2);
    expect(result.prevItem?.id).toBe('s2');
    expect(result.nextItem?.id).toBe('ds1');
  });

  it('crosses category boundaries forward and backward, skipping empty categories in between', () => {
    const atEndOfSalads = getAllDishesNavList(grouped, categoryOrder, salad2);
    expect(atEndOfSalads.currentIndex).toBe(1);
    expect(atEndOfSalads.prevItem?.id).toBe('s1');
    expect(atEndOfSalads.nextItem?.id).toBe('p1');

    const atStartOfPastries = getAllDishesNavList(grouped, categoryOrder, pastry1);
    expect(atStartOfPastries.prevItem?.id).toBe('s2');
    expect(atStartOfPastries.nextItem?.id).toBe('ds1');

    const atStartOfDesserts = getAllDishesNavList(grouped, categoryOrder, dessert1);
    expect(atStartOfDesserts.prevItem?.id).toBe('p1');
    expect(atStartOfDesserts.nextItem?.id).toBe('ds2');
  });

  it('handles very first dish with prevItem null and very last dish with nextItem null', () => {
    const first = getAllDishesNavList(grouped, categoryOrder, salad1);
    expect(first.currentIndex).toBe(0);
    expect(first.prevItem).toBeNull();
    expect(first.nextItem?.id).toBe('s2');

    const last = getAllDishesNavList(grouped, categoryOrder, dessert2);
    expect(last.currentIndex).toBe(4);
    expect(last.prevItem?.id).toBe('ds1');
    expect(last.nextItem).toBeNull();
  });

  it('handles single-dish total with both neighbors null', () => {
    const soloGrouped: Partial<Record<Category, MenuItem[]>> = {
      Salads: [saladOut],
      Dips: [],
      Pastries: [pastry1],
    };
    const result = getAllDishesNavList(soloGrouped, categoryOrder, pastry1);
    expect(result.items.map((i) => i.id)).toEqual(['p1']);
    expect(result.currentIndex).toBe(0);
    expect(result.prevItem).toBeNull();
    expect(result.nextItem).toBeNull();
  });

  it('handles missing or filtered-out current item safely', () => {
    const result = getAllDishesNavList(grouped, categoryOrder, filteredOutSalad);
    expect(result.currentIndex).toBe(-1);
    expect(result.prevItem).toBeNull();
    expect(result.nextItem).toBeNull();
  });
});

describe('useBackButton history stack', () => {
  let mockHistory: MockHistoryController;

  beforeEach(() => {
    resetBackButtonStackForTest();
    mockHistory = installMockHistory();
  });

  afterEach(() => {
    cleanup();
    resetBackButtonStackForTest();
    mockHistory.restore();
  });

  it('single modal: open pushes 1 entry; Back closes modal without calling history.back()', async () => {
    const initialLength = window.history.length;
    const onClose = vi.fn();

    const { rerender } = render(
      React.createElement(ModalHarness, { isOpen: true, onClose })
    );
    await mockHistory.flush();

    expect(window.history.length).toBe(initialLength + 1);
    expect(mockHistory.pushCount).toBe(1);
    expect(getBackButtonStackSize()).toBe(1);

    await mockHistory.simulateUserBack();
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(React.createElement(ModalHarness, { isOpen: false, onClose }));
    await mockHistory.flush();

    expect(mockHistory.backCount).toBe(0);
    expect(window.history.length).toBe(initialLength);
    expect(getBackButtonStackSize()).toBe(0);
  });

  it('single modal closed programmatically (X): pops entry via history.back() and ignores resulting popstate', async () => {
    const initialLength = window.history.length;
    const onClose = vi.fn();

    const { rerender } = render(
      React.createElement(ModalHarness, { isOpen: true, onClose })
    );
    await mockHistory.flush();

    expect(window.history.length).toBe(initialLength + 1);

    rerender(React.createElement(ModalHarness, { isOpen: false, onClose }));
    await mockHistory.flush();

    expect(mockHistory.backCount).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(window.history.length).toBe(initialLength);
    expect(getBackButtonStackSize()).toBe(0);
  });

  it('React 18 StrictMode double-effect: pushes exactly 1 entry and calls history.back() 0 times', async () => {
    const initialLength = window.history.length;
    const onClose = vi.fn();

    render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(ModalHarness, { isOpen: true, onClose })
      )
    );
    await mockHistory.flush();

    expect(mockHistory.pushCount).toBe(1);
    expect(mockHistory.backCount).toBe(0);
    expect(window.history.length).toBe(initialLength + 1);
    expect(getBackButtonStackSize()).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stacked modals (Dish + Zoom): Back closes Zoom first, then Dish on second Back', async () => {
    const initialLength = window.history.length;
    const onCloseDish = vi.fn();
    const onCloseZoom = vi.fn();

    const { rerender } = render(
      React.createElement(StackedHarness, {
        dishOpen: true,
        zoomOpen: false,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();
    expect(window.history.length).toBe(initialLength + 1);

    rerender(
      React.createElement(StackedHarness, {
        dishOpen: true,
        zoomOpen: true,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();
    expect(window.history.length).toBe(initialLength + 2);
    expect(getBackButtonStackSize()).toBe(2);

    // First Back closes Zoom only
    await mockHistory.simulateUserBack();
    expect(onCloseZoom).toHaveBeenCalledTimes(1);
    expect(onCloseDish).not.toHaveBeenCalled();

    rerender(
      React.createElement(StackedHarness, {
        dishOpen: true,
        zoomOpen: false,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();
    expect(window.history.length).toBe(initialLength + 1);
    expect(getBackButtonStackSize()).toBe(1);

    // Second Back closes Dish
    await mockHistory.simulateUserBack();
    expect(onCloseDish).toHaveBeenCalledTimes(1);

    rerender(
      React.createElement(StackedHarness, {
        dishOpen: false,
        zoomOpen: false,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();
    expect(window.history.length).toBe(initialLength);
    expect(getBackButtonStackSize()).toBe(0);
    expect(mockHistory.backCount).toBe(0);
  });

  it('stacked modals: closing Zoom via X keeps Dish open, then Back closes Dish', async () => {
    const initialLength = window.history.length;
    const onCloseDish = vi.fn();
    const onCloseZoom = vi.fn();

    const { rerender } = render(
      React.createElement(StackedHarness, {
        dishOpen: true,
        zoomOpen: false,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();

    rerender(
      React.createElement(StackedHarness, {
        dishOpen: true,
        zoomOpen: true,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();
    expect(window.history.length).toBe(initialLength + 2);

    // Programmatically close Zoom via X
    rerender(
      React.createElement(StackedHarness, {
        dishOpen: true,
        zoomOpen: false,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();

    expect(onCloseDish).not.toHaveBeenCalled();
    expect(onCloseZoom).not.toHaveBeenCalled();
    expect(mockHistory.backCount).toBe(1);
    expect(window.history.length).toBe(initialLength + 1);
    expect(getBackButtonStackSize()).toBe(1);

    // Back now closes Dish
    await mockHistory.simulateUserBack();
    expect(onCloseDish).toHaveBeenCalledTimes(1);

    rerender(
      React.createElement(StackedHarness, {
        dishOpen: false,
        zoomOpen: false,
        onCloseDish,
        onCloseZoom,
      })
    );
    await mockHistory.flush();
    expect(window.history.length).toBe(initialLength);
    expect(getBackButtonStackSize()).toBe(0);
  });

  it('rapid open/close 10 times leaves net history length unchanged and stack size 0', async () => {
    const initialLength = window.history.length;
    const onClose = vi.fn();

    const { rerender } = render(
      React.createElement(ModalHarness, { isOpen: false, onClose })
    );

    for (let i = 0; i < 10; i += 1) {
      rerender(React.createElement(ModalHarness, { isOpen: true, onClose }));
      await mockHistory.flush();
      rerender(React.createElement(ModalHarness, { isOpen: false, onClose }));
      await mockHistory.flush();
    }

    expect(window.history.length).toBe(initialLength);
    expect(getBackButtonStackSize()).toBe(0);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('AccessibleModal initialFocus', () => {
  let mockHistory: MockHistoryController;

  beforeEach(() => {
    resetBackButtonStackForTest();
    mockHistory = installMockHistory();
  });

  afterEach(() => {
    cleanup();
    resetBackButtonStackForTest();
    mockHistory.restore();
  });

  it('focuses the title heading instead of textarea when initialFocus="title"', async () => {
    render(
      React.createElement(AccessibleModal, {
        isOpen: true,
        onClose: vi.fn(),
        titleId: 'test-dish-title',
        initialFocus: 'title',
        children: React.createElement(
          React.Fragment,
          null,
          React.createElement('h3', { id: 'test-dish-title', tabIndex: -1 }, 'Dish'),
          React.createElement('textarea', { id: 'test-notes' })
        ),
      })
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const titleEl = document.getElementById('test-dish-title');
    const textareaEl = document.getElementById('test-notes');
    expect(titleEl).not.toBeNull();
    expect(textareaEl).not.toBeNull();
    expect(document.activeElement).toBe(titleEl);
    expect(document.activeElement).not.toBe(textareaEl);
  });

  it('focuses the first form field (textarea) by default when initialFocus is omitted', async () => {
    render(
      React.createElement(AccessibleModal, {
        isOpen: true,
        onClose: vi.fn(),
        titleId: 'test-dish-title',
        children: React.createElement(
          React.Fragment,
          null,
          React.createElement('h3', { id: 'test-dish-title', tabIndex: -1 }, 'Dish'),
          React.createElement('textarea', { id: 'test-notes' })
        ),
      })
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const textareaEl = document.getElementById('test-notes');
    expect(textareaEl).not.toBeNull();
    expect(document.activeElement).toBe(textareaEl);
  });
});

describe('computePagerMetrics & getRestTransformCss', () => {
  it('computes default full-width pager metrics and rest CSS for (500, 1, 0)', () => {
    expect(computePagerMetrics(500, 1, 0)).toEqual({
      pageWidth: 500,
      step: 500,
      restOffset: -500,
    });
    expect(getRestTransformCss(1, 0)).toBe('translate3d(-100%, 0, 0)');
  });

  it('computes Edge Peek metrics and rest CSS for (500, 0.8, 8)', () => {
    const metrics = computePagerMetrics(500, DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);
    expect(metrics).toEqual({
      pageWidth: 400,
      step: 408,
      restOffset: -358,
    });

    // Slot 1 sits centered at [50, 450], leaving 42px of neighbor peek on both left and right edges.
    const slot1Left = metrics.restOffset + metrics.step;
    const slot1Right = slot1Left + metrics.pageWidth;
    const leftPeek = metrics.restOffset + metrics.pageWidth;
    const rightPeek = 500 - (slot1Right + DEFAULT_PEEK_GAP_PX);
    expect(slot1Left).toBe(50);
    expect(slot1Right).toBe(450);
    expect(leftPeek).toBe(42);
    expect(rightPeek).toBe(42);

    expect(getRestTransformCss(DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX)).toBe(
      'translate3d(calc(-70% - 8px), 0, 0)'
    );
  });

  it('computes phone viewport Edge Peek metrics for (360, 0.8, 8)', () => {
    const metrics = computePagerMetrics(360, DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);
    expect(metrics).toEqual({
      pageWidth: 288,
      step: 296,
      restOffset: -260,
    });

    const leftPeek = metrics.restOffset + metrics.pageWidth;
    const rightPeek = 360 - (metrics.restOffset + 2 * metrics.step);
    expect(leftPeek).toBe(28);
    expect(rightPeek).toBe(28);
    expect(leftPeek / metrics.pageWidth).toBeCloseTo(28 / 288, 5);
  });
});

interface PagerSwipeHarnessProps {
  options: UsePagerSwipeOptions;
}

const PagerSwipeHarness: React.FC<PagerSwipeHarnessProps> = ({ options }) => {
  const { viewportRef, trackRef, pointerHandlers } = usePagerSwipe(options);
  return React.createElement(
    'div',
    {
      ref: viewportRef,
      'data-testid': 'pager-viewport',
      ...pointerHandlers,
    },
    React.createElement('div', {
      ref: trackRef,
      'data-testid': 'pager-track',
    })
  );
};

describe('usePagerSwipe first-time nudge lifecycle', () => {
  const originalMatchMedia = window.matchMedia;

  const mockReducedMotion = (reduced: boolean) => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: reduced && query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    mockReducedMotion(false);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.localStorage.clear();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('nudges ~17% toward next after 700ms in RTL, springs back to rest CSS, and persists dishSwipeHintSeen', () => {
    const onNavigate = vi.fn();
    const { getByTestId } = render(
      React.createElement(PagerSwipeHarness, {
        options: {
          enabled: true,
          isRtl: true,
          hasPrev: false,
          hasNext: true,
          pageWidthRatio: DEFAULT_PEEK_PAGE_WIDTH_RATIO,
          gapPx: DEFAULT_PEEK_GAP_PX,
          enableFirstTimeNudge: true,
          onNavigate,
        },
      })
    );

    const viewport = getByTestId('pager-viewport') as HTMLDivElement;
    const track = getByTestId('pager-track') as HTMLDivElement;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 500 });

    const restCss = getRestTransformCss(DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);
    expect(track.style.transform).toBe(restCss);
    expect(window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY)).toBeNull();

    // Advance 700ms -> nudge moves track ~17% toward next (RTL dirSign = +1).
    act(() => {
      vi.advanceTimersByTime(700);
    });

    const { step, restOffset } = computePagerMetrics(
      500,
      DEFAULT_PEEK_PAGE_WIDTH_RATIO,
      DEFAULT_PEEK_GAP_PX
    );
    const expectedNudgeX = restOffset + 1 * step * 0.17;
    expect(track.style.transform).toBe(`translate3d(${expectedNudgeX}px, 0, 0)`);
    expect(window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY)).toBeNull();

    // Advance through spring-back (280ms) and finish (290ms).
    act(() => {
      vi.advanceTimersByTime(280);
    });
    expect(track.style.transform).toBe(restCss);

    act(() => {
      vi.advanceTimersByTime(290);
    });
    expect(track.style.transform).toBe(restCss);
    expect(window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY)).toBe('1');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('does not nudge on subsequent mounts when dishSwipeHintSeen is already "1"', () => {
    window.localStorage.setItem(DISH_SWIPE_HINT_STORAGE_KEY, '1');

    const { getByTestId } = render(
      React.createElement(PagerSwipeHarness, {
        options: {
          enabled: true,
          isRtl: true,
          hasPrev: true,
          hasNext: true,
          pageWidthRatio: DEFAULT_PEEK_PAGE_WIDTH_RATIO,
          gapPx: DEFAULT_PEEK_GAP_PX,
          enableFirstTimeNudge: true,
          onNavigate: vi.fn(),
        },
      })
    );

    const viewport = getByTestId('pager-viewport') as HTMLDivElement;
    const track = getByTestId('pager-track') as HTMLDivElement;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 500 });

    const restCss = getRestTransformCss(DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);
    expect(track.style.transform).toBe(restCss);

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(track.style.transform).toBe(restCss);
  });

  it('skips nudge animation under prefers-reduced-motion: reduce and persists dishSwipeHintSeen', () => {
    mockReducedMotion(true);

    const { getByTestId } = render(
      React.createElement(PagerSwipeHarness, {
        options: {
          enabled: true,
          isRtl: true,
          hasPrev: false,
          hasNext: true,
          pageWidthRatio: DEFAULT_PEEK_PAGE_WIDTH_RATIO,
          gapPx: DEFAULT_PEEK_GAP_PX,
          enableFirstTimeNudge: true,
          onNavigate: vi.fn(),
        },
      })
    );

    const viewport = getByTestId('pager-viewport') as HTMLDivElement;
    const track = getByTestId('pager-track') as HTMLDivElement;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 500 });

    const restCss = getRestTransformCss(DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);
    expect(window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY)).toBe('1');

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(track.style.transform).toBe(restCss);
  });

  it('skips nudge completely for a single dish (hasPrev: false, hasNext: false)', () => {
    const { getByTestId } = render(
      React.createElement(PagerSwipeHarness, {
        options: {
          enabled: true,
          isRtl: true,
          hasPrev: false,
          hasNext: false,
          pageWidthRatio: DEFAULT_PEEK_PAGE_WIDTH_RATIO,
          gapPx: DEFAULT_PEEK_GAP_PX,
          enableFirstTimeNudge: true,
          onNavigate: vi.fn(),
        },
      })
    );

    const viewport = getByTestId('pager-viewport') as HTMLDivElement;
    const track = getByTestId('pager-track') as HTMLDivElement;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 500 });

    const restCss = getRestTransformCss(DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(track.style.transform).toBe(restCss);
    expect(window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY)).toBeNull();
  });

  it('persists dishSwipeHintSeen immediately and cancels nudge when user swipes before 700ms', () => {
    const onNavigate = vi.fn();
    const { getByTestId } = render(
      React.createElement(PagerSwipeHarness, {
        options: {
          enabled: true,
          isRtl: true,
          hasPrev: false,
          hasNext: true,
          pageWidthRatio: DEFAULT_PEEK_PAGE_WIDTH_RATIO,
          gapPx: DEFAULT_PEEK_GAP_PX,
          enableFirstTimeNudge: true,
          onNavigate,
        },
      })
    );

    const viewport = getByTestId('pager-viewport') as HTMLDivElement;
    const track = getByTestId('pager-track') as HTMLDivElement;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 500 });

    // Advance 200ms (< 700ms nudge delay), then simulate a full horizontal swipe committing to next in RTL (+dx).
    act(() => {
      vi.advanceTimersByTime(200);
    });

    act(() => {
      fireEvent.pointerDown(viewport, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 100,
        clientY: 200,
        button: 0,
      });
      fireEvent.pointerMove(viewport, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 140,
        clientY: 202,
      });
      fireEvent.pointerMove(viewport, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 250,
        clientY: 204,
      });
      fireEvent.pointerUp(viewport, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 250,
        clientY: 204,
      });
    });

    // Persisted immediately on committed swipe.
    expect(window.localStorage.getItem(DISH_SWIPE_HINT_STORAGE_KEY)).toBe('1');

    // Finish settle animation fallback timer (240ms + 60ms) and advance well past 700ms.
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(onNavigate).toHaveBeenCalledWith('next');

    const restCss = getRestTransformCss(DEFAULT_PEEK_PAGE_WIDTH_RATIO, DEFAULT_PEEK_GAP_PX);
    expect(track.style.transform).toBe(restCss);

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(track.style.transform).toBe(restCss);
  });
});
