-- Admin role and developer stats.
--
-- One column on pagefold_users carries the role. Two accounts are marked by
-- email, matched without case. A trigger keeps the flag in step when a listed
-- email registers later, and no other account is promoted.
--
-- The developer stats read all accounts, books, reading sessions and AI use.
-- Row level security belongs to one owner, so the aggregates run in functions
-- that check the caller's own pagefold_users row first.

alter table pagefold_users
    add column if not exists is_admin boolean not null default false;

alter table pagefold_users
    add column if not exists last_sign_in_at timestamptz;

-- The session row carries the role it was made with. Authorization still reads
-- the live pagefold_users row on every admin request.
alter table auth_sessions
    add column if not exists is_admin boolean not null default false;

-- AI use keeps its rate limit rows. Each answered task adds a daily row whose
-- bucket is `task:<name>`, with the calls in `used` and the tokens in `tokens`.
alter table ai_use
    add column if not exists task text not null default '';

alter table ai_use
    add column if not exists tokens bigint not null default 0;

-- Mark the two developer accounts, and clear every other row.
update pagefold_users
set is_admin = lower(trim(coalesce(email, ''))) in (
    'artemsakhnyuk33@gmail.com',
    'artem.krvna@gmail.com'
);

update pagefold_users u
set is_admin = true
from auth_credentials c
where c.user_id = u.id
  and lower(trim(c.email)) in (
      'artemsakhnyuk33@gmail.com',
      'artem.krvna@gmail.com'
  );

-- A sign in in the last 30 days is the session that is still kept, so it is
-- the best real value when the new column is first added.
update pagefold_users u
set last_sign_in_at = s.last_start
from (
    select user_id, max(created_at) as last_start
    from auth_sessions
    group by user_id
) s
where s.user_id = u.id
  and u.last_sign_in_at is null;

update auth_sessions s
set is_admin = coalesce(u.is_admin, false)
from pagefold_users u
where u.id = s.user_id;

-- A user row with a listed email is admin on insert, and stops being admin if
-- the email is changed away from the list.
create or replace function pagefold_users_admin_email() returns trigger
language plpgsql
as $$
begin
    if tg_op = 'INSERT' or new.email is distinct from old.email then
        new.is_admin := lower(trim(coalesce(new.email, ''))) in (
            'artemsakhnyuk33@gmail.com',
            'artem.krvna@gmail.com'
        );
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_users_admin_email on pagefold_users;
create trigger pagefold_users_admin_email
before insert or update of email on pagefold_users
for each row execute function pagefold_users_admin_email();

-- A credential row for a listed email promotes the account at once, including
-- an account whose pagefold_users email was empty.
create or replace function pagefold_credentials_admin_email() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    wanted boolean;
begin
    wanted := lower(trim(coalesce(new.email, ''))) in (
        'artemsakhnyuk33@gmail.com',
        'artem.krvna@gmail.com'
    );
    update pagefold_users
    set is_admin = wanted
    where id = new.user_id
      and is_admin is distinct from wanted;
    return new;
end
$$;

drop trigger if exists pagefold_credentials_admin_email on auth_credentials;
create trigger pagefold_credentials_admin_email
after insert or update of email on auth_credentials
for each row execute function pagefold_credentials_admin_email();

create index if not exists pagefold_users_created on pagefold_users (created_at);
create index if not exists pagefold_users_last_sign_in on pagefold_users (last_sign_in_at);
create index if not exists pagefold_books_added on pagefold_books (added_at);
create index if not exists pagefold_reading_sessions_started on pagefold_reading_sessions (started_at);

