import { describe, expect, it, vi } from 'vitest';
import type { SqlQueryFn } from '../server/db.js';
import { getServerEnv, type ServerEnv } from '../server/env.js';
import { getRuntimeDeps, withRuntimeHandler } from '../server/runtime.js';
import {
  handleAdminAuth,
  handleAdminCatalog,
  handleAdminOrders,
  handleAdminSettings,
  handleAdminUploadSignature,
} from '../server/handlers/adminHandlers.js';
import {
  handlePublicAiMenu,
  handlePublicBootstrap,
  handlePublicQuoteEndpoint,
  handlePublicReviewsEndpoint,
  type HandlerDeps,
} from '../server/handlers/publicHandlers.js';
import type { ApiRequestLike, ApiResponseLike } from '../server/http.js';

interface StoredOrderRow extends Record<string, unknown> {
  id: string;
  schema_version: number;
  reference_code: string;
  customer_name: string;
  customer_phone: string;
  event_date: string;
  event_time: string | null;
  total_price: number;
  subtotal: number;
  discount_amount: number;
  coupon_code: string | null;
  items: unknown[];
  status: string;
  event_type: string;
  wants_setup: boolean;
  delivery_method: 'pickup' | 'delivery';
  delivery_address: string | null;
  resolved_location: string | null;
  distance_km: number | null;
  adult_count: number | null;
  child_count: number | null;
  allergy_notes: string | null;
  delivery_fee: number;
  notes: string | null;
  idempotency_key: string;
  quote_token_hash: string;
  quote_token_expires_at: string;
  notification_status: string;
  notification_error: string | null;
  handoff_status: string;
  show_item_prices: boolean;
  created_at: string;
  updated_at: string;
}

interface StoredPushSubscriptionRow extends Record<string, unknown> {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  device_label: string | null;
  active: boolean;
  failure_count: number;
  last_error: string | null;
  last_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

function createTestEnv(overrides: Partial<ServerEnv> = {}): ServerEnv {
  return {
    databaseUrl: 'postgres://unused-in-mock-tests',
    adminPasswordHash: '',
    adminPassword: 'StrongTestPassword!123',
    sessionSecret: 'test-session-secret-with-at-least-32-chars',
    geminiApiKey: 'test-gemini-key',
    geminiModel: 'gemini-2.5-flash',
    cloudinaryCloudName: 'test-cloud',
    cloudinaryApiKey: 'test-cloud-key',
    cloudinaryApiSecret: 'test-cloud-secret',
    notificationEmail: '',
    contactEmail: '',
    resendApiKey: '',
    resendFromEmail: '',
    notificationWebhookUrl: '',
    notificationWebhookSecret: '',
    vapidPublicKey: '',
    vapidPrivateKey: '',
    vapidSubject: '',
    siteUrl: 'https://ayala-catering-app.vercel.app/',
    isProduction: false,
    ...overrides,
  };
}

function createMockDb() {
  const rateLimits = new Map<string, { count: number; startMs: number }>();
  const settings = new Map<string, unknown>([
    [
      'config',
      {
        min_order_price: 400,
        lead_time_hours: 48,
        delivery_fee: 50,
        is_shop_open: true,
        delivery_base_fee: 125,
        delivery_price_per_km: 4.5,
        delivery_min_radius_included: 50,
        ecommerce_mode: false,
      },
    ],
  ]);

  const menuItems: Array<Record<string, unknown>> = [
    {
      id: 'dish-1',
      category: 'Salads',
      name: 'סלט חגיגי',
      name_en: 'Festive Salad',
      description: 'עלים טריים ורוטב הדרים',
      description_en: 'Fresh greens with citrus vinaigrette',
      price: 120,
      unit_type: 'tray',
      serves_min: 10,
      serves_max: 10,
      is_premium: false,
      tags: ['חלבי'],
      dietary_tags: ['vegetarian', 'dairy'],
      availability_status: true,
      image_url: 'https://res.cloudinary.com/demo/image/upload/v1/salad.jpg',
      allowed_modifications: ['רוטב בצד'],
      allowed_modifications_en: ['Dressing on side'],
      is_tray: true,
      units_per_tray: 1,
    },
    {
      id: 'dish-unavailable',
      category: 'Desserts',
      name: 'פאי עונתי לא זמין',
      name_en: 'Seasonal Tart',
      description: 'לא במלאי כרגע',
      description_en: 'Currently unavailable',
      price: 180,
      unit_type: 'tray',
      serves_min: 12,
      serves_max: 12,
      is_premium: true,
      tags: [],
      dietary_tags: ['dairy'],
      availability_status: false,
      image_url: 'https://res.cloudinary.com/demo/image/upload/v1/tart.jpg',
      allowed_modifications: [],
      allowed_modifications_en: [],
      is_tray: true,
      units_per_tray: 12,
    },
  ];

  const orders: StoredOrderRow[] = [];
  const reviews: Array<Record<string, unknown>> = [];
  const pushSubscriptions: StoredPushSubscriptionRow[] = [];
  let seq = 1;
  let pushSeq = 1;

  const projectSafePushRow = (row: StoredPushSubscriptionRow) => ({
    id: row.id,
    endpoint: row.endpoint,
    device_label: row.device_label,
    user_agent: row.user_agent,
    active: row.active,
    failure_count: row.failure_count,
    last_error: row.last_error,
    last_sent_at: row.last_sent_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });

  const queryFn: SqlQueryFn = async <T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('INSERT INTO app_rate_limits')) {
      const bucketKey = String(params[0]);
      const windowMs = Number(params[1]);
      const nowMs = Date.now();
      const prev = rateLimits.get(bucketKey);
      if (!prev || nowMs - prev.startMs >= windowMs) {
        rateLimits.set(bucketKey, { count: 1, startMs: nowMs });
        return [{ hit_count: 1, window_start: new Date(nowMs).toISOString() }] as unknown as T[];
      }
      prev.count += 1;
      return [{ hit_count: prev.count, window_start: new Date(prev.startMs).toISOString() }] as unknown as T[];
    }

    if (normalized === 'SELECT key, value FROM app_settings') {
      return Array.from(settings.entries()).map(([key, value]) => ({ key, value })) as unknown as T[];
    }

    if (normalized.startsWith('INSERT INTO app_settings')) {
      settings.set(String(params[0]), JSON.parse(String(params[1])));
      return [] as T[];
    }

    if (normalized.startsWith('SELECT * FROM menu_items WHERE availability_status = TRUE')) {
      return menuItems.filter((m) => m.availability_status !== false) as unknown as T[];
    }

    if (normalized.startsWith('SELECT * FROM menu_items WHERE id::text = ANY')) {
      const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [];
      return menuItems.filter((m) => ids.includes(String(m.id))) as unknown as T[];
    }

