-- =====================================================================
-- GENERAL queries for the backend (prepared statements).
-- Each ? is filled by the application. This file is a REFERENCE: cqlsh cannot
-- run a ? directly. To test with real values, use 03-queries.cql.
-- Every query reads ONE partition (the full partition key is always given).
-- =====================================================================

USE netflix_ops;

-- Q1  Continue Watching row (consistency LOCAL_QUORUM)
--     params: profile_id
SELECT title_id, episode_id, pct, position_seconds, completed, last_watched_at
FROM viewing_progress
WHERE profile_id = ?;

-- Q2  Resume position of one title (LOCAL_QUORUM)
--     params: profile_id, title_id
SELECT pct, position_seconds, duration_seconds, last_watched_at
FROM viewing_progress
WHERE profile_id = ? AND title_id = ?;

-- Q3  Save progress (LOCAL_QUORUM). Last ? = event time in microseconds
--     params: profile_id, title_id, episode_id, pct, position_seconds,
--             duration_seconds, completed, last_watched_at, timestamp
INSERT INTO viewing_progress (profile_id, title_id, episode_id, pct, position_seconds,
                              duration_seconds, completed, last_watched_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
USING TIMESTAMP ?;

-- Q4  Viewing history of one month, newest first (LOCAL_ONE)
--     params: profile_id, month_bucket ('YYYY-MM'), limit
SELECT watched_on, title_id, pct, completed, device
FROM viewing_history
WHERE profile_id = ? AND month_bucket = ?
LIMIT ?;

-- Q5  Record a history entry (LOCAL_QUORUM; same day and title = update)
--     params: profile_id, month_bucket, watched_on, title_id, episode_id,
--             pct, completed, last_watched_at, device
INSERT INTO viewing_history (profile_id, month_bucket, watched_on, title_id, episode_id,
                             pct, completed, last_watched_at, device)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);

-- Q6  Raw events of one profile on one day (LOCAL_ONE)
--     params: profile_id, day, limit
SELECT event_ts, title_id, event_type, pct, position_seconds
FROM playback_events
WHERE profile_id = ? AND day = ?
LIMIT ?;

-- Q6b Events inside a time range of one day
--     params: profile_id, day, from_ts, to_ts
SELECT event_ts, event_type, pct
FROM playback_events
WHERE profile_id = ? AND day = ? AND event_ts >= ? AND event_ts <= ?;

-- Q7  Write one event (LOCAL_ONE)
--     params: profile_id, day, event_ts, title_id, event_type,
--             pct, position_seconds, device
INSERT INTO playback_events (profile_id, day, event_ts, title_id, event_type,
                             pct, position_seconds, device)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- Q10 Delete a profile's progress (when the profile is deleted in PostgreSQL)
--     params: profile_id
DELETE FROM viewing_progress WHERE profile_id = ?;
-- History: one delete per month bucket
--     params: profile_id, month_bucket
DELETE FROM viewing_history WHERE profile_id = ? AND month_bucket = ?;
