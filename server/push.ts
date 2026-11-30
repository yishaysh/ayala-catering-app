// Server-side Web Push notification dispatcher for owner devices.
// Never throws; missing VAPID configuration disables push gracefully.

import { sendNotification, type PushSubscription, type RequestOptions } from 'web-push';
import type { SqlQueryFn } from './db.js';
import type { ServerEnv } from './env.js';

export interface OwnerPushPayload {
  title: string;
  body: string;
  orderId?: string;
  url?: string;
  tag?: string;
}

export type PushSendFn = (
  subscription: PushSubscription,
  payload: string,
  options: RequestOptions
) => Promise<unknown>;

export interface SendOwnerPushResult {
  configured: boolean;
  attempted: number;
  sent: number;
  failed: number;
  removed: number;
}

interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

const PUSH_SOCKET_TIMEOUT_MS = 4000;
const PUSH_SAFETY_TIMEOUT_MS = 4500;
const PUSH_TTL_SECONDS = 3600;
const MAX_ERROR_LENGTH = 240;

export function isPushConfigured(
  env: Pick<ServerEnv, 'vapidPublicKey' | 'vapidPrivateKey' | 'vapidSubject'>
): boolean {
  return Boolean(
    env.vapidPublicKey?.trim() &&
    env.vapidPrivateKey?.trim() &&
    env.vapidSubject?.trim()
  );
}

function sanitizePushError(err: unknown, secrets: string[]): string {
  const obj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const statusCode = typeof obj?.statusCode === 'number' ? obj.statusCode : undefined;
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof obj?.message === 'string'
      ? obj.message
      : 'Push delivery failed';

  let text = statusCode ? `HTTP ${statusCode}: ${rawMessage}` : rawMessage;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_LENGTH) || 'Push delivery failed';
}

function getErrorStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  return typeof statusCode === 'number' ? statusCode : undefined;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Push request timed out')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function sendOwnerPush(params: {
  queryFn: SqlQueryFn;
  env: Pick<ServerEnv, 'vapidPublicKey' | 'vapidPrivateKey' | 'vapidSubject'>;
  payload: OwnerPushPayload;
  targetEndpoint?: string;
  sendFn?: PushSendFn;
}): Promise<SendOwnerPushResult> {
  const { queryFn, env, payload, targetEndpoint, sendFn } = params;

  try {
    if (!isPushConfigured(env)) {
      return { configured: false, attempted: 0, sent: 0, failed: 0, removed: 0 };
    }

    const rows = targetEndpoint
      ? await queryFn<PushSubscriptionRow>(
          `SELECT id, endpoint, p256dh, auth
           FROM app_push_subscriptions
           WHERE active = TRUE AND endpoint = $1`,
          [targetEndpoint]
        )
      : await queryFn<PushSubscriptionRow>(
          `SELECT id, endpoint, p256dh, auth
           FROM app_push_subscriptions
           WHERE active = TRUE`
        );

    if (!rows || rows.length === 0) {
      return { configured: true, attempted: 0, sent: 0, failed: 0, removed: 0 };
    }

    const vapidSubject = (env.vapidSubject || '').trim();
    const vapidPublicKey = (env.vapidPublicKey || '').trim();
    const vapidPrivateKey = (env.vapidPrivateKey || '').trim();

    const serializedPayload = JSON.stringify(payload);
    const requestOptions: RequestOptions = {
      timeout: PUSH_SOCKET_TIMEOUT_MS,
      TTL: PUSH_TTL_SECONDS,
      urgency: 'high',
      vapidDetails: {
        subject: vapidSubject,
        publicKey: vapidPublicKey,
        privateKey: vapidPrivateKey,
      },
    };
    const sender: PushSendFn =
      sendFn ?? ((subscription, body, options) => sendNotification(subscription, body, options));

    let sent = 0;
    let failed = 0;
    let removed = 0;

    await Promise.allSettled(
      rows.map(async (row) => {
        const subscription: PushSubscription = {
          endpoint: row.endpoint,
          keys: {
            p256dh: row.p256dh,
            auth: row.auth,
          },
        };

        try {
          await withTimeout(
            sender(subscription, serializedPayload, requestOptions),
            PUSH_SAFETY_TIMEOUT_MS
          );
          sent += 1;
          try {
            await queryFn(
              `UPDATE app_push_subscriptions
               SET last_sent_at = NOW(), failure_count = 0, last_error = NULL, updated_at = NOW()
               WHERE id = $1`,
              [row.id]
            );
          } catch {
            // Best-effort status persistence; do not convert a sent push into a failure.
          }
        } catch (err) {
          const statusCode = getErrorStatusCode(err);
          if (statusCode === 404 || statusCode === 410) {
            removed += 1;
            try {
              await queryFn('DELETE FROM app_push_subscriptions WHERE id = $1', [row.id]);
            } catch {
              // Best-effort stale subscription cleanup.
            }
            return;
          }

          failed += 1;
          const safeError = sanitizePushError(err, [vapidPrivateKey, row.p256dh, row.auth]);
          try {
            await queryFn(
              `UPDATE app_push_subscriptions
               SET failure_count = failure_count + 1, last_error = $1, updated_at = NOW()
               WHERE id = $2`,
              [safeError, row.id]
            );
          } catch {
            // Best-effort error recording.
          }
        }
      })
    );

    return {
      configured: true,
      attempted: rows.length,
      sent,
      failed,
      removed,
    };
  } catch {
    return {
      configured: isPushConfigured(env),
      attempted: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    };
  }
}
