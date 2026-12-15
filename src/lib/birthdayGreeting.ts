import { api } from './api';

export const BIRTHDAY_DATE = '2026-12-15';
export const BIRTHDAY_TIMEZONE = 'Asia/Jerusalem';
export const BIRTHDAY_STORAGE_KEY = 'birthday-greeting-2026-12-15';

/**
 * Formats a Date into an exact 'YYYY-MM-DD' string in the Asia/Jerusalem timezone,
 * independent of the device's local timezone or locale formatting.
 */
export function getJerusalemDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BIRTHDAY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  const day = parts.find((part) => part.type === 'day')?.value ?? '';

  return `${year}-${month}-${day}`;
}

/**
 * Returns true if and only if the provided timestamp falls on BIRTHDAY_DATE
 * in the Asia/Jerusalem timezone.
 */
export function isBirthdayToday(now: Date = new Date()): boolean {
  return getJerusalemDateString(now) === BIRTHDAY_DATE;
}

/**
 * Safely checks whether the birthday greeting has already been marked as shown in storage.
 * Returns false if storage is unavailable or throws.
 */
export function hasBirthdayGreetingBeenShown(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  try {
    const target =
      storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) {
      return false;
    }
    return target.getItem(BIRTHDAY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Safely records in storage that the birthday greeting has been shown.
 * Silently ignores storage access errors.
 */
export function markBirthdayGreetingShown(
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const target =
      storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) {
      return;
    }
    target.setItem(BIRTHDAY_STORAGE_KEY, '1');
  } catch {
    // Ignore storage errors when localStorage is blocked or full
  }
}

/**
 * Safely checks whether the user prefers reduced motion.
 */
export function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

/**
 * Silently verifies whether the current browser session is an authenticated admin session.
 * Swallows all errors and returns false with zero console output.
 */
export async function verifyAdminSessionSilently(
  checkFn: () => Promise<{ authenticated?: boolean } | null | undefined> = api.checkAdminSession
): Promise<boolean> {
  try {
    const res = await checkFn();
    return Boolean(res && res.authenticated === true);
  } catch {
    return false;
  }
}