    if (normalized.startsWith('SELECT * FROM menu_items ORDER BY')) {
      return [...menuItems] as unknown as T[];
    }

    if (normalized.startsWith('SELECT id, reference_code, notification_status, created_at FROM orders WHERE idempotency_key =')) {
      const key = String(params[0]);
      const match = orders.find((o) => o.idempotency_key === key);
      return (match ? [match] : []) as unknown as T[];
    }

    if (normalized.startsWith('UPDATE orders SET quote_token_hash = $1, quote_token_expires_at = $2')) {
      const target = orders.find((o) => o.id === String(params[2]));
      if (target) {
        target.quote_token_hash = String(params[0]);
        target.quote_token_expires_at = String(params[1]);
      }
      return [] as T[];
    }

    if (normalized.startsWith('INSERT INTO orders (')) {
      const row: StoredOrderRow = {
        id: `ord_${seq++}`,
        schema_version: normalized.includes('VALUES ( 2,') ? 2 : 1,
        reference_code: String(params[0]),
        customer_name: String(params[1]),
        customer_phone: String(params[2]),
        event_date: String(params[3]),
        event_time: params[4] ? String(params[4]) : null,
        total_price: Number(params[5]),
        subtotal: Number(params[6]),
        discount_amount: Number(params[7]),
        coupon_code: params[8] ? String(params[8]) : null,
        items: JSON.parse(String(params[9])),
        status: 'pending',
        event_type: String(params[10]),
        wants_setup: Boolean(params[11]),
        delivery_method: params[12] === 'delivery' ? 'delivery' : 'pickup',
        delivery_address: params[13] ? String(params[13]) : null,
        resolved_location: params[14] ? String(params[14]) : null,
        distance_km: params[15] != null ? Number(params[15]) : null,
        adult_count: params[16] != null ? Number(params[16]) : null,
        child_count: params[17] != null ? Number(params[17]) : null,
        allergy_notes: params[18] ? String(params[18]) : null,
        delivery_fee: Number(params[19] || 0),
        notes: params[20] ? String(params[20]) : null,
        idempotency_key: String(params[21]),
        quote_token_hash: String(params[22]),
        quote_token_expires_at: String(params[23]),
        notification_status: 'pending',
        notification_error: null,
        handoff_status: 'not_opened',
        show_item_prices: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      orders.unshift(row);
      return [row] as unknown as T[];
    }

    if (normalized.startsWith('UPDATE orders SET notification_status = $1, notification_error = $2')) {
      const target = orders.find((o) => o.id === String(params[2]));
      if (target) {
        target.notification_status = String(params[0]);
        target.notification_error = params[1] ? String(params[1]) : null;
      }
      return [] as T[];
    }

    if (normalized.includes('FROM orders WHERE quote_token_hash = $1')) {
      const hash = String(params[0]);
      const match = orders.find((o) => o.quote_token_hash === hash);
      return (match ? [match] : []) as unknown as T[];
    }

    if (normalized.startsWith('SELECT * FROM orders ORDER BY')) {
      return [...orders] as unknown as T[];
    }

    if (normalized.startsWith('SELECT event_name, count(*)::int AS count FROM app_telemetry_events')) {
      return [] as T[];
    }

    if (normalized.startsWith('INSERT INTO reviews (')) {
      reviews.push({
        id: String(params[0]),
        customer_name: String(params[1]),
        rating: Number(params[2]),
        comment: String(params[3]),
        status: 'pending',
        created_at: new Date().toISOString(),
      });
      return [] as T[];
    }

    if (normalized.includes("FROM reviews WHERE COALESCE(status, 'approved') = 'approved'")) {
      return reviews.filter((r) => (r.status || 'approved') === 'approved') as unknown as T[];
    }

    if (normalized.startsWith('SELECT * FROM reviews ORDER BY')) {
      return [...reviews] as unknown as T[];
    }

    if (normalized.startsWith('UPDATE reviews SET status = $1 WHERE id = $2')) {
      const target = reviews.find((r) => r.id === String(params[1]));
      if (target) target.status = String(params[0]);
      return [] as T[];
    }

    if (normalized.startsWith('SELECT id, endpoint, device_label, user_agent, active, failure_count, last_error, last_sent_at, created_at, updated_at FROM app_push_subscriptions')) {
      const sorted = [...pushSubscriptions].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return sorted.map(projectSafePushRow) as unknown as T[];
    }

    if (normalized.startsWith('SELECT id, endpoint, p256dh, auth FROM app_push_subscriptions WHERE active = TRUE AND endpoint = $1')) {
      const endpoint = String(params[0]);
      return pushSubscriptions
        .filter((s) => s.active && s.endpoint === endpoint)
        .map(({ id, endpoint: ep, p256dh, auth }) => ({ id, endpoint: ep, p256dh, auth })) as unknown as T[];
    }

    if (normalized.startsWith('SELECT id, endpoint, p256dh, auth FROM app_push_subscriptions WHERE active = TRUE')) {
      return pushSubscriptions
        .filter((s) => s.active)
        .map(({ id, endpoint: ep, p256dh, auth }) => ({ id, endpoint: ep, p256dh, auth })) as unknown as T[];
    }

    if (normalized.startsWith('INSERT INTO app_push_subscriptions (')) {
      const endpoint = String(params[0]);
      const p256dh = String(params[1]);
      const auth = String(params[2]);
      const userAgent = params[3] != null ? String(params[3]) : null;
      const deviceLabel = params[4] != null ? String(params[4]) : null;
      const nowIso = new Date().toISOString();

      const existing = pushSubscriptions.find((s) => s.endpoint === endpoint);
      if (existing) {
        existing.p256dh = p256dh;
        existing.auth = auth;
        existing.user_agent = userAgent;
        existing.device_label = deviceLabel ?? existing.device_label;
        existing.active = true;
        existing.failure_count = 0;
        existing.last_error = null;
        existing.updated_at = nowIso;
        return [projectSafePushRow(existing)] as unknown as T[];
      }

      const row: StoredPushSubscriptionRow = {
        id: `push_${pushSeq++}`,
        endpoint,
        p256dh,
        auth,
        user_agent: userAgent,
        device_label: deviceLabel,
        active: true,
        failure_count: 0,
        last_error: null,
        last_sent_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      pushSubscriptions.unshift(row);
      return [projectSafePushRow(row)] as unknown as T[];
    }

    if (normalized.startsWith('UPDATE app_push_subscriptions SET last_sent_at = NOW(), failure_count = 0, last_error = NULL, updated_at = NOW() WHERE id = $1')) {
      const target = pushSubscriptions.find((s) => s.id === String(params[0]));
      if (target) {
        const nowIso = new Date().toISOString();
        target.last_sent_at = nowIso;
        target.failure_count = 0;
        target.last_error = null;
        target.updated_at = nowIso;
      }
      return [] as T[];
    }

    if (normalized.startsWith('UPDATE app_push_subscriptions SET failure_count = failure_count + 1, last_error = $1, updated_at = NOW() WHERE id = $2')) {
      const target = pushSubscriptions.find((s) => s.id === String(params[1]));
      if (target) {
        target.failure_count += 1;
        target.last_error = params[0] != null ? String(params[0]) : null;
        target.updated_at = new Date().toISOString();
      }
      return [] as T[];
    }

    if (normalized.startsWith('DELETE FROM app_push_subscriptions WHERE id = $1')) {
      const id = String(params[0]);
      const idx = pushSubscriptions.findIndex((s) => s.id === id);
      if (idx >= 0) {
        const [removed] = pushSubscriptions.splice(idx, 1);
        return [{ id: removed.id }] as unknown as T[];
      }
      return [] as T[];
    }

    if (normalized.startsWith('DELETE FROM app_push_subscriptions WHERE endpoint = $1')) {
      const endpoint = String(params[0]);
      const idx = pushSubscriptions.findIndex((s) => s.endpoint === endpoint);
      if (idx >= 0) {
        const [removed] = pushSubscriptions.splice(idx, 1);
        return [{ id: removed.id }] as unknown as T[];
      }
      return [] as T[];
    }

    return [] as T[];
  };

  return { queryFn, orders, reviews, menuItems, settings, pushSubscriptions };
}

function createMockReq(options: {
  method?: string;
  url?: string;
  body?: unknown;
  headers?: Record<string, string>;
  ip?: string;
}): ApiRequestLike {
  return {
    method: options.method || 'GET',
    url: options.url || '/',
    body: options.body,
    headers: {
      host: 'ayala-catering-app.vercel.app',
      origin: 'https://ayala-catering-app.vercel.app',
      ...(options.headers || {}),
    },
    socket: { remoteAddress: options.ip || '203.0.113.10' },
  };
}

function createMockRes() {
  const headers = new Map<string, string | string[]>();
  let rawBody = '';

  const res: ApiResponseLike = {
    statusCode: 200,
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end(chunk?: string) {
      if (chunk) rawBody += chunk;
    },
  };

  return {
    res,
    headers,
    getJson: <T = Record<string, unknown>>(): T => JSON.parse(rawBody || '{}') as T,
    getCookiesToSend: (): string => {
      const setCookie = headers.get('set-cookie');
      const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [String(setCookie)] : [];
      return arr.map((line) => line.split(';')[0]).join('; ');
    },
  };
}

describe('P0 Admin authentication and endpoint authorization', () => {
  it('rejects unauthenticated requests to all admin handlers and blocks wrong origin', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv() };

    for (const handler of [handleAdminOrders, handleAdminCatalog, handleAdminSettings]) {
      const { res, getJson } = createMockRes();
      await handler(createMockReq({ method: 'GET' }), res, deps);
      expect(res.statusCode).toBe(401);
      expect(getJson().code).toBe('UNAUTHORIZED');
    }

    const uploadRes = createMockRes();
    await handleAdminUploadSignature(createMockReq({ method: 'POST', body: {} }), uploadRes.res, deps);
    expect(uploadRes.res.statusCode).toBe(401);

    // Cross-origin POST is rejected with 403
    const csrfRes = createMockRes();
    await handleAdminAuth(
      createMockReq({
        method: 'POST',
        body: { password: 'StrongTestPassword!123' },
        headers: { origin: 'https://evil.example', host: 'ayala-catering-app.vercel.app' },
      }),
      csrfRes.res,
      deps
    );
    expect(csrfRes.res.statusCode).toBe(403);
  });

