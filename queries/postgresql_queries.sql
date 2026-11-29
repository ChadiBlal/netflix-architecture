-- =====================================================================
-- GENERAL queries for the backend (prepared statements, $1 $2 ... style
-- of the Node "pg" driver). Each $n is filled by the application.
-- This file is a REFERENCE: psql cannot run $1 directly. To test with real
-- values, use queries.sql.
-- Always check that the profile belongs to the signed-in user (Q12, or the
-- ownership check inside fn_get_my_list / fn_set_in_list).
-- =====================================================================

-- Q1  Login: find the user by email; the backend verifies the password hash
--     params: email
SELECT user_id, password_hash, role FROM users WHERE lower(email) = lower($1);

-- Q2  Register (duplicate email -> error 23505 -> HTTP 409)
--     params: email, password_hash
INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING user_id, email;

-- Q3  Current user (GET /api/auth/me)
--     params: user_id
SELECT user_id, email, role FROM users WHERE user_id = $1;

-- Q4  Profiles of a user
--     params: user_id
SELECT * FROM fn_get_profiles($1);

-- Q5  Add a profile (a 6th profile -> error PROFILE_LIMIT_REACHED -> HTTP 400)
--     params: user_id, name, color
SELECT * FROM fn_add_profile($1, $2, $3);

-- Q6  Catalog: the whole { "rows": [...] } JSON in one call
SELECT fn_get_catalog();

-- Q7  Search by title or genre
--     params: text
SELECT * FROM fn_search_titles($1);

-- Q8  Titles for a list of ids, in the same order (ids come from Cassandra / Redis)
--     params: bigint[]  (for example '{12,3,7}')
SELECT * FROM fn_get_titles($1::bigint[]);

-- Q9  My List of a profile (error PROFILE_NOT_OWNED -> HTTP 403)
--     params: user_id, profile_id
SELECT * FROM fn_get_my_list($1, $2);

-- Q10 Add a title to My List
--     params: user_id, profile_id, title_id
SELECT fn_set_in_list($1, $2, $3, true);

-- Q11 Remove a title from My List
--     params: user_id, profile_id, title_id
SELECT fn_set_in_list($1, $2, $3, false);

-- Q12 Ownership check before any Cassandra or Redis access
--     params: user_id, profile_id
SELECT fn_assert_profile_owner($1, $2);

-- Q13 Plans to display on the subscription page
SELECT plan_id, plan_name, price, max_screens, video_quality, duration_days
  FROM subscription_plan
 ORDER BY price;

-- Q14 Start a subscription (status 'pending')
--     params: user_id, plan_id
SELECT fn_create_subscription($1, $2) AS subscription_id;

-- Q15 Settle it after the simulated payment (payment row + 'active' or 'cancelled')
--     params: subscription_id, success (true/false), method, transaction_ref (or NULL)
SELECT fn_settle_subscription($1, $2, $3, $4) AS payment_id;

-- Q16 My active subscription (0 or 1 row)
--     params: user_id
SELECT * FROM fn_get_my_subscription($1);

-- Q17 Payment history of a user
--     params: user_id
SELECT p.payment_date, pl.plan_name, p.amount, p.method, p.status, p.transaction_ref
  FROM payment p
  JOIN subscription s       USING (subscription_id)
  JOIN subscription_plan pl USING (plan_id)
 WHERE s.user_id = $1
 ORDER BY p.payment_date DESC;

-- Q18 Titles of one genre, best rated first
--     params: genre_id
SELECT v.*
  FROM v_title_api v
 WHERE v.id IN (SELECT title_id FROM title_genre WHERE genre_id = $1)
 ORDER BY v.rating DESC NULLS LAST, v.title;

-- Q19 ADMIN: add a title with its genres in ONE statement (all or nothing).
--     The backend must check role = 'admin' before running it.
--     params: title_name, type, release_year, duration_minutes, maturity_rating,
--             rating_score, description, genre_ids (bigint[])
WITH new_title AS (
    INSERT INTO title (title_name, type, release_year, duration_minutes,
                       maturity_rating, rating_score, description)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING title_id
)
INSERT INTO title_genre (title_id, genre_id)
SELECT title_id, g FROM new_title, unnest($8::bigint[]) AS g
RETURNING title_id, genre_id;

-- Q20 Delete an account. Profiles, subscriptions, payments and lists go with it
--     (ON DELETE CASCADE). The backend must then delete that user's profiles
--     in Cassandra (viewing_progress, viewing_history) and their Redis keys.
--     params: user_id
DELETE FROM users WHERE user_id = $1 RETURNING user_id;

-- Q21 Daily job: mark finished subscriptions as 'expired'
SELECT fn_expire_subscriptions();
