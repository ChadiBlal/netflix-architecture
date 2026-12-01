// PostgreSQL pool used by the catalogue (title / genre tables). Same database as the Account Service.
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({ connectionString: config.databaseUrl, max: 5 });
pool.on('error', err => console.error('[pg] idle client error:', err.message));
module.exports = { pool };