-- All developer stats for one range, or all time when both dates are null.
-- A non-admin caller gets Postgres code 42501.
create or replace function pagefold_admin_stats(from_day date, to_day date)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    caller_admin boolean;
    all_time boolean := from_day is null and to_day is null;
    from_ts timestamptz;
    to_ts timestamptz;
    from_epoch bigint;
    to_epoch bigint;
    from_ms bigint;
    to_ms bigint;
    effective_days integer := 1;
    v_today date := (now() at time zone 'UTC')::date;
    v_accounts_total bigint;
    v_accounts_signed_in bigint;
    v_signups_total bigint;
    v_signups jsonb;
    v_signup_start date;
    v_signup_end date;
    v_books_total bigint;
    v_books_added bigint;
    v_store_added bigint;
    v_sources jsonb;
    v_ai_calls bigint;
    v_ai_tokens bigint;
    v_ai_tasks jsonb;
    v_reading_seconds bigint;
    v_active_readers bigint;
    v_reading_minutes numeric;
    v_minutes_per_day numeric;
    v_avg_minutes numeric;
    v_streaks jsonb;
    v_first_day date;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select coalesce((select u.is_admin from pagefold_users u where u.id = caller), false)
    into caller_admin;
    if not caller_admin then
        raise exception 'admin only' using errcode = '42501';
    end if;

    if not all_time then
        if from_day is null or to_day is null then
            raise exception 'both from and to are needed' using errcode = '22007';
        end if;
        if to_day < from_day then
            raise exception 'the range is backwards' using errcode = '22007';
        end if;
        from_ts := (from_day::timestamp at time zone 'UTC');
        to_ts := (((to_day + 1)::timestamp) at time zone 'UTC');
        from_epoch := extract(epoch from from_ts)::bigint;
        to_epoch := extract(epoch from to_ts)::bigint;
        from_ms := from_epoch * 1000;
        to_ms := to_epoch * 1000;
        effective_days := (to_day - from_day) + 1;
    end if;

    select count(*) into v_accounts_total from pagefold_users;
    select count(*) into v_accounts_signed_in
    from pagefold_users u
    where u.last_sign_in_at is not null
      and (all_time or (u.last_sign_in_at >= from_ts and u.last_sign_in_at < to_ts));

    if all_time then
        select min((u.created_at at time zone 'UTC')::date) into v_signup_start
        from pagefold_users u;
        v_signup_end := v_today;
        if v_signup_start is null then
            v_signup_start := v_signup_end;
        end if;
    else
        v_signup_start := from_day;
        v_signup_end := to_day;
    end if;

    select count(*) into v_signups_total
    from pagefold_users u
    where u.created_at >= (v_signup_start::timestamp at time zone 'UTC')
      and u.created_at < (((v_signup_end + 1)::timestamp) at time zone 'UTC');

    with days as (
        select generate_series(v_signup_start, v_signup_end, interval '1 day')::date as day
    ),
    counts as (
        select (u.created_at at time zone 'UTC')::date as day, count(*)::integer as count
        from pagefold_users u
        where u.created_at >= (v_signup_start::timestamp at time zone 'UTC')
          and u.created_at < (((v_signup_end + 1)::timestamp) at time zone 'UTC')
        group by 1
    )
    select coalesce(
        jsonb_agg(
            jsonb_build_object('date', d.day::text, 'count', coalesce(c.count, 0))
            order by d.day
        ),
        '[]'::jsonb
    )
    into v_signups
    from days d
    left join counts c on c.day = d.day;

    select count(*) into v_books_total from pagefold_books;
    select count(*) into v_books_added
    from pagefold_books b
    where all_time or (b.added_at >= from_epoch and b.added_at < to_epoch);
    select count(*) into v_store_added
    from pagefold_books b
    where b.source = 'store'
      and (all_time or (b.added_at >= from_epoch and b.added_at < to_epoch));

    with source_counts as (
        select b.source, count(*)::integer as count
        from pagefold_books b
        where all_time or (b.added_at >= from_epoch and b.added_at < to_epoch)
        group by b.source
    ),
    labels(source, label, ord) as (
        values ('store', 'Store', 1), ('local_file', 'File', 2), ('saved_page', 'Web page', 3)
    )
    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'source', l.source,
                'label', l.label,
                'count', coalesce(s.count, 0)
            )
            order by coalesce(s.count, 0) desc, l.ord
        ),
        '[]'::jsonb
    )
    into v_sources
    from labels l
    left join source_counts s on s.source = l.source;

    with task_rows as (
        select substr(u.bucket, 6) as task,
               sum(u.used)::bigint as calls,
               sum(u.tokens)::bigint as tokens
        from ai_use u
        where u.bucket like 'task:%'
          and (all_time or (u.window_start >= from_ms and u.window_start < to_ms))
        group by 1
    )
    select coalesce(sum(r.calls), 0)::bigint, coalesce(sum(r.tokens), 0)::bigint
    into v_ai_calls, v_ai_tokens
    from task_rows r;

    with task_rows as (
        select substr(u.bucket, 6) as task,
               sum(u.used)::bigint as calls,
               sum(u.tokens)::bigint as tokens
        from ai_use u
        where u.bucket like 'task:%'
          and (all_time or (u.window_start >= from_ms and u.window_start < to_ms))
        group by 1
    ),
    labels(task, ord) as (
        values ('summarise', 1), ('explain', 2), ('translate', 3), ('find', 4), ('recap', 5)
    )
    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'task', l.task,
                'calls', coalesce(r.calls, 0),
                'tokens', coalesce(r.tokens, 0)
            )
            order by l.ord
        ),
        '[]'::jsonb
    )
    into v_ai_tasks
    from labels l
    left join task_rows r on r.task = l.task;

    select coalesce(sum(greatest(0, s.ended_at - s.started_at)), 0)::bigint,
           count(distinct s.user_id)::bigint
    into v_reading_seconds, v_active_readers
    from pagefold_reading_sessions s
    where all_time or (s.started_at >= from_epoch and s.started_at < to_epoch);

    if all_time then
        select min((to_timestamp(s.started_at) at time zone 'UTC')::date)
        into v_first_day
        from pagefold_reading_sessions s
        where s.started_at > 0;
        if v_first_day is null then
            effective_days := 1;
        else
            effective_days := greatest(1, (v_today - v_first_day) + 1);
        end if;
    end if;

    v_reading_minutes := round(v_reading_seconds::numeric / 60.0, 1);
    v_minutes_per_day := round((v_reading_seconds::numeric / 60.0) / greatest(effective_days, 1), 1);
    v_avg_minutes := case
        when v_active_readers > 0
            then round((v_reading_seconds::numeric / 60.0) / v_active_readers, 1)
        else 0
    end;

    with days as (
        select distinct s.user_id,
               (to_timestamp(s.started_at) at time zone 'UTC')::date as day
        from pagefold_reading_sessions s
        where s.started_at > 0 and s.ended_at >= s.started_at
    ),
    ordered as (
        select d.user_id, d.day,
               d.day - (row_number() over (partition by d.user_id order by d.day))::integer as grp
        from days d
    ),
    runs as (
        select o.user_id, max(o.day) as last_day, count(*)::integer as length
        from ordered o
        group by o.user_id, o.grp
    ),
    current_runs as (
        select r.user_id, r.last_day, r.length
        from runs r
        where r.last_day >= (v_today - 1)
          and r.last_day <= v_today
    ),
    ranked as (
        select c.user_id,
               c.length as days,
               c.last_day,
               coalesce(nullif(u.email, ''), ac.email, '') as email
        from current_runs c
        join pagefold_users u on u.id = c.user_id
        left join auth_credentials ac on ac.user_id = c.user_id
        order by c.length desc, email asc
        limit 10
    )
    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'user_id', r.user_id,
                'email', r.email,
                'days', r.days,
                'last_day', r.last_day::text
            )
            order by r.days desc, r.email asc
        ),
        '[]'::jsonb
    )
    into v_streaks
    from ranked r;

    return jsonb_build_object(
        'range', jsonb_build_object(
            'from', case when all_time then null else from_day::text end,
            'to', case when all_time then null else to_day::text end,
            'all_time', all_time
        ),
        'accounts', jsonb_build_object(
            'total', v_accounts_total,
            'signed_in', v_accounts_signed_in
        ),
        'signups', jsonb_build_object(
            'total', v_signups_total,
            'days', v_signups
        ),
        'books', jsonb_build_object(
            'total', v_books_total,
            'added', v_books_added,
            'store_added', v_store_added,
            'sources', v_sources
        ),
        'ai', jsonb_build_object(
            'calls', v_ai_calls,
            'tokens', v_ai_tokens,
            'tasks', v_ai_tasks
        ),
        'reading', jsonb_build_object(
            'minutes', v_reading_minutes,
            'minutes_per_day', v_minutes_per_day,
            'average_minutes_per_active_reader', v_avg_minutes,
            'active_readers', v_active_readers
        ),
        'streaks', v_streaks
    );
end
$$;

-- The account list for the admin panel. It is behind the same caller check.
create or replace function pagefold_admin_users()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    caller_admin boolean;
    listed jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select coalesce((select u.is_admin from pagefold_users u where u.id = caller), false)
    into caller_admin;
    if not caller_admin then
        raise exception 'admin only' using errcode = '42501';
    end if;

    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'id', u.id,
                'email', coalesce(nullif(u.email, ''), c.email, ''),
                'is_admin', u.is_admin,
                'created_at', u.created_at,
                'last_seen_at', u.last_seen_at,
                'last_sign_in_at', u.last_sign_in_at,
                'books', (
                    select count(*)::integer
                    from pagefold_books b
                    where b.user_id = u.id
                )
            )
            order by u.created_at desc
        ),
        '[]'::jsonb
    )
    into listed
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id;

    return jsonb_build_object(
        'users', listed,
        'total', jsonb_array_length(listed)
    );
end
$$;
