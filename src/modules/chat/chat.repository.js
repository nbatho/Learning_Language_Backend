import { getPool } from '../../database/pool.js';

const SESSION_COLUMNS = `
  id,
  language_code AS "languageCode",
  course_id AS "courseId",
  title,
  status,
  message_count AS "messageCount",
  last_message_at AS "lastMessageAt",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

const MESSAGE_COLUMNS = `
  id,
  session_id AS "sessionId",
  sequence_no AS "sequenceNo",
  role,
  content,
  reply_to_message_id AS "replyToMessageId",
  created_at AS "createdAt"
`;

export async function isLanguageEnabled({ languageCode }, db = getPool()) {
  const { rows } = await db.query('SELECT enabled FROM learning.learning_languages WHERE code = $1', [languageCode]);
  return rows[0]?.enabled === true;
}

export async function findPublishedCourse({ courseId, languageCode }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT c.id, c.title, c.level_label AS "levelLabel", c.target_band AS "targetBand"
     FROM learning.learning_courses c
     JOIN learning.learning_languages l ON l.code = c.language_code
     WHERE c.id = $1 AND c.language_code = $2 AND c.status = 'published' AND l.enabled = true`,
    [courseId, languageCode],
  );
  return rows[0] ?? null;
}

export async function findLatestActiveSession({ userId, languageCode, courseId = null }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${SESSION_COLUMNS}
     FROM learning.learning_chat_sessions
     WHERE user_id = $1
       AND language_code = $2
       AND status = 'active'
       AND ($3::uuid IS NULL OR course_id = $3)
     ORDER BY last_message_at DESC, id DESC
     LIMIT 1`,
    [userId, languageCode, courseId],
  );
  return rows[0] ?? null;
}

export async function createSession({ userId, languageCode, courseId = null, title = '' }, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_chat_sessions (user_id, language_code, course_id, title)
     VALUES ($1, $2, $3, $4)
     RETURNING ${SESSION_COLUMNS}`,
    [userId, languageCode, courseId, title],
  );
  return rows[0];
}

export async function listSessions(
  { userId, languageCode = null, status = null, after = null, limit },
  db = getPool(),
) {
  const params = [userId, languageCode, status, limit + 1];
  let cursorClause = '';
  if (after) {
    params.push(after.t, after.i);
    cursorClause = 'AND (last_message_at, id) < ($5::timestamptz, $6::uuid)';
  }
  const { rows } = await db.query(
    `SELECT ${SESSION_COLUMNS}
     FROM learning.learning_chat_sessions
     WHERE user_id = $1
       AND status <> 'deleted'
       AND ($2::varchar IS NULL OR language_code = $2)
       AND ($3::text IS NULL OR status = $3)
       ${cursorClause}
     ORDER BY last_message_at DESC, id DESC
     LIMIT $4`,
    params,
  );
  return rows;
}

export async function findUserSession({ sessionId, userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT s.id, s.language_code AS "languageCode", s.course_id AS "courseId", s.title, s.status,
            s.message_count AS "messageCount", s.last_message_at AS "lastMessageAt",
            s.created_at AS "createdAt", s.updated_at AS "updatedAt",
            c.title AS "courseTitle", c.level_label AS "courseLevelLabel", c.target_band AS "courseTargetBand"
     FROM learning.learning_chat_sessions s
     LEFT JOIN learning.learning_courses c ON c.id = s.course_id
     WHERE s.id = $1 AND s.user_id = $2 AND s.status <> 'deleted'`,
    [sessionId, userId],
  );
  return rows[0] ?? null;
}

export async function lockUserSession({ sessionId, userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${SESSION_COLUMNS}
     FROM learning.learning_chat_sessions
     WHERE id = $1 AND user_id = $2 AND status <> 'deleted'
     FOR UPDATE`,
    [sessionId, userId],
  );
  return rows[0] ?? null;
}

