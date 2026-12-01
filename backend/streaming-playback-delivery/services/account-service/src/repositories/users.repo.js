// USERS table (postgresql_schema.sql): user_id, email, password_hash, first_name, last_name, role, created_at.
// Columns are aliased so the rest of the service (and the frontend) keep the same JSON shape.
const { query } = require('../db');

const FULL_NAME = "btrim(concat_ws(' ', first_name, last_name))";
const PUBLIC = `user_id AS id, email, ${FULL_NAME} AS full_name, NULL::text AS country, role, created_at`;
const AUTH = `user_id AS id, email, password_hash, role, created_at, ${FULL_NAME} AS full_name`;

// "Ada Lovelace King" -> first "Ada", last "Lovelace King"
const splitName = (fullName = '') => {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] || null, last: parts.slice(1).join(' ') || null };
};

const findByEmail = async (email, c) =>
  (await query(`SELECT ${AUTH} FROM users WHERE lower(email) = lower($1)`, [email], c))[0];

const findById = async (id, c) =>
  (await query(`SELECT ${PUBLIC} FROM users WHERE user_id = $1`, [id], c))[0];

const findAuthById = async (id, c) =>
  (await query(`SELECT ${AUTH} FROM users WHERE user_id = $1`, [id], c))[0];

// Row lock: serialises concurrent billing / profile operations for one user.
const lockById = async (id, c) =>
  (await query('SELECT user_id AS id FROM users WHERE user_id = $1 FOR UPDATE', [id], c))[0];

const insert = async ({ email, passwordHash, fullName }, c) => {
  const { first, last } = splitName(fullName);
  return (await query(
    `INSERT INTO users (email, password_hash, first_name, last_name)
     VALUES ($1, $2, $3, $4) RETURNING ${PUBLIC}`,
    [email, passwordHash, first, last], c))[0];
};

const update = async (id, { fullName }, c) => {
  if (fullName === undefined) return findById(id, c);
  const { first, last } = splitName(fullName);
  return (await query(
    `UPDATE users SET first_name = $2, last_name = $3 WHERE user_id = $1 RETURNING ${PUBLIC}`,
    [id, first, last], c))[0];
};

const setPassword = (id, hash, c) =>
  query('UPDATE users SET password_hash = $2 WHERE user_id = $1', [id, hash], c);

// Hard delete: ON DELETE CASCADE removes profiles, subscriptions, payments and refresh tokens.
const remove = (id, c) => query('DELETE FROM users WHERE user_id = $1', [id], c);

module.exports = { findByEmail, findById, findAuthById, lockById, insert, update, setPassword, remove };
