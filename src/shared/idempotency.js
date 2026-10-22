import { createHash } from 'node:crypto';
import { conflict } from './errors/app-error.js';

// Idempotent writes: the client sends clientRequestId, the server keeps one row per
// (user, scope, request) in learning.learning_requests together with the response.

export function hashPayload(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

// Contracts accept readable request IDs; PostgreSQL stores UUIDs. Map every ID deterministically.
// Never change `seed` or `variant` for an existing scope: a retried request would run twice.
export function requestUuid(seed, variant) {
  const hex = createHash('sha256').update(seed).digest('hex');
  const variantDigit = variant ?? ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variantDigit}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const requestConflict = () => conflict('Request ID was already used with a different payload.');

// Use the transaction client: the claimed row stays locked until the transaction ends.
export function createRequestLog(db) {
  return {
    // Returns the saved response of an earlier identical request, or null when this request must run.
    async claim({ userId, scope, requestId, payloadHash, onConflict = requestConflict }) {
      await db.query(`INSERT INTO learning.learning_requests (user_id, scope, client_request_id, payload_hash)
        VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, scope, client_request_id) DO NOTHING`, [userId, scope, requestId, payloadHash]);
      const { rows: [request] } = await db.query(`SELECT payload_hash AS "payloadHash", response FROM learning.learning_requests
        WHERE user_id=$1 AND scope=$2 AND client_request_id=$3 FOR UPDATE`, [userId, scope, requestId]);
      if (request.payloadHash !== payloadHash) throw onConflict();
      return request.response;
    },

    async save({ userId, scope, requestId, response }) {
      await db.query(`UPDATE learning.learning_requests SET response=$4::jsonb
        WHERE user_id=$1 AND scope=$2 AND client_request_id=$3`, [userId, scope, requestId, JSON.stringify(response)]);
    },
  };
}
