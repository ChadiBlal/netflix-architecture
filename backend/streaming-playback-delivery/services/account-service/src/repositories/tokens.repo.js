// REFRESH_TOKEN table (postgresql_additions.sql): token_id, user_id, session_id, token_hash, expires_at, revoked_at.
const { query } = require('../db');

const insert = (userId, sessionId, tokenHash, expiresAt, c) =>
  query('INSERT INTO refresh_token (user_id, session_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [userId, sessionId, tokenHash, expiresAt], c);

const findByHash = async (hash, c) =>
  (await query(
    `SELECT token_id AS id, user_id, session_id, token_hash, expires_at, revoked_at
     FROM refresh_token WHERE token_hash = $1 FOR UPDATE`, [hash], c))[0];

const revoke = (id, c) =>
  query('UPDATE refresh_token SET revoked_at = now() WHERE token_id = $1 AND revoked_at IS NULL', [id], c);

const revokeAllForUser = (userId, c) =>
  query('UPDATE refresh_token SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId], c);

const revokeSession = (userId, sessionId, c) =>
  query('UPDATE refresh_token SET revoked_at = now() WHERE user_id = $1 AND session_id = $2 AND revoked_at IS NULL', [userId, sessionId], c);

// Authoritative list of live sessions (Redis only adds device details).
const activeSessions = (userId, c) =>
  query(`SELECT session_id, min(created_at) AS created_at FROM refresh_token
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
         GROUP BY session_id ORDER BY min(created_at)`, [userId], c);

const purgeExpired = () => query("DELETE FROM refresh_token WHERE expires_at < now() - interval '7 days'");

module.exports = { insert, findByHash, revoke, revokeAllForUser, revokeSession, activeSessions, purgeExpired };
