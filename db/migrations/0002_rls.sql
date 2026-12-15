-- Row level security for the Pagefold shelf.
--
-- Postgres itself decides which rows a request can read or write. The policy is
-- one line on every table: the owner of the row must be the signed in user.
--
-- The signed in user comes from the Pagefold session token. The service checks
-- the token, then puts its claims in the transaction:
--
--     select set_config('request.jwt.claims', '{"sub":"user_2abc"}', true);
--
-- `auth.user_id()` reads that value, the same name and the same contract that
-- Neon's own Data API uses. A statement sent without claims sees no rows and
-- can write none.
--
-- FORCE is on, so the rules cover the table owner too. A connection that runs
-- the statements in this file can break them, which is why the database address
-- stays a service secret and never reaches a browser.

create schema if not exists auth;

-- The Pagefold user id of the current statement, or null.
create or replace function auth.user_id() returns text
language sql
stable
as $$
    select nullif(
        nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub',
        ''
    )
$$;

-- The Pagefold session id of the current statement, or null.
create or replace function auth.session_id() returns text
language sql
stable
as $$
    select nullif(
        nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sid',
        ''
    )
$$;

grant usage on schema auth to public;

-- One owner per table. Read, insert, change and delete all follow one rule.
do $$
declare
    table_name text;
    policy_name text;
    policy_column text;
begin
    for table_name, policy_column in
        select * from (values
            ('pagefold_users', 'id'),
            ('pagefold_shelf_state', 'user_id'),
            ('pagefold_books', 'user_id'),
            ('pagefold_collections', 'user_id'),
            ('pagefold_positions', 'user_id'),
            ('pagefold_highlights', 'user_id'),
            ('pagefold_notes', 'user_id'),
            ('pagefold_bookmarks', 'user_id'),
            ('pagefold_ratings', 'user_id'),
            ('pagefold_reading_sessions', 'user_id'),
            ('pagefold_saved_pages', 'user_id'),
            ('pagefold_settings', 'user_id')
        ) as tables (name, owner_column)
    loop
        execute format('alter table %I enable row level security', table_name);
        execute format('alter table %I force row level security', table_name);
        policy_name := table_name || '_owner';
        execute format('drop policy if exists %I on %I', policy_name, table_name);
        execute format(
            'create policy %I on %I for all using (%I = auth.user_id()) with check (%I = auth.user_id())',
            policy_name, table_name, policy_column, policy_column
        );
    end loop;
end
$$;
