require('dotenv').config();

const env = process.env;
const isProd = env.NODE_ENV === 'production';

if (!env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be set (copy .env.example to .env)');
}

if (isProd && !env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

module.exports = {
  isProd,
  port: Number(env.PORT || 5001),
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL || 'redis://localhost:6379',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me',
  accessTtlSeconds: Number(env.ACCESS_TOKEN_TTL_SECONDS || 900),
  refreshTtlDays: Number(env.REFRESH_TOKEN_TTL_DAYS || 30),
  sessionTtlSeconds: Number(env.SESSION_TTL_SECONDS || 1800), // Redis "active sessions" hash: 30 min
  runExpiryWorker: env.RUN_EXPIRY_WORKER !== 'false',
  expiryIntervalMs: Number(env.EXPIRY_INTERVAL_MS || 60000),
  corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  maxProfiles: 5,
  entitlementCacheSeconds: 60,
};