  it('issues HttpOnly SameSite cookie on valid login and enforces login rate limits', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv() };

    for (let attempt = 1; attempt <= 6; attempt++) {
      const bad = createMockRes();
      await handleAdminAuth(
        createMockReq({ method: 'POST', body: { password: 'wrong' }, ip: '198.51.100.1' }),
        bad.res,
        deps
      );
      expect(bad.res.statusCode).toBe(401);
    }

    // 7th attempt triggers 429 rate limiting
    const throttled = createMockRes();
    await handleAdminAuth(
      createMockReq({ method: 'POST', body: { password: 'StrongTestPassword!123' }, ip: '198.51.100.1' }),
      throttled.res,
      deps
    );
    expect(throttled.res.statusCode).toBe(429);

    // Clean IP logs in cleanly and receives HttpOnly cookie
    const login = createMockRes();
    await handleAdminAuth(
      createMockReq({ method: 'POST', body: { password: 'StrongTestPassword!123' }, ip: '198.51.100.2' }),
      login.res,
      deps
    );
    expect(login.res.statusCode).toBe(200);
    const cookieHeader = String(login.headers.get('set-cookie'));
    expect(cookieHeader).toContain('ayala_admin_session=');
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).toContain('Max-Age=2592000');

    const ordersRes = createMockRes();
    await handleAdminOrders(
      createMockReq({ method: 'GET', headers: { cookie: login.getCookiesToSend() } }),
      ordersRes.res,
      deps
    );
    expect(ordersRes.res.statusCode).toBe(200);

    // Forged non-session cookie grants no access
    const forged = createMockRes();
    await handleAdminOrders(
      createMockReq({ method: 'GET', headers: { cookie: 'ayala_admin_session=forged.token' } }),
      forged.res,
      deps
    );
    expect(forged.res.statusCode).toBe(401);
  });
});

