import { JWT } from 'google-auth-library';
import { logger } from '../shared/logger.js';

// Push senders. send() returns { messageId } once the gateway accepted the message, or throws PushError.
// Gateway accepted is not displayed: the app decides whether to show it (logged-in account, eventKey).
export class PushError extends Error {
  constructor(code, { retryable = false, unregistered = false } = {}) {
    super(code);
    this.name = 'PushError';
    this.code = code;
    this.retryable = retryable;
    this.unregistered = unregistered;
  }
}

// `none` is the default: the worker then sends nothing and reminders stay pending.
export function createPushSender(config, { fetch = globalThis.fetch, getAccessToken } = {}) {
  if (config.PUSH_PROVIDER === 'fcm') return createFcmSender(config, fetch, getAccessToken);
  return { name: 'none', configured: false };
}

// FCM error codes (google.firebase.fcm.v1.FcmError) whose token will never work again.
const TOKEN_GONE = ['UNREGISTERED', 'SENDER_ID_MISMATCH'];

function createFcmSender(config, fetch, getAccessToken) {
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.FCM_PROJECT_ID)}/messages:send`;
  if (!getAccessToken) {
    // google-auth-library caches the OAuth token and refreshes it before expiry.
    const client = new JWT({
      email: config.FCM_CLIENT_EMAIL,
      key: config.FCM_PRIVATE_KEY.replaceAll('\\n', '\n'),
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    });
    getAccessToken = async () => (await client.getAccessToken()).token;
  }
  // Logs status/code only: never the push token, the OAuth token or the private key.
  const failure = (code, options, fields) => {
    logger.error('push_request_failed', { provider: 'fcm', code, ...fields });
    return new PushError(code, options);
  };

  return {
    name: 'fcm',
    configured: true,
    // Data-only message: the app builds the notification itself, so it can drop pushes for a logged-out
    // account and show each eventKey once. FCM drops the message after `ttl` (the end of the task).
    async send({ token, data, collapseKey, ttlSeconds }) {
      let accessToken;
      try {
        accessToken = await getAccessToken();
      } catch (error) {
        throw failure('PUSH_UNAVAILABLE', { retryable: true }, { stage: 'oauth', cause: error?.code ?? error?.name });
      }
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            message: {
              token,
              data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)])),
              android: { priority: 'HIGH', ttl: `${Math.max(1, Math.floor(ttlSeconds))}s`, collapse_key: collapseKey },
            },
          }),
          signal: AbortSignal.timeout(10000),
        });
      } catch (error) {
        throw failure('PUSH_UNAVAILABLE', { retryable: true }, { cause: error?.cause?.code ?? error?.name });
      }
      const body = await response.json().catch(() => null);
      if (response.ok && typeof body?.name === 'string') return { messageId: body.name.slice(0, 500) };
      const fcmCode = body?.error?.details?.find((detail) => detail?.errorCode)?.errorCode ?? body?.error?.status;
      if (TOKEN_GONE.includes(fcmCode)) {
        throw new PushError(fcmCode === 'UNREGISTERED' ? 'TOKEN_UNREGISTERED' : 'TOKEN_SENDER_MISMATCH', {
          unregistered: true,
        });
      }
      // 400: payload or token format rejected; do not revoke on it, a payload bug would drop every device.
      if (response.status === 400) throw failure('PUSH_REJECTED', {}, { status: 400, fcm: fcmCode });
      // 401/403: credentials or project misconfigured (retry after it is fixed); 429/5xx: transient.
      throw failure('PUSH_UNAVAILABLE', { retryable: true }, { status: response.status, fcm: fcmCode });
    },
  };
}
