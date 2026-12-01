# Account Service migrated to `postgresql_schema.sql`

The Account Service now runs on the schema designed in the MCD/MLD (database `netflix_v2`).

## Set-up (from the repository root)
```bash
psql -U postgres -c "CREATE DATABASE netflix_v2;"
psql -U postgres -d netflix_v2 -f databases/postgresql_schema.sql
psql -U postgres -d netflix_v2 -f databases/postgresql_additions.sql   # refresh_token table + 3 plans
psql -U postgres -d netflix_v2 -f databases/seed_catalog.sql           # 18 titles, genres, "Trending now" row
```
Then set `DATABASE_URL=postgres://postgres:<password>@localhost:5432/netflix_v2` in the `.env` of BOTH
services (`account-service` and `streaming-service`) and run `npm install` in `streaming-service` (new `pg` package).

## What changed compared with the previous (UUID) schema
| Topic | Before | Now |
|---|---|---|
| Tables | users, profiles, plans, subscriptions, payments, payment_methods, refresh_tokens | users, profile, subscription_plan, subscription, payment, **refresh_token (new)**, title, genre, title_genre, my_list, catalog_row, catalog_row_title |
| Ids | UUID | BIGINT identity |
| User name | full_name, country | first_name + last_name (API still returns fullName) |
| Subscription | monthly renewals, proration, past_due, grace period | status pending / active / cancelled / expired, start_date / end_date, no auto-renewal |
| Plan change | prorated charge, downgrade at renewal | immediate, no extra charge |
| Cancel | at period end, can resume | immediate (status cancelled); no resume |
| Cards | stored (brand, last4) | **not stored**: validated, then a 15-min signed token is used for the charge |
| Payment | invoice-like record | PAYMENT(amount, payment_date, method, status success/failed, transaction_ref) |
| Account deletion | soft delete | DELETE with ON DELETE CASCADE |
| Background job | renewals | marks finished subscriptions as expired (`npm run expire`) |

## Redis blocks (as in the design slides)
| Key | Type | TTL | Written by |
|---|---|---|---|
| `session:user:<userId>` | HASH: `user_id`, `status`, `sid:<sessionId>` (JSON: device, ip, createdAt, lastSeenAt) | 30 min (renewed on login / refresh) | Account Service |
| `watch:user:<userId>:movie:<movieId>` | HASH: `movie_id`, `position_seconds`, `duration_seconds`, `status` (+ `profile_id`, `updated_at`) | 7 days | Streaming Service |
| `continue:user:<userId>` | ZSET: member = movieId, score = last update (epoch s) | 7 days | Streaming Service |
| `search:<term>:page:<n>` | STRING (JSON `{"movie_ids":[...],"total":n}`) | 5 min | Streaming Service (`GET /api/catalog/search?q=&page=`) |
| `entitlement:<userId>` | STRING (JSON) | 60 s | Account Service |
| `deny:<jti>` / `deny:sid:<sid>` | STRING | access-token lifetime | Account Service (logout / revoke) |

## Tests
`npm run smoke` in `account-service` (service must be running): 59 end-to-end checks.