describe('P1 Quote validation, persistence, idempotency, and scoped viewer', () => {
  const fixedNow = new Date('2026-11-13T10:00:00.000Z');

  it('rejects invalid phone/date/distance inputs before database write', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv(), now: () => fixedNow };

    const bad = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({
        method: 'POST',
        body: {
          customerName: 'איילה לקוח',
          customerPhone: 'abc',
          eventDate: '2026-11-01',
          eventType: 'plus',
          deliveryMethod: 'delivery',
          deliveryAddress: 'ק',
          distanceKm: -10,
          adultCount: -5,
          wantsSetup: false,
          items: [{ menuItemId: 'dish-1', quantity: 2 }],
        },
      }),
      bad.res,
      deps
    );

    expect(bad.res.statusCode).toBe(400);
    const json = bad.getJson<{ code: string; fieldErrors: Record<string, unknown> }>();
    expect(json.code).toBe('VALIDATION_ERROR');
    expect(json.fieldErrors.customerPhone).toBeDefined();
    expect(json.fieldErrors.eventDate).toBeDefined();
    expect(json.fieldErrors.distanceKm).toBeDefined();
    expect(json.fieldErrors.adultCount).toBeDefined();
    expect(db.orders.length).toBe(0);
  });

  it('persists full v2 delivery context, deduplicates retries, splits changed addresses, and serves scoped viewer', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv(), now: () => fixedNow };

    const payload = {
      customerName: 'שרה כהן',
      customerPhone: '054-747-4764',
      eventDate: '2026-11-20',
      eventTime: '18:30',
      eventType: 'premium',
      deliveryMethod: 'delivery',
      deliveryAddress: 'קדומים, רחוב הזית 5',
      resolvedLocation: 'קדומים',
      distanceKm: 12,
      adultCount: 25,
      childCount: 0,
      wantsSetup: true,
      allergyNotes: 'רגישות לאגוזים',
      notes: 'קומה 1',
      items: [{ menuItemId: 'dish-1', quantity: 2, selectedModifications: ['רוטב בצד'] }],
    };

    const first = createMockRes();
    await handlePublicQuoteEndpoint(createMockReq({ method: 'POST', body: payload, ip: '192.0.2.1' }), first.res, deps);
    expect(first.res.statusCode).toBe(201);
    const firstJson = first.getJson<{
      ok: boolean;
      deduplicated: boolean;
      quote_token: string;
      notification_status: string;
    }>();
    expect(firstJson.ok).toBe(true);
    expect(firstJson.deduplicated).toBe(false);
    expect(firstJson.notification_status).toBe('unconfigured');
    expect(db.orders.length).toBe(1);
    expect(db.orders[0]).toMatchObject({
      schema_version: 2,
      delivery_method: 'delivery',
      delivery_address: 'קדומים, רחוב הזית 5',
      distance_km: 12,
      adult_count: 25,
      child_count: 0,
      wants_setup: true,
      allergy_notes: 'רגישות לאגוזים',
    });

    // Identical double-submit deduplicates to the exact same record
    const retry = createMockRes();
    await handlePublicQuoteEndpoint(createMockReq({ method: 'POST', body: payload, ip: '192.0.2.1' }), retry.res, deps);
    expect(retry.res.statusCode).toBe(200);
    expect(retry.getJson().deduplicated).toBe(true);
    expect(db.orders.length).toBe(1);

    // Changing address produces a distinct second quote record
    const edited = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({
        method: 'POST',
        body: { ...payload, deliveryAddress: 'פתח תקווה, רוטשילד 20' },
        ip: '192.0.2.1',
      }),
      edited.res,
      deps
    );
    expect(edited.res.statusCode).toBe(201);
    expect(edited.getJson().deduplicated).toBe(false);
    expect(db.orders.length).toBe(2);

    // Legacy ?quote=id enumeration is blocked
    const legacy = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'GET', url: `/api/public/quote?quote=${db.orders[0].id}` }),
      legacy.res,
      deps
    );
    expect(legacy.res.statusCode).toBe(401);

    // Valid rotated token from retry reads sanitized quote view without internal hashes or hidden prices
    const retryToken = String(retry.getJson().quote_token);
    const viewer = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'GET', url: `/api/public/quote?token=${encodeURIComponent(retryToken)}` }),
      viewer.res,
      deps
    );
    expect(viewer.res.statusCode).toBe(200);
    const quote = viewer.getJson<{ quote: Record<string, unknown> }>().quote;
    expect(quote.delivery_address).toBe('קדומים, רחוב הזית 5');
    expect(quote.ecommerce_mode).toBe(true);
    expect(typeof quote.total_price).toBe('number');
    expect(quote.idempotency_key).toBeUndefined();
    expect(quote.show_item_prices).toBe(false);
    expect((quote.items as Array<Record<string, unknown>>)[0].price).toBe(0);

    // If order has show_item_prices = true, individual prices are exposed
    db.orders.forEach((o) => {
      o.show_item_prices = true;
    });
    const detailedViewer = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'GET', url: `/api/public/quote?token=${encodeURIComponent(retryToken)}` }),
      detailedViewer.res,
      deps
    );
    expect(detailedViewer.res.statusCode).toBe(200);
    const detailedQuote = detailedViewer.getJson<{ quote: Record<string, unknown> }>().quote;
    expect(detailedQuote.show_item_prices).toBe(true);
    expect(Number((detailedQuote.items as Array<Record<string, unknown>>)[0].price)).toBeGreaterThan(0);

    // Unknown token returns 404
    const unknown = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'GET', url: '/api/public/quote?token=missingtokenmissingtoken1234' }),
      unknown.res,
      deps
    );
    expect(unknown.res.statusCode).toBe(404);

    // Expired token returns 410 QUOTE_TOKEN_EXPIRED
    const expiredViewer = createMockRes();
    const pastWindowNow = new Date(fixedNow.getTime() + 31 * 86_400_000);
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'GET', url: `/api/public/quote?token=${encodeURIComponent(retryToken)}` }),
      expiredViewer.res,
      { ...deps, now: () => pastWindowNow }
    );
    expect(expiredViewer.res.statusCode).toBe(410);
    expect(expiredViewer.getJson().code).toBe('QUOTE_TOKEN_EXPIRED');
  });
});

