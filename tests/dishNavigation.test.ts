// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import {
  applyEdgeResistance,
  decideAxisLock,
  decideSwipeCommit,
  getAllDishesNavList,
  getSwipeDirectionSign,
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
