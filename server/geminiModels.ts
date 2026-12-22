// Centralized Gemini model selection, dynamic ListModels discovery, thinking config, and health checks.

import { sha1Hex } from './crypto.js';

export const GEMINI_FAILOVER_MODELS: readonly string[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-2.0-flash',
];

export const MODEL_DISCOVERY_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MODEL_DISCOVERY_TIMEOUT_MS = 4_000;

const EXCLUDED_MODEL_SUBSTRINGS = [
  'tts',
  'image',
  'audio',
  'thinking',
  'live',
  'robotics',
  'gemini-1.',
];

interface DiscoveryCacheEntry {
  apiKeyHash: string;
  fetchedAt: number;
  models: string[];
}

let discoveryCache: DiscoveryCacheEntry | null = null;

export function resetGeminiModelDiscoveryCache(): void {
  discoveryCache = null;
}

export function sanitizeGeminiModelId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^models\//i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .toLowerCase();
  return cleaned;
}

export function dedupeModels(models: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of models) {
    const id = sanitizeGeminiModelId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function parseGeminiModelsList(raw: string | undefined | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  return dedupeModels(raw.split(','));
}

export function parseEnvGeminiModels(
  source: Record<string, string | undefined> = process.env
): string[] {
  const listModels = parseGeminiModelsList(source.GEMINI_MODELS);
  const singleModel = sanitizeGeminiModelId(
    source.GEMINI_MODEL || source.VITE_GEMINI_MODEL || ''
  );
  return dedupeModels(singleModel ? [...listModels, singleModel] : listModels);
}

/**
 * Disables thinking tokens only for thinking-capable non-lite Flash models
 * (gemini-flash-latest and gemini-2.5/3.x/4.x-flash; never -lite or 2.0).
 */
export function shouldDisableThinkingForModel(model: string): boolean {
  const id = sanitizeGeminiModelId(model);
  if (!id || id.includes('lite')) return false;
  if (id === 'gemini-flash-latest') return true;

  const match = /^gemini-(\d+)(?:\.(\d+))?-flash(?:$|-)/.exec(id);
  if (!match) return false;

  const major = Number(match[1]);
  const minor = match[2] !== undefined ? Number(match[2]) : 0;
  if (major > 2) return true;
  if (major === 2 && minor >= 5) return true;
  return false;
}

interface ParsedFlashRank {
  major: number;
  minor: number;
  isStable: number; // 1 = stable, 0 = preview/exp
  isNonLite: number; // 1 = non-lite, 0 = lite
  id: string;
}

function parseFlashRank(id: string): ParsedFlashRank {
  const versionMatch = /^gemini-(\d+)(?:\.(\d+))?/.exec(id);
  const major = versionMatch ? Number(versionMatch[1]) : 0;
  const minor = versionMatch && versionMatch[2] !== undefined ? Number(versionMatch[2]) : 0;
  const isPreviewOrExp = /(?:^|-)(?:preview|exp)(?:$|-)/.test(id);
  const isLite = /(?:^|-)lite(?:$|-)/.test(id);
  return {
    major,
    minor,
    isStable: isPreviewOrExp ? 0 : 1,
    isNonLite: isLite ? 0 : 1,
    id,
  };
}

export function compareDiscoveredFlashModels(a: string, b: string): number {
  const ra = parseFlashRank(a);
  const rb = parseFlashRank(b);
  if (ra.major !== rb.major) return rb.major - ra.major;
  if (ra.minor !== rb.minor) return rb.minor - ra.minor;
  if (ra.isStable !== rb.isStable) return rb.isStable - ra.isStable;
  if (ra.isNonLite !== rb.isNonLite) return rb.isNonLite - ra.isNonLite;
  return ra.id.localeCompare(rb.id);
}

interface GoogleListModelsResponse {
  models?: Array<{
    name?: string;
    supportedGenerationMethods?: string[];
  }>;
}

export interface DiscoverGeminiModelsOptions {
  forceRefresh?: boolean;
  allowInTest?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function isTestEnvironment(): boolean {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
}

interface DiscoveryInternalResult {
  models: string[];
  upstreamStatus?: number;
  upstreamError?: string;
}

async function fetchGeminiFlashModels(
  apiKey: string,
  options: DiscoverGeminiModelsOptions = {}
): Promise<DiscoveryInternalResult> {
  const trimmedKey = (apiKey || '').trim();
  if (!trimmedKey) return { models: [] };

  const nowFn = options.now ?? (() => Date.now());
  const nowMs = nowFn();
  const keyHash = sha1Hex(trimmedKey);

  if (
    !options.forceRefresh &&
    discoveryCache &&
    discoveryCache.apiKeyHash === keyHash &&
    nowMs - discoveryCache.fetchedAt < MODEL_DISCOVERY_TTL_MS
  ) {
    return { models: discoveryCache.models };
  }

  const liveAllowedInTest =
    Boolean(options.allowInTest) || process.env.FORCE_LIVE_MODEL_DISCOVERY_IN_TEST === '1';
  if (isTestEnvironment() && !liveAllowedInTest) {
    return {
      models: discoveryCache && discoveryCache.apiKeyHash === keyHash ? discoveryCache.models : [],
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_DISCOVERY_TIMEOUT_MS);

  try {
    const resp = await fetchFn(endpoint, {
      method: 'GET',
      headers: {
        'x-goog-api-key': trimmedKey,
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        models: discoveryCache && discoveryCache.apiKeyHash === keyHash ? discoveryCache.models : [],
        upstreamStatus: resp.status,
        upstreamError: errText.slice(0, 600),
      };
    }

    const payload = (await resp.json()) as GoogleListModelsResponse;
    const rawModels = Array.isArray(payload?.models) ? payload.models : [];

    const filtered: string[] = [];
    for (const entry of rawModels) {
      const methods = Array.isArray(entry?.supportedGenerationMethods)
        ? entry.supportedGenerationMethods
        : [];
      if (!methods.includes('generateContent')) continue;

      const id = sanitizeGeminiModelId(entry?.name || '');
      if (!id.startsWith('gemini-') || !id.includes('flash')) continue;
      if (EXCLUDED_MODEL_SUBSTRINGS.some((bad) => id.includes(bad))) continue;

      filtered.push(id);
    }

    const sorted = dedupeModels(filtered).sort(compareDiscoveredFlashModels);
    discoveryCache = {
      apiKeyHash: keyHash,
      fetchedAt: nowMs,
      models: sorted,
    };
    return { models: sorted, upstreamStatus: 200 };
  } catch (err) {
    return {
      models: discoveryCache && discoveryCache.apiKeyHash === keyHash ? discoveryCache.models : [],
      upstreamError: err instanceof Error ? err.message : 'Discovery request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverGeminiFlashModels(
  apiKey: string,
  options: DiscoverGeminiModelsOptions = {}
): Promise<string[]> {
  const result = await fetchGeminiFlashModels(apiKey, options);
  return result.models;
}

export interface ResolveGeminiModelsOptions extends DiscoverGeminiModelsOptions {
  envModels?: string[];
  envSource?: Record<string, string | undefined>;
}

export async function resolveGeminiModelsToTry(
  apiKey: string,
  options: ResolveGeminiModelsOptions = {}
): Promise<string[]> {
  const envModels =
    options.envModels !== undefined
      ? dedupeModels(options.envModels)
      : parseEnvGeminiModels(options.envSource);

  const discovered = await discoverGeminiFlashModels(apiKey, options);
  return dedupeModels([...envModels, ...discovered, ...GEMINI_FAILOVER_MODELS]);
}

export interface GeminiModelsHealthResult {
  ok: boolean;
  configuredModels: string[];
  discoveredFlashModels: string[];
  missingModels: string[];
  upstreamStatus?: number;
  upstreamError?: string;
}

export async function checkGeminiModelsHealth(
  apiKey: string,
  options: ResolveGeminiModelsOptions = {}
): Promise<GeminiModelsHealthResult> {
  const envModels =
    options.envModels !== undefined
      ? dedupeModels(options.envModels)
      : parseEnvGeminiModels(options.envSource);
  const configuredModels = dedupeModels([...envModels, ...GEMINI_FAILOVER_MODELS]);

  const discovery = await fetchGeminiFlashModels(apiKey, {
    ...options,
    forceRefresh: options.forceRefresh ?? true,
  });
  const discoveredFlashModels = discovery.models;

  const activeSet = new Set(discoveredFlashModels);
  const missingModels = configuredModels.filter((m) => !activeSet.has(m));
  const ok = discoveredFlashModels.length > 0 && missingModels.length === 0;

  if (missingModels.length > 0) {
    console.warn(
      `[geminiModels] Health check detected missing configured models: ${missingModels.join(', ')}`
    );
  }

  return {
    ok,
    configuredModels,
    discoveredFlashModels,
    missingModels,
    ...(discovery.upstreamStatus !== undefined ? { upstreamStatus: discovery.upstreamStatus } : {}),
    ...(discovery.upstreamError ? { upstreamError: discovery.upstreamError } : {}),
  };
}

export function isOverloadOrTransientError(status: number, bodyText?: string): boolean {
  if (status === 429 || status === 503) return true;
  const text = (bodyText || '').toLowerCase();
  return (
    text.includes('high demand') ||
    text.includes('unavailable') ||
    text.includes('resource_exhausted') ||
    text.includes('overloaded')
  );
}