describe('P1 AI menu failover & P3 Review moderation flow', () => {
  it('fails fast on 401 auth errors, fails over across models on 404, and filters unknown/unavailable AI dish IDs', async () => {
    const db = createMockDb();
    let authCallCount = 0;

    const authBrokenFetch: typeof fetch = async () => {
      authCallCount += 1;
      return new Response('invalid api key', { status: 401 });
    };

    const authFailRes = createMockRes();
    await handlePublicAiMenu(
      createMockReq({ method: 'POST', body: { prompt: 'אירוע חלבי ל-20 אורחים', adults: 20 } }),
      authFailRes.res,
      { queryFn: db.queryFn, env: createTestEnv(), fetchImpl: authBrokenFetch }
    );
    expect(authCallCount).toBe(1);
    expect(authFailRes.res.statusCode).toBe(503);
    expect(authFailRes.getJson()).toMatchObject({
      code: 'AI_MODEL_MISCONFIGURED',
      upstreamStatus: 401,
      fallbackToManual: true,
    });

    let notFoundCalls = 0;
    const all404Fetch: typeof fetch = async () => {
      notFoundCalls += 1;
      return new Response('model not found', { status: 404 });
    };

    const fail404Res = createMockRes();
    await handlePublicAiMenu(
      createMockReq({ method: 'POST', ip: '198.51.100.12', body: { prompt: 'אירוע חלבי ל-20 אורחים', adults: 20 } }),
      fail404Res.res,
      { queryFn: db.queryFn, env: createTestEnv(), fetchImpl: all404Fetch }
    );
    expect(notFoundCalls).toBe(5);
    expect(fail404Res.res.statusCode).toBe(503);
    expect(fail404Res.getJson()).toMatchObject({
      code: 'AI_MODEL_MISCONFIGURED',
      fallbackToManual: true,
    });

    const validFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        { id: 'dish-1', quantity: 2, note: 'מומלץ לפתיחה' },
                        { id: 'dish-unavailable', quantity: 1 },
                        { id: 'invented-id', quantity: 3 },
                      ],
                      explanation: 'הצעה לתפריט חלבי.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const okRes = createMockRes();
    await handlePublicAiMenu(
      createMockReq({ method: 'POST', body: { prompt: 'אירוע ל-20 אורחים עם רגישות לגלוטן', adults: 20 } }),
      okRes.res,
      { queryFn: db.queryFn, env: createTestEnv(), fetchImpl: validFetch }
    );
    expect(okRes.res.statusCode).toBe(200);
    const proposal = okRes.getJson<{
      proposal: { items: Array<{ menuItem: { id: string } }>; requiresDietaryConfirmation: boolean };
    }>().proposal;
    expect(proposal.items.map((i) => i.menuItem.id)).toEqual(['dish-1']);
    expect(proposal.requiresDietaryConfirmation).toBe(true);
  });

  it('sends slim dish fields (name, category, price), fails over across models on 429/503, and returns clean 503 when all models are overloaded', async () => {
    const db = createMockDb();
    const requestBodies: Array<Record<string, unknown>> = [];
    const calledUrls: string[] = [];

    // Case 1: 429 -> 503 -> 200 succeeds on fallback model 3 and resolves dishes returned by name
    const transientFetch: typeof fetch = async (url, init) => {
      calledUrls.push(String(url));
      requestBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      const attempt = calledUrls.length;
      if (attempt === 1) {
        return new Response('Rate limit exceeded', { status: 429 });
      }
      if (attempt === 2) {
        return new Response('Service temporarily unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [{ name: 'סלט חגיגי', quantity: 2, note: 'פתיח מרענן' }],
                      explanation: 'הצעה מותאמת לאירוע שלך.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const retryOkRes = createMockRes();
    await handlePublicAiMenu(
      createMockReq({ method: 'POST', body: { prompt: 'בראנץ׳ חלבי ל-20 איש', adults: 20 } }),
      retryOkRes.res,
      { queryFn: db.queryFn, env: createTestEnv(), fetchImpl: transientFetch }
    );
    expect(calledUrls.length).toBe(3);
    expect(retryOkRes.res.statusCode).toBe(200);
    const okPayload = retryOkRes.getJson<{
      proposal: { items: Array<{ menuItem: { id: string; name: string } }> };
    }>();
    expect(okPayload.proposal.items.map((i) => i.menuItem.id)).toEqual(['dish-1']);

    // Verify prompt catalog contains ONLY name, category, and price (no full description/metadata)
    const sentContents = requestBodies[0].contents as Array<{ parts: Array<{ text: string }> }>;
    const parsedUserMsg = JSON.parse(sentContents[0].parts[0].text) as {
      catalog: Array<Record<string, unknown>>;
    };
    expect(parsedUserMsg.catalog).toEqual([
      { name: 'סלט חגיגי', category: 'Salads', price: 120 },
    ]);

    // Case 2: Persistent 503 across all failover models logs full upstream body and returns clean Hebrew/English 503
    const longErrorBody = `UPSTREAM_DETAIL_${'X'.repeat(350)}_END`;
    let persistentCalls = 0;
    const persistent503Fetch: typeof fetch = async () => {
      persistentCalls += 1;
      return new Response(longErrorBody, { status: 503 });
    };

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failRes = createMockRes();
      await handlePublicAiMenu(
        createMockReq({
          method: 'POST',
          ip: '198.51.100.77',
          body: { prompt: 'הרמת כוסית במשרד ל-30 איש', adults: 30 },
        }),
        failRes.res,
        { queryFn: db.queryFn, env: createTestEnv(), fetchImpl: persistent503Fetch }
      );

      expect(persistentCalls).toBe(5);
      expect(failRes.res.statusCode).toBe(503);
      const failJson = failRes.getJson<{
        code: string;
        upstreamStatus: number;
        fallbackToManual: boolean;
        errorHe: string;
        errorEn: string;
      }>();
      expect(failJson.code).toBe('AI_OVERLOADED');
      expect(failJson.upstreamStatus).toBe(503);
      expect(failJson.fallbackToManual).toBe(true);
      expect(failJson.errorHe.length).toBeGreaterThan(10);
      expect(failJson.errorEn.length).toBeGreaterThan(10);

      expect(errSpy).toHaveBeenCalledTimes(5);
      expect(String(errSpy.mock.calls[0][0])).toContain('status=503');
      expect(String(errSpy.mock.calls[0][1])).toBe(longErrorBody);
    } finally {
      errSpy.mockRestore();
    }
  }, 10000);

  it('stores public reviews as pending until approved by authenticated admin', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv() };

    const submit = createMockRes();
    await handlePublicReviewsEndpoint(
      createMockReq({
        method: 'POST',
        body: { customer_name: 'יעל', rating: 5, comment: 'אוכל נהדר ושירות מקסים' },
      }),
      submit.res,
      deps
    );
    expect(submit.res.statusCode).toBe(201);
    expect(submit.getJson().status).toBe('pending');

    // Public bootstrap does not leak unapproved pending reviews
    const boot1 = createMockRes();
    await handlePublicBootstrap(createMockReq({ method: 'GET' }), boot1.res, deps);
    expect(boot1.getJson<{ reviews: unknown[] }>().reviews).toHaveLength(0);

    // Admin logs in and approves review
    const login = createMockRes();
    await handleAdminAuth(
      createMockReq({ method: 'POST', body: { password: 'StrongTestPassword!123' } }),
      login.res,
      deps
    );
    const reviewId = String(submit.getJson().id);

    const approve = createMockRes();
    await handleAdminCatalog(
      createMockReq({
        method: 'PATCH',
        url: '/api/admin/catalog?resource=reviews',
        body: { id: reviewId, status: 'approved' },
        headers: { cookie: login.getCookiesToSend() },
      }),
      approve.res,
      deps
    );
    expect(approve.res.statusCode).toBe(200);

    const boot2 = createMockRes();
    await handlePublicBootstrap(createMockReq({ method: 'GET' }), boot2.res, deps);
    expect(boot2.getJson<{ reviews: Array<{ id: string }> }>().reviews.map((r) => r.id)).toEqual([reviewId]);
  });

  it('resolves existing Vercel env fallbacks in production and handles GET /api/admin/auth without 500 when DB is missing', async () => {
    const prodFallback = getServerEnv({
      VERCEL: '1',
      VITE_NEON_DATABASE_URL: 'postgres://vercel-neon',
      VITE_GEMINI_API_KEY: 'g-key',
    });
    expect(prodFallback.isProduction).toBe(true);
    expect(prodFallback.databaseUrl).toBe('postgres://vercel-neon');
    expect(prodFallback.geminiApiKey).toBe('g-key');

    const canonicalFirst = getServerEnv({
      VERCEL: '1',
      DATABASE_URL: 'postgres://canonical-db',
      VITE_NEON_DATABASE_URL: 'postgres://vercel-neon',
    });
    expect(canonicalFirst.databaseUrl).toBe('postgres://canonical-db');

    const authNoDbRes = createMockRes();
    await handleAdminAuth(createMockReq({ method: 'GET' }), authNoDbRes.res, getRuntimeDeps({}));
    expect(authNoDbRes.res.statusCode).toBe(200);
    expect(authNoDbRes.getJson()).toEqual({ authenticated: false, expiresAt: null });

    const prevKeys = {
      DATABASE_URL: process.env.DATABASE_URL,
      POSTGRES_URL: process.env.POSTGRES_URL,
      NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
      VITE_NEON_DATABASE_URL: process.env.VITE_NEON_DATABASE_URL,
    };
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.NEON_DATABASE_URL;
    delete process.env.VITE_NEON_DATABASE_URL;
    try {
      const runtimeAuthRes = createMockRes();
      await withRuntimeHandler(handleAdminAuth)(createMockReq({ method: 'GET' }), runtimeAuthRes.res);
      expect(runtimeAuthRes.res.statusCode).toBe(200);
      expect(runtimeAuthRes.getJson()).toEqual({ authenticated: false, expiresAt: null });
    } finally {
      for (const [k, v] of Object.entries(prevKeys)) {
        if (v !== undefined) process.env[k] = v;
      }
    }
  });

  it('masks menu prices for public visitors in catalog mode while preserving real prices for authenticated admins', async () => {
    const db = createMockDb();
    // Simulate Neon NUMERIC(10,2) string serialization
    db.menuItems[0].price = '120.00';
    db.menuItems[1].price = '180.50';
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv() };

    const publicBoot = createMockRes();
    await handlePublicBootstrap(createMockReq({ method: 'GET' }), publicBoot.res, deps);
    expect(publicBoot.res.statusCode).toBe(200);
    const publicItems = publicBoot.getJson<{ menuItems: Array<{ id: string; price: number }> }>().menuItems;
    expect(publicItems.map((i) => ({ id: i.id, price: i.price }))).toEqual([
      { id: 'dish-1', price: 0 },
      { id: 'dish-unavailable', price: 0 },
    ]);

    const login = createMockRes();
    await handleAdminAuth(
      createMockReq({ method: 'POST', body: { password: 'StrongTestPassword!123' } }),
      login.res,
      deps
    );
    expect(login.res.statusCode).toBe(200);
    const adminCookie = login.getCookiesToSend();

    const adminCatalog = createMockRes();
    await handleAdminCatalog(
      createMockReq({
        method: 'GET',
        url: '/api/admin/catalog?resource=menu',
        headers: { cookie: adminCookie },
      }),
      adminCatalog.res,
      deps
    );
    expect(adminCatalog.res.statusCode).toBe(200);
    const adminItems = adminCatalog.getJson<{ menuItems: Array<{ id: string; price: number }> }>().menuItems;
    expect(adminItems.map((i) => ({ id: i.id, price: i.price }))).toEqual([
      { id: 'dish-1', price: 120 },
      { id: 'dish-unavailable', price: 180.5 },
    ]);

    const adminBoot = createMockRes();
    await handlePublicBootstrap(
      createMockReq({ method: 'GET', headers: { cookie: adminCookie } }),
      adminBoot.res,
      deps
    );
    expect(adminBoot.res.statusCode).toBe(200);
    const adminBootItems = adminBoot.getJson<{ menuItems: Array<{ id: string; price: number }> }>().menuItems;
    expect(adminBootItems.map((i) => ({ id: i.id, price: i.price }))).toEqual([
      { id: 'dish-1', price: 120 },
      { id: 'dish-unavailable', price: 180.5 },
    ]);
  });
});

