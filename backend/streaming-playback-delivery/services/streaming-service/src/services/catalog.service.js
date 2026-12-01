// Catalogue search: PostgreSQL (title, genre, title_genre) with a Redis cache in front.
//   key   search:<term>:page:<n>    type STRING (JSON)    TTL 300 s (5 min)
//   value {"movie_ids":[12,25,36,48],"total":4}          (ids only; titles are re-read from PostgreSQL)
// Cache MISS -> query PostgreSQL, then SET ... EX 300.   Cache HIT -> no search query on PostgreSQL.
const config = require('../config');
const { redis } = require('../redis');
const { pool } = require('../postgres');

const PAGE_SIZE = 20;
const cacheKey = (term, page) => `search:${term.toLowerCase().trim().replace(/\s+/g, '-')}:page:${page}`;
const likePattern = term => `%${term.replace(/[\\%_]/g, '\\$&')}%`;

async function findIds(term, page) {
  const { rows } = await pool.query(
    `SELECT t.title_id, count(*) OVER () AS total
     FROM title t
     WHERE t.title_name ILIKE $1 OR t.description ILIKE $1
        OR EXISTS (SELECT 1 FROM title_genre tg JOIN genre g ON g.genre_id = tg.genre_id
                   WHERE tg.title_id = t.title_id AND g.genre_name ILIKE $1)
     ORDER BY t.rating_score DESC NULLS LAST, t.title_id
     LIMIT $2 OFFSET $3`,
    [likePattern(term), PAGE_SIZE, (page - 1) * PAGE_SIZE]);
  return { movie_ids: rows.map(r => Number(r.title_id)), total: rows.length ? Number(rows[0].total) : 0 };
}

async function hydrate(ids) {
  if (!ids.length) return [];
  const { rows } = await pool.query(
    `SELECT t.title_id AS id, t.title_name AS title, t.release_year AS year, t.duration_minutes AS duration,
            t.rating_score::float AS rating, t.description AS overview, t.poster_url AS poster,
            t.backdrop_url AS backdrop, t.video_url AS video,
            COALESCE((SELECT array_agg(g.genre_name ORDER BY g.genre_name)
                      FROM title_genre tg JOIN genre g ON g.genre_id = tg.genre_id
                      WHERE tg.title_id = t.title_id), '{}') AS genres
     FROM title t WHERE t.title_id = ANY($1::bigint[])`, [ids]);
  const byId = new Map(rows.map(r => [Number(r.id), { ...r, id: Number(r.id) }]));
  return ids.map(id => byId.get(id)).filter(Boolean); // keep the cached order
}

async function search(term, page = 1) {
  const key = cacheKey(term, page);
  let entry = null;
  try { const raw = await redis.get(key); if (raw) entry = JSON.parse(raw); } catch { /* Redis is optional */ }
  const cached = !!entry;
  if (!entry) {
    entry = await findIds(term, page);
    try { await redis.set(key, JSON.stringify(entry), 'EX', config.searchCacheSeconds); } catch { /* Redis is optional */ }
  }
  return { items: await hydrate(entry.movie_ids), total: entry.total, page, pageSize: PAGE_SIZE, cached };
}

module.exports = { search };
