// PROFILE table: profile_id, user_id, profile_name, avatar_url, is_kids, language, color.
// (A trigger in the schema enforces the limit of 5 profiles per user.)
const { query } = require('../db');

const COLS = 'profile_id AS id, profile_name AS name, avatar_url AS avatar, is_kids, language, color';

const listByUser = (userId, c) =>
  query(`SELECT ${COLS} FROM profile WHERE user_id = $1 ORDER BY profile_id`, [userId], c);

const countByUser = async (userId, c) =>
  Number((await query('SELECT count(*)::int AS n FROM profile WHERE user_id = $1', [userId], c))[0].n);

const insert = async (userId, { name, avatar, isKids }, c) =>
  (await query(
    `INSERT INTO profile (user_id, profile_name, avatar_url, is_kids) VALUES ($1, $2, $3, $4)
     RETURNING ${COLS}`,
    [userId, name, avatar || null, !!isKids], c))[0];

const update = async (userId, id, { name, avatar, isKids }, c) =>
  (await query(
    `UPDATE profile SET profile_name = COALESCE($3, profile_name), avatar_url = COALESCE($4, avatar_url),
                        is_kids = COALESCE($5, is_kids)
     WHERE profile_id = $2 AND user_id = $1 RETURNING ${COLS}`,
    [userId, id, name ?? null, avatar ?? null, isKids ?? null], c))[0];

const remove = async (userId, id, c) =>
  (await query('DELETE FROM profile WHERE profile_id = $2 AND user_id = $1 RETURNING profile_id AS id', [userId, id], c))[0];

module.exports = { listByUser, countByUser, insert, update, remove };
