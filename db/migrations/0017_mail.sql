-- Email delivery: password reset links, notification email preference and the
-- notification email outbox.
--
-- Every notification row can be emailed once. `emailed_at` is the claim mark:
-- the Worker claims a row before it calls the mail provider, so a retry or a
-- second Worker request can never send the same notification twice. Rows that
-- existed before this migration get a claim time, so old notices stay in the
-- app only.
--
-- The per-account preference `notify_email` defaults to on. When it is off,
-- new notifications stay in the app and no notification email is sent.

alter table pagefold_users
    add column if not exists notify_email boolean not null default true;

alter table pagefold_notifications
    add column if not exists emailed_at timestamptz default now();
update pagefold_notifications set emailed_at = now() where emailed_at is null;

-- Password reset links: one row per link, stored hashed, one use, one hour.
create table if not exists auth_password_resets (
    token_hash text primary key,
    email text not null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz
);

create index if not exists auth_password_resets_email
    on auth_password_resets (email, expires_at);

-- The same notification writer as 0015, with emailed_at left null so the new
-- row is waiting for its one email.
create or replace function pagefold_notification_add(
    p_user_id text,
    p_kind text,
    p_tone text,
    p_title text,
    p_body text,
    p_link text
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    clean_link text;
begin
    if p_user_id is null or p_user_id = '' then
        return;
    end if;
    if p_tone not in ('positive', 'negative') then
        return;
    end if;
    clean_link := nullif(left(trim(coalesce(p_link, '')), 300), '');
    if clean_link is not null and left(clean_link, 1) <> '/' then
        clean_link := null;
    end if;
    insert into pagefold_notifications (user_id, kind, tone, title, body, link, emailed_at)
    values (
        p_user_id,
        left(coalesce(nullif(trim(p_kind), ''), 'update'), 60),
        p_tone,
        left(coalesce(nullif(trim(p_title), ''), 'Update'), 160),
        left(trim(coalesce(p_body, '')), 500),
        clean_link,
        null
    );
end
$$;

revoke all on function pagefold_notification_add(text, text, text, text, text, text) from public;

-- Read the notification email preference of the signed in account.
create or replace function pagefold_notification_email_get() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    wanted boolean;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select notify_email into wanted from pagefold_users where id = caller;
    return jsonb_build_object('email', coalesce(wanted, true));
end
$$;

-- Change the notification email preference of the signed in account.
create or replace function pagefold_notification_email_set(p_on boolean) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    saved boolean;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    update pagefold_users
    set notify_email = coalesce(p_on, true)
    where id = caller
    returning notify_email into saved;
    return jsonb_build_object('email', coalesce(saved, true));
end
$$;

-- Claim up to p_limit notifications that still wait for their email. The
-- claim is one statement with row locks, so two Workers cannot claim the same
-- row. Rows for accounts with email notifications off, or with no email
-- address, are claimed and dropped without an email.
create or replace function pagefold_notification_email_claim(p_limit integer default 20) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    claimed jsonb;
begin
    with picked as (
        select n.id
        from pagefold_notifications n
        where n.emailed_at is null
        order by n.id
        limit greatest(0, least(coalesce(p_limit, 20), 100))
        for update skip locked
    ),
    marked as (
        update pagefold_notifications n
        set emailed_at = now()
        from picked
        where n.id = picked.id
        returning n.id, n.user_id, n.kind, n.title, n.body, n.link
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', m.id::text,
        'user_id', m.user_id,
        'kind', m.kind,
        'title', m.title,
        'body', m.body,
        'link', m.link,
        'email', c.email
    ) order by m.id) filter (
        where u.notify_email = true
          and c.email is not null
          and c.email <> ''
    ), '[]'::jsonb)
    into claimed
    from marked m
    left join pagefold_users u on u.id = m.user_id
    left join auth_credentials c on c.user_id = m.user_id;
    return claimed;
end
$$;

-- Two pages side by side are the default on a wide window.
--
-- The older default was one page, so a new shelf carried 'single' in its
-- settings. Replace the default document for a shelf that has no settings row
-- yet. Existing rows are migrated once by the reader settings version.
