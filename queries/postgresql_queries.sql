-- =====================================================================
-- Queries the application needs, with test cases.
-- Run: psql -d netflix -f queries.sql   (read the output, top to bottom)
-- In the backend, replace the literal values by $1, $2... (prepared statements).
-- =====================================================================

\echo '--- Q1. Login: find the user by email (backend verifies the hash)'
-- POST /api/auth/login
SELECT user_id, password_hash, role FROM users WHERE lower(email) = lower('sara@example.com');

\echo '--- Q2. Register (backend sends a hash). Duplicate email -> error 23505 -> HTTP 409'
-- POST /api/auth/register
-- INSERT INTO users (email, password_hash) VALUES ('new@example.com', '<bcrypt hash>') RETURNING user_id, email;
DO $$ BEGIN
    INSERT INTO users (email, password_hash) VALUES ('SARA@example.com', 'x');
EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'Expected error (duplicate email, any case): %', SQLERRM;
END $$;

\echo '--- Q3. Profiles of user 2'
-- GET /api/profiles
SELECT * FROM fn_get_profiles(2);

\echo '--- Q4. Profile limit: user 2 has 3 profiles, adding 3 more must fail on the 6th'
DO $$ BEGIN
    PERFORM fn_add_profile(2, 'P4');
    PERFORM fn_add_profile(2, 'P5');
    PERFORM fn_add_profile(2, 'P6');
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Expected error: %', SQLERRM;   -- PROFILE_LIMIT_REACHED, and P4/P5 are rolled back
END $$;
SELECT count(*) AS profiles_of_user_2_after_rollback FROM profile WHERE user_id = 2;

\echo '--- Q5. Catalog: first row name and its first 3 titles'
-- GET /api/catalog
SELECT jsonb_pretty(jsonb_build_object(
         'name',  c.r->>'name',
         'first_items', (SELECT jsonb_agg(i->'title') FROM (SELECT i FROM jsonb_array_elements(c.r->'items') i LIMIT 3) x)))
  FROM (SELECT (fn_get_catalog()->'rows'->0) AS r) c;
SELECT jsonb_array_length(fn_get_catalog()->'rows') AS number_of_rows;

\echo '--- Q6. One Title exactly as the frontend expects it'
SELECT jsonb_pretty(to_jsonb(v)) FROM v_title_api v WHERE id = 3;

\echo '--- Q7. Search: "orbit" finds a title, "drama" matches the genre, "%" is not a wildcard'
-- GET /api/search?q=
SELECT id, title FROM fn_search_titles('orbit');
SELECT id, title, rating FROM fn_search_titles('drama');
SELECT count(*) AS percent_sign_is_not_a_wildcard FROM fn_search_titles('%');

\echo '--- Q8. Titles for ids coming from Cassandra (order kept): 12, 3, 7'
SELECT id, title FROM fn_get_titles(ARRAY[12, 3, 7]::bigint[]);

\echo '--- Q9. My List of profile 1 (owned by user 2), then add / remove'
-- GET /api/my-list?profile=1
SELECT id, title FROM fn_get_my_list(2, 1);
SELECT fn_set_in_list(2, 1, 5, true);     -- POST   /api/my-list
SELECT fn_set_in_list(2, 1, 5, true);     -- twice: no error
SELECT id, title FROM fn_get_my_list(2, 1);
SELECT fn_set_in_list(2, 1, 5, false);    -- DELETE /api/my-list
SELECT count(*) AS list_size FROM my_list WHERE profile_id = 1;

\echo '--- Q10. Forged profile id: user 3 tries to read the list of profile 1 -> PROFILE_NOT_OWNED'
DO $$ BEGIN
    PERFORM * FROM fn_get_my_list(3, 1);
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Expected error: % (SQLSTATE %)', SQLERRM, SQLSTATE;
END $$;

\echo '--- Q11. Subscription with a successful payment (user 4 picks Standard)'
-- POST /api/subscriptions
BEGIN;
SELECT fn_create_subscription(4, 2) AS pending_subscription_id \gset
SELECT status FROM subscription WHERE subscription_id = :pending_subscription_id;
SELECT fn_settle_subscription(:pending_subscription_id, true, 'card') AS payment_id;
SELECT plan_name, price, status, end_date - start_date AS days FROM fn_get_my_subscription(4);
ROLLBACK;   -- test only: nothing is kept

