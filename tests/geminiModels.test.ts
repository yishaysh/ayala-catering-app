import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GEMINI_FAILOVER_MODELS,
  MODEL_DISCOVERY_TTL_MS,
  checkGeminiModelsHealth,
  discoverGeminiFlashModels,
  parseEnvGeminiModels,
  resetGeminiModelDiscoveryCache,
  resolveGeminiModelsToTry,
  shouldDisableThinkingForModel,
} from '../server/geminiModels.js';
import { handlePublicAiMenu } from '../server/handlers/publicHandlers.js';
import type { ServerEnv } from '../server/env.js';
import type { ApiRequestLike, ApiResponseLike } from '../server/http.js';
import type { SqlQueryFn } from '../server/db.js';

function createTestEnv(overrides: Partial<ServerEnv> = {}): ServerEnv {
  return {
    databaseUrl: 'postgres://test',
    adminPasswordHash: '',
    adminPassword: 'pass',
    sessionSecret: 'a'.repeat(64),
    geminiApiKey: 'test-gemini-key',
    geminiModel: '',
    geminiModels: [],
    cloudinaryCloudName: '',
    cloudinaryApiKey: '',
    cloudinaryApiSecret: '',
    notificationEmail: '',
    contactEmail: '',
    resendApiKey: '',
    resendFromEmail: '',
    notificationWebhookUrl: '',
    notificationWebhookSecret: '',
    siteUrl: 'https://ayala-catering-app.vercel.app/',
    isProduction: false,
    ...overrides,
  };
}

function createMockAiDb(): SqlQueryFn {
  return (async <T = Record<string, unknown>>(sql: string): Promise<T[]> => {
    const q = sql.trim();
    if (q.includes('app_rate_limits')) {
      return [{ hit_count: 1, window_start: new Date().toISOString() }] as unknown as T[];
    }
    if (q.includes('FROM app_settings')) {
      return [
        { key: 'features', value: { showAI: true, showCalculator: true } },
        { key: 'config', value: { ecommerce_mode: false } },
      ] as unknown as T[];
    }
    if (q.includes('FROM menu_items')) {
      return [
        {
          id: 'dish-1',
          name: 'סלט חגיגי',
          name_en: 'Festive Salad',
          category: 'Salads',
          description: 'סלט טרי',
          price: 120,
          unit_type: 'tray',
          serves_min: 8,
          serves_max: 12,
          is_premium: false,
          tags: [],
          dietary_tags: [],
          allergen_info: [],
          availability_status: true,
          image_url: '',
          allowed_modifications: [],
          is_tray: true,
          units_per_tray: 1,
        },
      ] as unknown as T[];
    }
    return [] as unknown as T[];
  }) as SqlQueryFn;
}

function createMockReq(body: unknown): ApiRequestLike {
  return {
    method: 'POST',
    url: '/api/public/ai-menu',
    headers: { 'content-type': 'application/json' },
    body,
    socket: { remoteAddress: '203.0.113.10' },
  };
}

function createMockRes() {
  let raw = '';
  const headers: Record<string, string> = {};
  const res: ApiResponseLike = {
    statusCode: 200,
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
    },
    end(chunk?: string) {
      raw += chunk || '';
    },
  };
  return {
    res,
    getJson<T = Record<string, unknown>>(): T {
      return JSON.parse(raw || '{}') as T;
    },
  };
}