describe('Web Push notifications, subscriptions, and order push integration', () => {
  const fixedNow = new Date('2026-11-13T10:00:00.000Z');
  // Obviously fake base64url test fixtures (never real VAPID keys)
  const fakeVapidEnv = {
    vapidPublicKey: 'TEST_FAKE_VAPID_PUBLIC_KEY_BASE64URL_0123456789abcdef',
    vapidPrivateKey: 'TEST_FAKE_VAPID_PRIVATE_KEY_SECRET_0123456789abcdef',
    vapidSubject: 'mailto:test-owner@example.com',
  };
  const sampleEndpoint = 'https://fcm.googleapis.com/fcm/send/test-device-token-001';
  const sampleP256dh = 'TEST_FAKE_P256DH_KEY_0123456789abcdefABCDEF_-';
  const sampleAuth = 'TEST_FAKE_AUTH_KEY_0123456789';

  async function loginAdmin(deps: HandlerDeps, ip = '198.51.100.50'): Promise<string> {
    const login = createMockRes();
    await handleAdminAuth(
      createMockReq({ method: 'POST', body: { password: 'StrongTestPassword!123' }, ip }),
      login.res,
      deps
    );
    expect(login.res.statusCode).toBe(200);
    return login.getCookiesToSend();
  }

  it('enforces auth, CSRF origin checks, secret redaction on GET, and strict subscription validation', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv(fakeVapidEnv) };

    // Unauthenticated GET, POST, DELETE must return 401
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const unauth = createMockRes();
      await handleAdminSettings(
        createMockReq({ method, url: '/api/admin/settings?resource=push', body: {} }),
        unauth.res,
        deps
      );
      expect(unauth.res.statusCode).toBe(401);
      expect(unauth.getJson().code).toBe('UNAUTHORIZED');
    }

    const cookie = await loginAdmin(deps, '198.51.100.51');

    // Authenticated POST with mismatched Origin must return 403
    const badOrigin = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: {
          cookie,
          host: 'ayala-catering-app.vercel.app',
          origin: 'https://evil.example',
        },
        body: {
          subscription: {
            endpoint: sampleEndpoint,
            keys: { p256dh: sampleP256dh, auth: sampleAuth },
          },
        },
      }),
      badOrigin.res,
      deps
    );
    expect(badOrigin.res.statusCode).toBe(403);
    expect(badOrigin.getJson().code).toBe('FORBIDDEN_ORIGIN');

    // Reject non-HTTPS endpoint and invalid keys with 400
    const nonHttps = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: {
            endpoint: 'http://fcm.googleapis.com/fcm/send/insecure',
            keys: { p256dh: sampleP256dh, auth: sampleAuth },
          },
        },
      }),
      nonHttps.res,
      deps
    );
    expect(nonHttps.res.statusCode).toBe(400);
    expect(nonHttps.getJson().code).toBe('INVALID_SUBSCRIPTION');

    const badKeys = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: {
            endpoint: sampleEndpoint,
            keys: { p256dh: 'short', auth: 'invalid!@#$' },
          },
        },
      }),
      badKeys.res,
      deps
    );
    expect(badKeys.res.statusCode).toBe(400);
    expect(badKeys.getJson().code).toBe('INVALID_SUBSCRIPTION');

    // Valid subscription is saved and GET exposes public key + safe device metadata only
    const subRes = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie, 'user-agent': 'TestBrowser/1.0' },
        body: {
          device_label: 'Owner Phone',
          subscription: {
            endpoint: sampleEndpoint,
            keys: { p256dh: sampleP256dh, auth: sampleAuth },
          },
        },
      }),
      subRes.res,
      deps
    );
    expect(subRes.res.statusCode).toBe(200);

    const getRes = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'GET',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
      }),
      getRes.res,
      deps
    );
    expect(getRes.res.statusCode).toBe(200);
    const getBody = getRes.getJson<{
      ok: boolean;
      configured: boolean;
      vapidPublicKey: string;
      vapidPrivateKey?: unknown;
      devices: Array<Record<string, unknown>>;
    }>();
    expect(getBody.configured).toBe(true);
    expect(getBody.vapidPublicKey).toBe(fakeVapidEnv.vapidPublicKey);
    expect(getBody.vapidPrivateKey).toBeUndefined();
    expect(getBody.devices).toHaveLength(1);
    expect(getBody.devices[0].p256dh).toBeUndefined();
    expect(getBody.devices[0].auth).toBeUndefined();
    expect(JSON.stringify(getBody)).not.toContain(fakeVapidEnv.vapidPrivateKey);
    expect(JSON.stringify(getBody)).not.toContain(sampleP256dh);
    expect(JSON.stringify(getBody)).not.toContain(sampleAuth);
  });

  it('upserts duplicate subscription endpoints idempotently and deletes by id or endpoint', async () => {
    const db = createMockDb();
    const deps: HandlerDeps = { queryFn: db.queryFn, env: createTestEnv(fakeVapidEnv) };
    const cookie = await loginAdmin(deps, '198.51.100.52');

    // Subscribe twice with the same endpoint and rotated keys
    const first = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          device_label: 'Kitchen iPad',
          subscription: {
            endpoint: sampleEndpoint,
            keys: { p256dh: sampleP256dh, auth: sampleAuth },
          },
        },
      }),
      first.res,
      deps
    );
    expect(first.res.statusCode).toBe(200);

    const rotatedP256dh = 'TEST_FAKE_P256DH_ROTATED_9876543210fedcba';
    const second = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          device_label: 'Kitchen iPad Updated',
          subscription: {
            endpoint: sampleEndpoint,
            keys: { p256dh: rotatedP256dh, auth: sampleAuth },
          },
        },
      }),
      second.res,
      deps
    );
    expect(second.res.statusCode).toBe(200);

    const list1 = createMockRes();
    await handleAdminSettings(
      createMockReq({ method: 'GET', url: '/api/admin/settings?resource=push', headers: { cookie } }),
      list1.res,
      deps
    );
    const devices1 = list1.getJson<{ devices: Array<{ id: string; device_label: string }> }>().devices;
    expect(devices1).toHaveLength(1);
    expect(devices1[0].device_label).toBe('Kitchen iPad Updated');
    expect(db.pushSubscriptions[0].p256dh).toBe(rotatedP256dh);

    // Delete by id
    const delById = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'DELETE',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: { id: devices1[0].id },
      }),
      delById.res,
      deps
    );
    expect(delById.res.statusCode).toBe(200);
    expect(delById.getJson().deleted).toBe(1);
    expect(db.pushSubscriptions).toHaveLength(0);

    // Re-subscribe and delete by endpoint
    const resub = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: {
            endpoint: sampleEndpoint,
            keys: { p256dh: sampleP256dh, auth: sampleAuth },
          },
        },
      }),
      resub.res,
      deps
    );
    expect(resub.res.statusCode).toBe(200);
    expect(db.pushSubscriptions).toHaveLength(1);

    const delByEndpoint = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'DELETE',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: { endpoint: sampleEndpoint },
      }),
      delByEndpoint.res,
      deps
    );
    expect(delByEndpoint.res.statusCode).toBe(200);
    expect(delByEndpoint.getJson().deleted).toBe(1);
    expect(db.pushSubscriptions).toHaveLength(0);
  });

  it('cleans up expired 410/404 subscriptions and records failure_count + sanitized last_error on transient 500 errors', async () => {
    const db = createMockDb();
    const endpoint410 = 'https://fcm.googleapis.com/fcm/send/expired-410';
    const endpoint404 = 'https://fcm.googleapis.com/fcm/send/expired-404';
    const endpoint500 = 'https://fcm.googleapis.com/fcm/send/transient-500';

    const pushSendFn = vi.fn(async (sub: { endpoint: string }) => {
      if (sub.endpoint === endpoint410) {
        const err = Object.assign(new Error('Subscription gone'), { statusCode: 410 });
        throw err;
      }
      if (sub.endpoint === endpoint404) {
        const err = Object.assign(new Error('Subscription not found'), { statusCode: 404 });
        throw err;
      }
      const err = Object.assign(
        new Error(`Upstream error leaking ${fakeVapidEnv.vapidPrivateKey} and ${sampleAuth}`),
        { statusCode: 500 }
      );
      throw err;
    });

    const deps: HandlerDeps = {
      queryFn: db.queryFn,
      env: createTestEnv(fakeVapidEnv),
      pushSendFn,
    };
    const cookie = await loginAdmin(deps, '198.51.100.53');

    // Subscribe 410 device and send targeted test push -> deleted & removed: 1
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: { endpoint: endpoint410, keys: { p256dh: sampleP256dh, auth: sampleAuth } },
        },
      }),
      createMockRes().res,
      deps
    );
    const test410 = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: { action: 'test', endpoint: endpoint410 },
      }),
      test410.res,
      deps
    );
    expect(test410.res.statusCode).toBe(200);
    expect(test410.getJson()).toMatchObject({ ok: true, attempted: 1, sent: 0, failed: 0, removed: 1 });
    expect(db.pushSubscriptions.find((s) => s.endpoint === endpoint410)).toBeUndefined();

    // Subscribe 404 device and send targeted test push -> deleted & removed: 1
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: { endpoint: endpoint404, keys: { p256dh: sampleP256dh, auth: sampleAuth } },
        },
      }),
      createMockRes().res,
      deps
    );
    const test404 = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: { action: 'test', endpoint: endpoint404 },
      }),
      test404.res,
      deps
    );
    expect(test404.res.statusCode).toBe(200);
    expect(test404.getJson()).toMatchObject({ ok: true, attempted: 1, sent: 0, failed: 0, removed: 1 });
    expect(db.pushSubscriptions.find((s) => s.endpoint === endpoint404)).toBeUndefined();

    // Subscribe 500 device and send targeted test push -> kept, failure_count incremented, secrets redacted in last_error
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: { endpoint: endpoint500, keys: { p256dh: sampleP256dh, auth: sampleAuth } },
        },
      }),
      createMockRes().res,
      deps
    );
    const test500 = createMockRes();
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: { action: 'test', endpoint: endpoint500 },
      }),
      test500.res,
      deps
    );
    expect(test500.res.statusCode).toBe(200);
    expect(test500.getJson()).toMatchObject({ ok: true, attempted: 1, sent: 0, failed: 1, removed: 0 });
    const kept = db.pushSubscriptions.find((s) => s.endpoint === endpoint500);
    expect(kept).toBeDefined();
    expect(kept?.failure_count).toBe(1);
    expect(kept?.last_error).toContain('HTTP 500');
    expect(kept?.last_error).toContain('[REDACTED]');
    expect(kept?.last_error).not.toContain(fakeVapidEnv.vapidPrivateKey);
    expect(kept?.last_error).not.toContain(sampleAuth);
  });

  it('sends minimal PII-free push on new quote, stays non-blocking on push errors/missing VAPID, and skips push on deduplicated retries', async () => {
    const db = createMockDb();
    const sentPayloads: Array<Record<string, unknown>> = [];
    const pushSendFn = vi.fn(async (_sub, payloadStr: string) => {
      sentPayloads.push(JSON.parse(payloadStr) as Record<string, unknown>);
      return { statusCode: 201 };
    });

    const deps: HandlerDeps = {
      queryFn: db.queryFn,
      env: createTestEnv(fakeVapidEnv),
      now: () => fixedNow,
      pushSendFn,
    };

    const cookie = await loginAdmin(deps, '198.51.100.54');
    await handleAdminSettings(
      createMockReq({
        method: 'POST',
        url: '/api/admin/settings?resource=push',
        headers: { cookie },
        body: {
          subscription: { endpoint: sampleEndpoint, keys: { p256dh: sampleP256dh, auth: sampleAuth } },
        },
      }),
      createMockRes().res,
      deps
    );

    const quoteBody = {
      customerName: 'שרה כהן',
      customerPhone: '054-747-4764',
      eventDate: '2026-11-22',
      eventTime: '19:00',
      eventType: 'premium',
      deliveryMethod: 'delivery',
      deliveryAddress: 'קדומים, רחוב הזית 5',
      resolvedLocation: 'קדומים',
      distanceKm: 10,
      adultCount: 30,
      childCount: 0,
      wantsSetup: false,
      items: [{ menuItemId: 'dish-1', quantity: 2 }],
    };

    // 1. Fresh quote creation dispatches minimal lock-screen push without PII
    const created = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'POST', body: quoteBody, ip: '192.0.2.50' }),
      created.res,
      deps
    );
    expect(created.res.statusCode).toBe(201);
    const createdJson = created.getJson<{
      ok: boolean;
      reference_code: string;
      notification_status: string;
    }>();
    expect(createdJson.ok).toBe(true);
    expect(createdJson.notification_status).toBe('unconfigured');
    expect(pushSendFn).toHaveBeenCalledTimes(1);
    expect(sentPayloads).toHaveLength(1);
    const pushPayload = sentPayloads[0];
    expect(pushPayload.title).toBe('הזמנה חדשה');
    expect(String(pushPayload.body)).toContain(createdJson.reference_code);
    expect(String(pushPayload.body)).toContain('2026-11-22');
    expect(String(pushPayload.body)).toContain('1');
    expect(pushPayload.orderId).toBe(db.orders[0].id);
    const serializedPush = JSON.stringify(pushPayload);
    expect(serializedPush).not.toContain('שרה כהן');
    expect(serializedPush).not.toContain('054-747-4764');
    expect(serializedPush).not.toContain('0547474764');
    expect(serializedPush).not.toContain('רחוב הזית');

    // 2. Deduplicated repeat quote returns 200 and sends NO push
    pushSendFn.mockClear();
    const dedup = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({ method: 'POST', body: quoteBody, ip: '192.0.2.50' }),
      dedup.res,
      deps
    );
    expect(dedup.res.statusCode).toBe(200);
    expect(dedup.getJson().deduplicated).toBe(true);
    expect(pushSendFn).not.toHaveBeenCalled();

    // 3. Failing pushSendFn still returns 201 and preserves notification_status
    const failingPush = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const failedPushRes = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({
        method: 'POST',
        body: { ...quoteBody, eventDate: '2026-11-25' },
        ip: '192.0.2.51',
      }),
      failedPushRes.res,
      { ...deps, pushSendFn: failingPush }
    );
    expect(failedPushRes.res.statusCode).toBe(201);
    expect(failedPushRes.getJson()).toMatchObject({
      ok: true,
      deduplicated: false,
      notification_status: 'unconfigured',
    });
    expect(failingPush).toHaveBeenCalledTimes(1);

    // 4. Missing VAPID keys still returns 201 and does not call pushSendFn
    const unconfiguredPush = vi.fn();
    const noVapidRes = createMockRes();
    await handlePublicQuoteEndpoint(
      createMockReq({
        method: 'POST',
        body: { ...quoteBody, eventDate: '2026-11-26' },
        ip: '192.0.2.52',
      }),
      noVapidRes.res,
      {
        queryFn: db.queryFn,
        env: createTestEnv(),
        now: () => fixedNow,
        pushSendFn: unconfiguredPush,
      }
    );
    expect(noVapidRes.res.statusCode).toBe(201);
    expect(noVapidRes.getJson()).toMatchObject({
      ok: true,
      deduplicated: false,
      notification_status: 'unconfigured',
    });
    expect(unconfiguredPush).not.toHaveBeenCalled();
  });
});