export async function listMessages({ sessionId, userId, order = 'asc', afterSequence = null, limit }, db = getPool()) {
  const params = [sessionId, userId, limit + 1];
  let cursorClause = '';
  if (afterSequence !== null) {
    params.push(afterSequence);
    cursorClause = order === 'desc' ? 'AND sequence_no < $4' : 'AND sequence_no > $4';
  }
  const direction = order === 'desc' ? 'DESC' : 'ASC';
  const { rows } = await db.query(
    `SELECT ${MESSAGE_COLUMNS}
     FROM learning.learning_chat_messages
     WHERE session_id = $1 AND user_id = $2
       ${cursorClause}
     ORDER BY sequence_no ${direction}
     LIMIT $3`,
    params,
  );
  return rows;
}

export async function listRecentContextMessages({ sessionId, userId, limit }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT role, content, sequence_no AS "sequenceNo"
     FROM learning.learning_chat_messages
     WHERE session_id = $1 AND user_id = $2
     ORDER BY sequence_no DESC
     LIMIT $3`,
    [sessionId, userId, limit],
  );
  return rows.reverse();
}

export async function countUserMessagesLast24h({ userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS count
     FROM learning.learning_chat_messages
     WHERE user_id = $1 AND role = 'user' AND created_at >= now() - interval '24 hours'`,
    [userId],
  );
  return rows[0].count;
}

export async function findExchangeByClientRequestId({ sessionId, userId, clientRequestId }, db = getPool()) {
  const { rows: userRows } = await db.query(
    `SELECT ${MESSAGE_COLUMNS}
     FROM learning.learning_chat_messages
     WHERE session_id = $1 AND user_id = $2 AND client_request_id = $3 AND role = 'user'`,
    [sessionId, userId, clientRequestId],
  );
  const userMessage = userRows[0];
  if (!userMessage) return null;
  const { rows: assistantRows } = await db.query(
    `SELECT ${MESSAGE_COLUMNS}
     FROM learning.learning_chat_messages
     WHERE session_id = $1 AND user_id = $2 AND reply_to_message_id = $3 AND role = 'assistant'
     LIMIT 1`,
    [sessionId, userId, userMessage.id],
  );
  return { userMessage, assistantMessage: assistantRows[0] ?? null };
}

export async function insertMessage(
  {
    sessionId,
    userId,
    sequenceNo,
    role,
    content,
    replyToMessageId = null,
    clientRequestId = null,
    model = null,
    promptTokens = null,
    completionTokens = null,
    latencyMs = null,
  },
  db = getPool(),
) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_chat_messages (
       session_id, user_id, sequence_no, role, content,
       reply_to_message_id, client_request_id, model, prompt_tokens, completion_tokens, latency_ms
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${MESSAGE_COLUMNS}`,
    [
      sessionId,
      userId,
      sequenceNo,
      role,
      content,
      replyToMessageId,
      clientRequestId,
      model,
      promptTokens,
      completionTokens,
      latencyMs,
    ],
  );
  return rows[0];
}

export async function touchSessionAfterExchange(
  { sessionId, userId, messageCount, lastMessageAt, title },
  db = getPool(),
) {
  const { rows } = await db.query(
    `UPDATE learning.learning_chat_sessions
     SET message_count = $3,
         last_message_at = $4,
         title = $5,
         updated_at = now()
     WHERE id = $1 AND user_id = $2
     RETURNING ${SESSION_COLUMNS}`,
    [sessionId, userId, messageCount, lastMessageAt, title],
  );
  return rows[0];
}

export async function updateSession({ sessionId, userId, title, status }, db = getPool()) {
  const sets = ['updated_at = now()'];
  const params = [sessionId, userId];
  if (title !== undefined) {
    params.push(title);
    sets.push(`title = $${params.length}`);
  }
  if (status !== undefined) {
    params.push(status);
    sets.push(`status = $${params.length}`);
  }
  const { rows } = await db.query(
    `UPDATE learning.learning_chat_sessions
     SET ${sets.join(', ')}
     WHERE id = $1 AND user_id = $2 AND status <> 'deleted'
     RETURNING ${SESSION_COLUMNS}`,
    params,
  );
  return rows[0] ?? null;
}

export async function softDeleteSession({ sessionId, userId }, db = getPool()) {
  const { rows } = await db.query(
    `UPDATE learning.learning_chat_sessions
     SET status = 'deleted', updated_at = now()
     WHERE id = $1 AND user_id = $2 AND status <> 'deleted'
     RETURNING id`,
    [sessionId, userId],
  );
  return rows.length > 0;
}
