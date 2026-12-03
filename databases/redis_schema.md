# Redis data model

Redis is used as a fast, transient state/cache layer. PostgreSQL remains the durable source of truth for accounts, profiles, subscriptions, payments, and refresh tokens. Cassandra stores playback history, latest durable viewing progress, and playback events.

All key names below are based on the Account Service and Streaming Service implementations. TTL values are defaults from their configuration; environment variables can override the documented defaults.

## Account Service

| Key pattern | Redis type | Value / fields | Default TTL | Purpose |
|---|---|---|---:|---|
| `session:user:<userId>` | HASH | `user_id`, `status`, and `sid:<sessionId>` fields containing JSON `{ sid, device, ip, createdAt, lastSeenAt }` | 1,800 s (30 min) | Optional device/session details. PostgreSQL `refresh_token` remains authoritative for live sessions. |
| `entitlement:<userId>` | STRING | JSON entitlement object (`entitled`, `status`, `plan`, `maxStreams`, `maxResolution`, `periodEnd`) | 60 s | Caches the user's current streaming entitlement. |
| `deny:<jti>` | STRING | `1` | Remaining access-token lifetime | Deny-lists a logged-out access-token ID. |
| `deny:sid:<sessionId>` | STRING | `1` | Access-token TTL (default 900 s) | Denies tokens associated with a revoked session. |

The `session:user` hash is refreshed on login/refresh and is optional: session validity is checked against PostgreSQL refresh-token records. Entitlement cache entries are invalidated when entitlement data changes.

## Streaming Service

| Key pattern | Redis type | Value / fields | Default TTL | Purpose |
|---|---|---|---:|---|
| `playback:session:<sessionId>` | STRING | JSON playback session: `playbackSessionId`, `userId`, `profileId`, `videoId`, `positionSeconds`, `durationSeconds`, `startedAt`, `lastSeenAt`, `device` (and progress timestamps when updated) | 21,600 s (6 h) | Active playback session state. |
| `playback:active:<userId>` | SORTED SET | Member = playback session ID; score = session expiry time in epoch milliseconds | 21,600 s (6 h) | Enforces the plan's simultaneous-stream limit and removes expired sessions. |
| `watch:user:<userId>:movie:<movieId>` | HASH | `movie_id`, `position_seconds`, `duration_seconds`, `status`, `profile_id`, `updated_at` | 604,800 s (7 days) | Current Continue Watching progress for a title. |
| `continue:user:<userId>` | SORTED SET | Member = movie ID; score = last-update time in epoch seconds | 604,800 s (7 days) | Index of recently watched titles; reverse score order returns newest first. |
| `search:<normalizedTerm>:page:<page>` | STRING | JSON `{ "movie_ids": [...], "total": n }` | 300 s (5 min) | Caches catalogue search IDs/count; title details are hydrated from PostgreSQL. |

## Operational notes

- Redis is accessed through `ioredis` using `REDIS_URL` (default `redis://localhost:6379`).
- Account session and entitlement data are caches/auxiliary state, not replacements for PostgreSQL records.
- Playback session and Continue Watching state are transient; Cassandra receives the playback events through Kafka and Flink.
- Search-cache keys lowercase the term, trim it, replace whitespace with hyphens, and include the page number.
- Redis has no SQL-style DDL schema. These key patterns, types, fields, ownership rules, and TTLs form the application's logical Redis schema.
