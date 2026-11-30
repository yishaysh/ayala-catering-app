// Client-side Web Push & PWA capability helpers for the Admin Dashboard.

import { api, type PushDeviceInfo } from './api';

export type PushPermissionState = NotificationPermission | 'unsupported';

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // Detect iPadOS 13+ reporting a desktop MacIntel user agent with touch points
  const platform = navigator.platform || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  return platform === 'MacIntel' && maxTouchPoints > 1;
}

export function isStandaloneMode(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const matchStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return Boolean(matchStandalone || iosStandalone);
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function getPushPermissionState(): PushPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function inferDefaultDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Unknown Device';
  const ua = navigator.userAgent || '';

  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)) {
    return 'iPad';
  }
  if (/iPod/i.test(ua)) return 'iPod';
  if (/Android/i.test(ua)) {
    if (/EdgA/i.test(ua)) return 'Android Edge';
    if (/Firefox/i.test(ua)) return 'Android Firefox';
    if (/SamsungBrowser/i.test(ua)) return 'Android Samsung';
    if (/Chrome/i.test(ua)) return 'Android Chrome';
    return 'Android';
  }

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `Desktop ${browser}`;
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (!isWebPushSupported()) {
    throw new Error('Web Push is not supported in this browser.');
  }
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

export async function getCurrentBrowserSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeCurrentDevice(
  vapidPublicKey: string,
  deviceLabel?: string
): Promise<{ subscription: PushSubscription; device: PushDeviceInfo }> {
  if (!isWebPushSupported()) {
    throw new Error('הדפדפן אינו תומך בהתראות Push.');
  }

  const trimmedKey = vapidPublicKey.trim();
  if (!trimmedKey) {
    throw new Error('מפתח VAPID חסר בשרת.');
  }

  // Must be triggered from a direct user gesture (especially on iOS Safari PWA)
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'הרשאת ההתראות נחסמה בהגדרות הדפדפן או המכשיר.'
        : 'הבקשה להרשאת התראות בוטלה.'
    );
  }

  const registration = await registerPushServiceWorker();
  let subscription = await registration.pushManager.getSubscription();

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(trimmedKey),
    });
  }

  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh || arrayBufferToBase64Url(subscription.getKey('p256dh'));
  const auth = json.keys?.auth || arrayBufferToBase64Url(subscription.getKey('auth'));

  if (!subscription.endpoint || !p256dh || !auth) {
    throw new Error('לא ניתן היה לקרוא את מפתחות המינוי מהדפדפן.');
  }

  const res = await api.subscribeAdminPush({
    subscription: {
      endpoint: subscription.endpoint,
      keys: { p256dh, auth },
    },
    device_label: (deviceLabel || '').trim() || inferDefaultDeviceLabel(),
  });

  return { subscription, device: res.device };
}

export async function unsubscribeCurrentDevice(): Promise<{ endpoint: string | null; deleted: number }> {
  const existing = await getCurrentBrowserSubscription();
  if (!existing) {
    return { endpoint: null, deleted: 0 };
  }

  const endpoint = existing.endpoint;
  let deleted = 0;

  try {
    const res = await api.unsubscribeAdminPush({ endpoint });
    deleted = res.deleted || 0;
  } finally {
    await existing.unsubscribe().catch(() => false);
  }

  return { endpoint, deleted };
}

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let pwaInstalled = false;
let pwaListenersInitialized = false;
const pwaChangeListeners = new Set<() => void>();

function notifyPwaChange(): void {
  pwaChangeListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // Ignore listener errors
    }
  });
}

export function initPwaInstallSupport(): void {
  if (typeof window === 'undefined' || pwaListenersInitialized) return;
  pwaListenersInitialized = true;

  // Register push-only service worker on load so Android Chrome detects installability early
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Ignore registration failures on unsupported contexts
    });
  }

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    notifyPwaChange();
  });

  window.addEventListener('appinstalled', () => {
    pwaInstalled = true;
    deferredInstallPrompt = null;
    notifyPwaChange();
  });
}

export function isPwaInstalled(): boolean {
  return isStandaloneMode() || pwaInstalled;
}

export function canPromptPwaInstall(): boolean {
  return Boolean(deferredInstallPrompt) && !isPwaInstalled();
}

export function subscribePwaInstallChange(listener: () => void): () => void {
  pwaChangeListeners.add(listener);
  return () => {
    pwaChangeListeners.delete(listener);
  };
}

export async function triggerPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) return 'unavailable';
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  notifyPwaChange();
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') {
      pwaInstalled = true;
      notifyPwaChange();
    }
    return choice.outcome;
  } catch {
    return 'dismissed';
  }
}