describe('Gemini model selection, discovery, and failover', () => {
  beforeEach(() => {
    resetGeminiModelDiscoveryCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetGeminiModelDiscoveryCache();
  });

  it('disables thinking only for thinking-capable non-lite Flash models', () => {
    expect(shouldDisableThinkingForModel('gemini-2.5-flash')).toBe(true);
    expect(shouldDisableThinkingForModel('gemini-flash-latest')).toBe(true);
    expect(shouldDisableThinkingForModel('gemini-3.0-flash')).toBe(true);
    expect(shouldDisableThinkingForModel('gemini-4.1-flash-preview')).toBe(true);

    expect(shouldDisableThinkingForModel('gemini-2.5-flash-lite')).toBe(false);
    expect(shouldDisableThinkingForModel('gemini-flash-lite-latest')).toBe(false);
    expect(shouldDisableThinkingForModel('gemini-2.0-flash')).toBe(false);
    expect(shouldDisableThinkingForModel('gemini-2.5-pro')).toBe(false);
  });

  it('prioritizes GEMINI_MODELS env var models before discovered and fallback models', async () => {
    const envModels = parseEnvGeminiModels({
      GEMINI_MODELS: '  gemini-3.0-flash , models/gemini-2.5-flash-lite , invalid$chars! ',
    });
    expect(envModels).toEqual(['gemini-3.0-flash', 'gemini-2.5-flash-lite', 'invalidchars']);

    const resolved = await resolveGeminiModelsToTry('test-key', {
      envModels: ['gemini-3.0-flash', 'gemini-2.5-flash-lite'],
    });
    expect(resolved[0]).toBe('gemini-3.0-flash');
    expect(resolved[1]).toBe('gemini-2.5-flash-lite');
    expect(resolved).toContain('gemini-2.5-flash');
    expect(resolved).toContain('gemini-2.0-flash');
    // Deduplicated
    expect(new Set(resolved).size).toBe(resolved.length);
  });

  it('discovers Flash models, filters out tts/image/audio/thinking/live/robotics/1.x, sorts properly, and caches for 6 hours', async () => {
    let fetchCalls = 0;
    let fakeNow = 1_700_000_000_000;

    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-1.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-audio', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-thinking', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-live', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-robotics', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-embed', supportedGenerationMethods: ['embedContent'] },
            { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-preview-05-20', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const first = await discoverGeminiFlashModels('key-1', {
      allowInTest: true,
      fetchImpl: mockFetch,
      now: () => fakeNow,
    });

    expect(fetchCalls).toBe(1);
    expect(first).toEqual([
      'gemini-3.0-flash',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash-preview-05-20',
      'gemini-2.0-flash',
    ]);

    // Within 6-hour TTL -> cached without hitting network
    fakeNow += MODEL_DISCOVERY_TTL_MS - 10_000;
    const second = await discoverGeminiFlashModels('key-1', {
      allowInTest: true,
      fetchImpl: mockFetch,
      now: () => fakeNow,
    });
    expect(fetchCalls).toBe(1);
    expect(second).toEqual(first);

    // Past 6-hour TTL -> refreshes
    fakeNow += 20_000;
    await discoverGeminiFlashModels('key-1', {
      allowInTest: true,
      fetchImpl: mockFetch,
      now: () => fakeNow,
    });
    expect(fetchCalls).toBe(2);
  });

  it('checkGeminiModelsHealth detects missing configured models and logs a warning', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const health = await checkGeminiModelsHealth('key-health', {
      allowInTest: true,
      envModels: ['gemini-deprecated-flash'],
      fetchImpl: mockFetch,
    });

    expect(health.ok).toBe(false);
    expect(health.discoveredFlashModels).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);
    expect(health.missingModels).toContain('gemini-deprecated-flash');
    expect(health.missingModels).toContain('gemini-2.0-flash');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('fails over from primary model on HTTP 503 to fallback model and applies thinkingConfig selectively', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const calledModels: string[] = [];
    const generationConfigs: Array<Record<string, unknown>> = [];

    const failoverFetch: typeof fetch = async (url, init) => {
      const urlStr = String(url);
      const match = /\/models\/([^:]+):generateContent/.exec(urlStr);
      const model = match ? decodeURIComponent(match[1]) : 'unknown';
      calledModels.push(model);

      const parsedBody = JSON.parse(String(init?.body || '{}')) as {
        generationConfig?: Record<string, unknown>;
      };
      generationConfigs.push(parsedBody.generationConfig || {});

      if (calledModels.length === 1) {
        return new Response('{"error":{"status":"UNAVAILABLE","message":"high demand"}}', {
          status: 503,
        });
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [{ name: 'סלט חגיגי', quantity: 2, note: 'פתיח' }],
                      explanation: 'הצעה חלבית מרעננת.',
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

    const mockRes = createMockRes();
    await handlePublicAiMenu(createMockReq({ prompt: 'אירוע חלבי ל-20 אורחים', adults: 20 }), mockRes.res, {
      queryFn: createMockAiDb(),
      env: createTestEnv(),
      fetchImpl: failoverFetch,
    });

    expect(mockRes.res.statusCode).toBe(200);
    expect(calledModels).toEqual([GEMINI_FAILOVER_MODELS[0], GEMINI_FAILOVER_MODELS[1]]);
    // Primary (gemini-2.5-flash) disables thinking; fallback (gemini-2.5-flash-lite) does NOT
    expect(generationConfigs[0].thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(generationConfigs[1].thinkingConfig).toBeUndefined();
    expect(errSpy).toHaveBeenCalled();
  });

  it('returns clean HTTP 503 with user-friendly message when all models are overloaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calledModels: string[] = [];

    const overloadedFetch: typeof fetch = async (url) => {
      const match = /\/models\/([^:]+):generateContent/.exec(String(url));
      calledModels.push(match ? decodeURIComponent(match[1]) : 'unknown');
      return new Response('{"error":{"status":"UNAVAILABLE","message":"Model experiencing high demand"}}', {
        status: 503,
      });
    };

    const mockRes = createMockRes();
    await handlePublicAiMenu(createMockReq({ prompt: 'אירוע חלבי ל-30 אורחים', adults: 30 }), mockRes.res, {
      queryFn: createMockAiDb(),
      env: createTestEnv(),
      fetchImpl: overloadedFetch,
    });

    expect(calledModels).toEqual([...GEMINI_FAILOVER_MODELS]);
    expect(mockRes.res.statusCode).toBe(503);
    const json = mockRes.getJson<{ code: string; errorHe: string; errorEn: string; fallbackToManual: boolean }>();
    expect(json.code).toBe('AI_OVERLOADED');
    expect(json.fallbackToManual).toBe(true);
    expect(json.errorHe).not.toContain('UNAVAILABLE');
    expect(json.errorEn).not.toContain('{"error"');
  });
});
