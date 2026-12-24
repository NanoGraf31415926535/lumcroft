-- Security hardening: admin by explicit flag only, reserved admin emails,
-- code verify burn-down and fetch byte accounting.

-- ---------------------------------------------------------------------------
-- Reserved admin emails and an explicit admin flag
-- ---------------------------------------------------------------------------

create table if not exists pagefold_reserved_emails (
    email text primary key,
    reason text not null default '',
    created_at timestamptz not null default now()
);

insert into pagefold_reserved_emails (email, reason) values
    ('artemsakhnyuk33@gmail.com', 'lumcroft owner'),
    ('artem.krvna@gmail.com', 'reserved')
on conflict (email) do nothing;

create or replace function pagefold_email_is_reserved(p_email text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists(
        select 1 from pagefold_reserved_emails
        where email = lower(trim(coalesce(p_email, '')))
    )
$$;

-- The old email-list triggers made any registration of a listed address an
-- admin. Remove them; the admin flag is now only set by an explicit database
-- change, and both addresses are reserved so registration cannot take them.
drop trigger if exists pagefold_users_admin_email on pagefold_users;
drop function if exists pagefold_users_admin_email();
drop trigger if exists pagefold_credentials_admin_email on auth_credentials;
drop function if exists pagefold_credentials_admin_email();

create or replace function pagefold_users_guard() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if tg_op = 'INSERT' or new.email is distinct from old.email then
        if pagefold_email_is_reserved(new.email) then
            raise exception 'that email address is reserved' using errcode = '23514';
        end if;
    end if;
    if new.is_admin then
        new.role := 'admin';
    elsif new.role = 'admin' then
        -- A role alone never grants admin. Only is_admin = true does.
        new.role := 'reader';
    end if;
    if new.role is null or new.role not in ('reader', 'publisher', 'admin') then
        raise exception 'unknown role' using errcode = '22023';
    end if;
    if length(coalesce(new.display_name, '')) > 80 then
        new.display_name := left(new.display_name, 80);
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_users_guard on pagefold_users;
create trigger pagefold_users_guard
before insert or update of email, is_admin, role, display_name on pagefold_users
for each row execute function pagefold_users_guard();

create or replace function pagefold_credentials_guard() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if tg_op = 'INSERT' or new.email is distinct from old.email then
        if pagefold_email_is_reserved(new.email) then
            raise exception 'that email address is reserved' using errcode = '23514';
        end if;
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_credentials_guard on auth_credentials;
create trigger pagefold_credentials_guard
before insert or update of email on auth_credentials
for each row execute function pagefold_credentials_guard();

-- ---------------------------------------------------------------------------
-- Login code wrong-answer counter
-- ---------------------------------------------------------------------------

alter table auth_codes
    add column if not exists failed_attempts integer not null default 0;

-- ---------------------------------------------------------------------------
-- Reader talk policy: only approved books with consent on get metadata and
-- may reach an upstream lookup.
-- ---------------------------------------------------------------------------

create or replace function pagefold_publisher_talk_policy(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    if b.status <> 'approved' or not b.feedback_consent_reddit then
        return jsonb_build_object(
            'id', b.id,
            'status', b.status,
            'allowed', false
        );
    end if;
    return jsonb_build_object(
        'id', b.id,
        'status', b.status,
        'allowed', true,
        'title', b.title,
        'author', b.author
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Book file fetch byte accounting
-- ---------------------------------------------------------------------------

create table if not exists pagefold_fetch_bytes (
    bucket text not null,
    window_start bigint not null,
    bytes bigint not null default 0,
    primary key (bucket, window_start)
);

-- These two tables are shared service counters and lookups, not per-user rows.
-- Keep row level security on and one permissive policy so every pagefold_*
-- table has the same guard shape.
alter table pagefold_reserved_emails enable row level security;
drop policy if exists pagefold_reserved_emails_service on pagefold_reserved_emails;
create policy pagefold_reserved_emails_service on pagefold_reserved_emails
    for all using (true) with check (true);

alter table pagefold_fetch_bytes enable row level security;
drop policy if exists pagefold_fetch_bytes_service on pagefold_fetch_bytes;
create policy pagefold_fetch_bytes_service on pagefold_fetch_bytes
    for all using (true) with check (true);
