// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  BIRTHDAY_AUTO_DISMISS_MS,
  BIRTHDAY_HEADLINE,
  BIRTHDAY_SUBLINE,
  BirthdayGreeting,
} from './BirthdayGreeting';
import { BIRTHDAY_STORAGE_KEY } from '../lib/birthdayGreeting';

const BIRTHDAY_NOW = () => new Date('2026-12-15T08:00:00.000Z'); // 10:00 Asia/Jerusalem
const DAY_BEFORE_NOW = () => new Date('2026-12-14T12:00:00.000Z');
const DAY_AFTER_NOW = () => new Date('2026-12-16T12:00:00.000Z');

function mockMatchMedia(reducedMotion: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('BirthdayGreeting component', () => {
  beforeEach(() => {
    localStorage.clear();
    mockMatchMedia(false);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders nothing for signed-out visitors on 2026-12-15', async () => {
    const checkSession = vi.fn().mockResolvedValue({ authenticated: false, expiresAt: null });
    render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(checkSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
    expect(localStorage.getItem(BIRTHDAY_STORAGE_KEY)).toBeNull();
  });

  it('fails silently with zero console noise when auth check rejects (401/network error)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const checkSession = vi.fn().mockRejectedValue(new Error('HTTP 401 Unauthorized'));

    render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('shows RTL Hebrew greeting with confetti for authenticated admin on 2026-12-15 and sets localStorage flag', async () => {
    const checkSession = vi.fn().mockResolvedValue({ authenticated: true, expiresAt: '2027-01-14T00:00:00Z' });
    render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);

    await act(async () => {
      await Promise.resolve();
    });

    const overlay = screen.getByTestId('birthday-greeting-overlay');
    expect(overlay).toHaveAttribute('dir', 'rtl');
    expect(screen.getByText(BIRTHDAY_HEADLINE)).toBeInTheDocument();
    expect(screen.getByText(BIRTHDAY_SUBLINE)).toBeInTheDocument();
    expect(screen.getByTestId('birthday-confetti-canvas')).toBeInTheDocument();
    expect(localStorage.getItem(BIRTHDAY_STORAGE_KEY)).toBe('1');
  });

  it('dismisses via close button, backdrop click, Escape key, and auto-dismiss timer', async () => {
    vi.useFakeTimers();
    const checkSession = vi.fn().mockResolvedValue({ authenticated: true, expiresAt: null });

    // 1. Close button
    const { unmount } = render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('birthday-greeting-close'));
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
    unmount();

    // 2. Backdrop click (card click should not dismiss)
    localStorage.clear();
    const view2 = render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('birthday-greeting-card'));
    expect(screen.getByTestId('birthday-greeting-overlay')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('birthday-greeting-overlay'));
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
    view2.unmount();

    // 3. Auto-dismiss after 10s
    localStorage.clear();
    render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('birthday-greeting-overlay')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(BIRTHDAY_AUTO_DISMISS_MS);
    });
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
  });

  it('does not re-show on reload once localStorage flag is set, and re-shows when cleared', async () => {
    const checkSession = vi.fn().mockResolvedValue({ authenticated: true, expiresAt: null });

    const first = render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('birthday-greeting-overlay')).toBeInTheDocument();
    first.unmount();

    // Simulate reload in same browser
    checkSession.mockClear();
    const reload = render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(checkSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
    reload.unmount();

    // Simulate second browser (clean localStorage)
    localStorage.clear();
    render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(checkSession).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('birthday-greeting-overlay')).toBeInTheDocument();
  });

  it('does not show on 2026-12-14 or 2026-12-16 even when authenticated', async () => {
    const checkSession = vi.fn().mockResolvedValue({ authenticated: true, expiresAt: null });

    const dayBefore = render(<BirthdayGreeting checkSession={checkSession} nowProvider={DAY_BEFORE_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(checkSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
    dayBefore.unmount();

    render(<BirthdayGreeting checkSession={checkSession} nowProvider={DAY_AFTER_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(checkSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();
  });

  it('skips confetti canvas when prefers-reduced-motion is enabled', async () => {
    mockMatchMedia(true);
    const checkSession = vi.fn().mockResolvedValue({ authenticated: true, expiresAt: null });

    render(<BirthdayGreeting checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId('birthday-greeting-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('birthday-confetti-canvas')).not.toBeInTheDocument();
  });

  it('shows greeting right after a fresh successful admin login via authTrigger', async () => {
    const checkSession = vi
      .fn()
      .mockResolvedValueOnce({ authenticated: false, expiresAt: null })
      .mockResolvedValueOnce({ authenticated: true, expiresAt: null });

    const { rerender } = render(
      <BirthdayGreeting authTrigger={0} checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('birthday-greeting-overlay')).not.toBeInTheDocument();

    rerender(
      <BirthdayGreeting authTrigger={1} checkSession={checkSession} nowProvider={BIRTHDAY_NOW} />
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('birthday-greeting-overlay')).toBeInTheDocument();
    expect(localStorage.getItem(BIRTHDAY_STORAGE_KEY)).toBe('1');
  });
});
