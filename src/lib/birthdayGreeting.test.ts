import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BIRTHDAY_DATE,
  BIRTHDAY_STORAGE_KEY,
  BIRTHDAY_TIMEZONE,
  getJerusalemDateString,
  hasBirthdayGreetingBeenShown,
  isBirthdayToday,
  markBirthdayGreetingShown,
  prefersReducedMotion,
  verifyAdminSessionSilently,
} from './birthdayGreeting';
import { ApiError } from './api';

describe('birthdayGreeting constants', () => {
  it('exports the expected date, timezone, and storage key constants', () => {
    expect(BIRTHDAY_DATE).toBe('2026-12-15');
    expect(BIRTHDAY_TIMEZONE).toBe('Asia/Jerusalem');
    expect(BIRTHDAY_STORAGE_KEY).toBe('birthday-greeting-2026-12-15');
  });
});

describe('getJerusalemDateString and isBirthdayToday', () => {
  it('formats dates in Asia/Jerusalem timezone (UTC+2 in December)', () => {
    // 2026-12-14 21:59:59 UTC is 2026-12-14 23:59:59 in Jerusalem
    expect(getJerusalemDateString(new Date('2026-12-14T21:59:59.999Z'))).toBe('2026-12-14');
    // 2026-12-14 22:00:00 UTC is 2026-12-15 00:00:00 in Jerusalem
    expect(getJerusalemDateString(new Date('2026-12-14T22:00:00.000Z'))).toBe('2026-12-15');
    // 2026-12-15 21:59:59 UTC is 2026-12-15 23:59:59 in Jerusalem
    expect(getJerusalemDateString(new Date('2026-12-15T21:59:59.999Z'))).toBe('2026-12-15');
    // 2026-12-15 22:00:00 UTC is 2026-12-16 00:00:00 in Jerusalem
    expect(getJerusalemDateString(new Date('2026-12-15T22:00:00.000Z'))).toBe('2026-12-16');
  });

  it('returns true for timestamps within 2026-12-15 Asia/Jerusalem', () => {
    expect(isBirthdayToday(new Date('2026-12-14T22:00:00.000Z'))).toBe(true);
    expect(isBirthdayToday(new Date('2026-12-15T10:30:00.000Z'))).toBe(true);
    expect(isBirthdayToday(new Date('2026-12-15T21:59:59.999Z'))).toBe(true);
  });

  it('returns false immediately before and after 2026-12-15 Asia/Jerusalem', () => {
    expect(isBirthdayToday(new Date('2026-12-14T21:59:59.999Z'))).toBe(false);
    expect(isBirthdayToday(new Date('2026-12-15T22:00:00.000Z'))).toBe(false);
  });

  it('returns false for Dec 15 in other years', () => {
    expect(isBirthdayToday(new Date('2025-12-15T12:00:00.000Z'))).toBe(false);
    expect(isBirthdayToday(new Date('2027-12-15T12:00:00.000Z'))).toBe(false);
  });
});

describe('hasBirthdayGreetingBeenShown and markBirthdayGreetingShown', () => {
  it('returns false when key is missing and true after marking shown', () => {
    const store = new Map<string, string>();
    const mockStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
    };

    expect(hasBirthdayGreetingBeenShown(mockStorage)).toBe(false);
    markBirthdayGreetingShown(mockStorage);
    expect(store.get(BIRTHDAY_STORAGE_KEY)).toBe('1');
    expect(hasBirthdayGreetingBeenShown(mockStorage)).toBe(true);
  });

  it('returns false when stored value is not "1"', () => {
    const mockStorage: Pick<Storage, 'getItem'> = {
      getItem: () => 'true',
    };
    expect(hasBirthdayGreetingBeenShown(mockStorage)).toBe(false);
  });

  it('returns false and does not throw when storage throws errors', () => {
    const throwingStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    expect(hasBirthdayGreetingBeenShown(throwingStorage)).toBe(false);
    expect(() => markBirthdayGreetingShown(throwingStorage)).not.toThrow();
  });

  it('handles unavailable window/localStorage gracefully', () => {
    expect(hasBirthdayGreetingBeenShown(null)).toBe(false);
    expect(() => markBirthdayGreetingShown(null)).not.toThrow();
  });
});

describe('prefersReducedMotion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns false when window is undefined', () => {
    vi.stubGlobal('window', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });

  it('returns false when matchMedia is not a function', () => {
    vi.stubGlobal('window', {});
    expect(prefersReducedMotion()).toBe(false);
  });

  it('returns true when matchMedia matches reduced motion', () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true });
    vi.stubGlobal('window', { matchMedia });

    expect(prefersReducedMotion()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  });

  it('returns false when matchMedia does not match reduced motion', () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: false });
    vi.stubGlobal('window', { matchMedia });

    expect(prefersReducedMotion()).toBe(false);
  });
});

describe('verifyAdminSessionSilently', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns true when checkFn resolves with authenticated: true', async () => {
    const result = await verifyAdminSessionSilently(async () => ({ authenticated: true }));
    expect(result).toBe(true);
  });

  it('returns false when checkFn resolves with authenticated: false, missing, null, or undefined', async () => {
    expect(await verifyAdminSessionSilently(async () => ({ authenticated: false }))).toBe(false);
    expect(await verifyAdminSessionSilently(async () => ({}))).toBe(false);
    expect(await verifyAdminSessionSilently(async () => null)).toBe(false);
    expect(await verifyAdminSessionSilently(async () => undefined)).toBe(false);
  });

  it('swallows 401, 403, network, and unexpected errors with zero console output', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(
      await verifyAdminSessionSilently(async () => {
        throw new ApiError('Unauthorized', 401, 'UNAUTHORIZED');
      })
    ).toBe(false);

    expect(
      await verifyAdminSessionSilently(async () => {
        throw new ApiError('Forbidden', 403, 'FORBIDDEN');
      })
    ).toBe(false);

    expect(
      await verifyAdminSessionSilently(async () => {
        throw new TypeError('Failed to fetch');
      })
    ).toBe(false);

    expect(
      await verifyAdminSessionSilently(async () => {
        throw new SyntaxError('Unexpected token in JSON');
      })
    ).toBe(false);

    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
  });
});