\echo '--- Q12. Failed payment: subscription becomes cancelled'
BEGIN;
SELECT fn_create_subscription(4, 3) AS pending_subscription_id \gset
SELECT fn_settle_subscription(:pending_subscription_id, false) AS payment_id;
SELECT s.status AS subscription_status, p.status AS payment_status
  FROM subscription s JOIN payment p USING (subscription_id)
 WHERE s.subscription_id = :pending_subscription_id;
ROLLBACK;

\echo '--- Q13. A user switching plan keeps only one active subscription (user 2: Standard -> Premium)'
BEGIN;
SELECT fn_create_subscription(2, 3) AS pending_subscription_id \gset
SELECT fn_settle_subscription(:pending_subscription_id, true);
SELECT subscription_id, plan_id, status FROM subscription WHERE user_id = 2 ORDER BY subscription_id;
ROLLBACK;

\echo '--- Q14. Two active subscriptions for the same user are refused by the database'
DO $$ BEGIN
    INSERT INTO subscription (user_id, plan_id, start_date, end_date, status)
    VALUES (2, 1, CURRENT_DATE, CURRENT_DATE + 30, 'active');
EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'Expected error: %', SQLERRM;
END $$;

\echo '--- Q15. Payment history of a user'
SELECT p.payment_date::date AS day, pl.plan_name, p.amount, p.method, p.status
  FROM payment p
  JOIN subscription s USING (subscription_id)
  JOIN subscription_plan pl USING (plan_id)
 WHERE s.user_id = 2
 ORDER BY p.payment_date DESC;

\echo '--- Q16. Admin: add a title with its genres in ONE transaction'
-- If one statement fails, nothing is saved.
BEGIN;
WITH new_title AS (
    INSERT INTO title (title_name, type, release_year, duration_minutes, maturity_rating, rating_score)
    VALUES ('Test Title', 'movie', 2026, 90, 'PG', 7.0)
    RETURNING title_id
)
INSERT INTO title_genre (title_id, genre_id)
SELECT title_id, g FROM new_title, unnest(ARRAY[2, 5]) AS g;
SELECT id, title, genres FROM v_title_api WHERE title = 'Test Title';
ROLLBACK;

\echo '--- Q17. Titles of one genre, and number of titles per genre'
SELECT g.genre_name, count(*) AS titles
  FROM genre g JOIN title_genre tg USING (genre_id)
 GROUP BY g.genre_name ORDER BY titles DESC, g.genre_name;

\echo '--- Q18. Data checks: bad values are refused'
DO $$ BEGIN INSERT INTO title (title_name, type) VALUES ('Bad', 'podcast');
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'Expected error (type): %', SQLERRM; END $$;
DO $$ BEGIN INSERT INTO payment (subscription_id, amount, status, transaction_ref) VALUES (2, -5, 'success', 'X1');
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'Expected error (negative amount): %', SQLERRM; END $$;
DO $$ BEGIN DELETE FROM genre WHERE genre_id = 1;
EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected error (genre still used): %', SQLERRM; END $$;

\echo '--- Q19. Deleting a user removes profiles, subscriptions, payments and lists (rolled back here)'
BEGIN;
DELETE FROM users WHERE user_id = 2;
SELECT (SELECT count(*) FROM profile WHERE user_id = 2) AS profiles_left,
       (SELECT count(*) FROM subscription WHERE user_id = 2) AS subscriptions_left,
       (SELECT count(*) FROM my_list WHERE profile_id IN (1, 2, 3)) AS list_rows_left;
ROLLBACK;

\echo '--- Q20. Index check: the trigram index can serve the title search (the planner ignores it on 18 rows)'
SET enable_seqscan = off;   -- test only, to show the index is usable
EXPLAIN (COSTS OFF) SELECT title_id FROM title WHERE title_name ILIKE '%orbit%';
RESET enable_seqscan;
EXPLAIN (COSTS OFF) SELECT title_id FROM title_genre WHERE genre_id = 2;
