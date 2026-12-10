// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import {
  applyEdgeResistance,
  decideSwipeCommit,
  getCategoryNavList,
  getSwipeDirectionSign,
} from '../src/hooks/usePagerSwipe.js';
import {
  getBackButtonStackSize,
  resetBackButtonStackForTest,
  useBackButton,
} from '../src/hooks/useBackButton.js';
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

describe('getCategoryNavList', () => {
  const salad1 = makeDish({ id: 's1', category: 'Salads' });
  const saladOut = makeDish({ id: 's-out', category: 'Salads', availability_status: false });
  const salad2 = makeDish({ id: 's2', category: 'Salads' });
  const salad3 = makeDish({ id: 's3', category: 'Salads' });
  const soloDip = makeDish({ id: 'd1', category: 'Dips' });
  const filteredOutSalad = makeDish({ id: 's-filtered', category: 'Salads' });

  const grouped: Partial<Record<Category, MenuItem[]>> = {
    Salads: [salad1, saladOut, salad2, salad3],
    Dips: [soloDip],
  };

  it('returns available category items in grid order, skipping availability_status === false', () => {
    const result = getCategoryNavList(grouped, salad2);
    expect(result.items.map((i) => i.id)).toEqual(['s1', 's2', 's3']);
    expect(result.currentIndex).toBe(1);
    expect(result.prevItem?.id).toBe('s1');
    expect(result.nextItem?.id).toBe('s3');
  });

  it('handles first item with prevItem null and nextItem second', () => {
    const result = getCategoryNavList(grouped, salad1);
    expect(result.currentIndex).toBe(0);
    expect(result.prevItem).toBeNull();
    expect(result.nextItem?.id).toBe('s2');
  });

  it('handles last item with nextItem null', () => {
    const result = getCategoryNavList(grouped, salad3);
    expect(result.currentIndex).toBe(2);
    expect(result.prevItem?.id).toBe('s2');
    expect(result.nextItem).toBeNull();
  });

  it('handles single-item category with both neighbors null', () => {
    const result = getCategoryNavList(grouped, soloDip);
    expect(result.items.map((i) => i.id)).toEqual(['d1']);
    expect(result.currentIndex).toBe(0);
    expect(result.prevItem).toBeNull();
    expect(result.nextItem).toBeNull();
  });

  it('handles missing item (filtered out while open) safely', () => {
    const result = getCategoryNavList(grouped, filteredOutSalad);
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
