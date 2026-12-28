-- P0.2 Author identity, pen names and consent records.
--
-- One author profile belongs to one account. A profile has at least one pen
-- name and one default pen name. Consent records are append-only: a trigger
-- refuses every update and delete, so the acceptance trail cannot be edited.
-- The publisher terms table keeps its current row per account; a trigger
-- copies each acceptance into pagefold_consent_records.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists pagefold_author_profiles (
    id text primary key,
    user_id text not null unique references pagefold_users (id) on delete cascade,
    slug text not null unique,
    display_name text not null default '',
    bio text not null default '',
    website_url text not null default '',
    status text not null default 'active' check (status in ('active', 'hidden')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_author_profiles_status
    on pagefold_author_profiles (status, slug);

create table if not exists pagefold_pen_names (
    id text primary key,
    author_id text not null references pagefold_author_profiles (id) on delete cascade,
    name text not null,
    slug text not null unique,
    bio text not null default '',
    is_default boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_pen_names_author
    on pagefold_pen_names (author_id, created_at);

create unique index if not exists pagefold_pen_names_one_default
    on pagefold_pen_names (author_id) where is_default;

create table if not exists pagefold_consent_records (
    id bigserial primary key,
    user_id text not null references pagefold_users (id) on delete cascade,
    kind text not null check (kind in ('publisher_terms', 'distribution_licence', 'privacy_notice')),
    version text not null,
    text_hash text not null default '',
    accepted_at timestamptz not null default now(),
    unique (user_id, kind, version, text_hash)
);

create index if not exists pagefold_consent_records_user
    on pagefold_consent_records (user_id, accepted_at desc);

alter table pagefold_author_profiles enable row level security;
alter table pagefold_author_profiles force row level security;
drop policy if exists pagefold_author_profiles_owner on pagefold_author_profiles;
create policy pagefold_author_profiles_owner on pagefold_author_profiles
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

alter table pagefold_pen_names enable row level security;
alter table pagefold_pen_names force row level security;
drop policy if exists pagefold_pen_names_owner on pagefold_pen_names;
create policy pagefold_pen_names_owner on pagefold_pen_names
    for all using (
        exists (
            select 1 from pagefold_author_profiles a
            where a.id = author_id and (a.user_id = auth.user_id() or pagefold_is_admin())
        )
    )
    with check (
        exists (
            select 1 from pagefold_author_profiles a
            where a.id = author_id and (a.user_id = auth.user_id() or pagefold_is_admin())
        )
    );

alter table pagefold_consent_records enable row level security;
alter table pagefold_consent_records force row level security;
drop policy if exists pagefold_consent_records_owner on pagefold_consent_records;
create policy pagefold_consent_records_owner on pagefold_consent_records
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function pagefold_slugify(p_text text, p_fallback text default 'author') returns text
language sql
immutable
as $$
    select coalesce(
        nullif(trim(both '-' from lower(regexp_replace(coalesce(p_text, ''), '[^A-Za-z0-9]+', '-', 'g'))), ''),
        p_fallback
    )
$$;

create or replace function pagefold_author_slug_reserved(p_slug text) returns boolean
language sql
immutable
as $$
    select coalesce(p_slug, '') = any (array[
        'admin', 'api', 'author', 'authors', 'books', 'store', 'new', 'me',
        'settings', 'signin', 'signout', 'publisher', 'studio', 'help', 'terms',
        'privacy', 'share', 'about', 'b', 'account', 'login', 'logout', 'reader',
        'shelf', 'health', 'mcp', 'assets', 'static'
    ])
$$;

create or replace function pagefold_author_slug_ok(p_slug text) returns boolean
language sql
immutable
as $$
    select coalesce(p_slug, '') ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'
       and position('--' in coalesce(p_slug, '')) = 0
$$;

-- ---------------------------------------------------------------------------
-- Append-only consent records
-- ---------------------------------------------------------------------------

create or replace function pagefold_consent_records_append_only() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    raise exception 'consent records are append-only' using errcode = '42501';
end
$$;

drop trigger if exists pagefold_consent_records_append_only on pagefold_consent_records;
create trigger pagefold_consent_records_append_only
before update or delete on pagefold_consent_records
for each row execute function pagefold_consent_records_append_only();

-- Accepting or updating the publisher terms appends a consent record. The
-- old pagefold_publisher_terms row stays as the current terms snapshot.
create or replace function pagefold_terms_consent_append() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    insert into pagefold_consent_records (user_id, kind, version, text_hash, accepted_at)
    values (new.user_id, 'publisher_terms', new.version, md5('publisher_terms:' || new.version), new.accepted_at)
    on conflict (user_id, kind, version, text_hash) do nothing;
    return new;
end
$$;

drop trigger if exists pagefold_terms_consent_append on pagefold_publisher_terms;
create trigger pagefold_terms_consent_append
after insert or update of version, accepted_at on pagefold_publisher_terms
for each row execute function pagefold_terms_consent_append();

-- ---------------------------------------------------------------------------
-- Author identity functions
-- ---------------------------------------------------------------------------

-- Create the caller's profile and default pen name when missing. Only a
-- publisher or admin account can have an author profile.
create or replace function pagefold_author_ensure() returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    u pagefold_users;
    profile_id text;
    existing text;
    shown text;
    base text;
    candidate text;
    n int := 1;
    pen_id text;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into u from pagefold_users where id = caller;
    if not found then
        raise exception 'no such account' using errcode = 'P0002';
    end if;
    if not (u.is_admin or u.role = 'publisher') then
        raise exception 'publisher only' using errcode = '42501';
    end if;

    select id into existing from pagefold_author_profiles where user_id = caller;
    if existing is not null then
        return existing;
    end if;

    shown := coalesce(
        nullif(trim(u.display_name), ''),
        nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
        nullif(split_part(coalesce((select email from auth_credentials where user_id = caller), ''), '@', 1), ''),
        'Author'
    );
    shown := left(shown, 80);
    base := left(pagefold_slugify(shown, 'author'), 34);
    if length(base) < 3 then
        base := base || '-author';
    end if;
    candidate := base;
    while exists (select 1 from pagefold_author_profiles where slug = candidate)
       or pagefold_author_slug_reserved(candidate) loop
        n := n + 1;
        candidate := base || '-' || n::text;
    end loop;
    profile_id := 'au_' || left(md5('author:' || caller), 20);

    insert into pagefold_author_profiles (id, user_id, slug, display_name)
    values (profile_id, caller, candidate, shown)
    on conflict (user_id) do nothing;

    select id into profile_id from pagefold_author_profiles where user_id = caller;

    base := left(pagefold_slugify(shown, 'author'), 34);
    if length(base) < 3 then
        base := base || '-author';
    end if;
    candidate := base;
    n := 1;
    while exists (select 1 from pagefold_pen_names where slug = candidate) loop
        n := n + 1;
        candidate := base || '-' || n::text;
    end loop;
    pen_id := 'pn_' || left(md5('pen:' || caller), 20);
    insert into pagefold_pen_names (id, author_id, name, slug, is_default)
    values (pen_id, profile_id, shown, candidate, true)
    on conflict (author_id) where is_default do nothing;

    return profile_id;
end
$$;

create or replace function pagefold_author_me() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    author_id text := pagefold_author_ensure();
begin
    return (
        select jsonb_build_object(
            'profile', jsonb_build_object(
                'id', a.id,
                'user_id', a.user_id,
                'slug', a.slug,
                'display_name', a.display_name,
                'bio', a.bio,
                'website_url', a.website_url,
                'status', a.status,
                'created_at', a.created_at,
                'updated_at', a.updated_at
            ),
            'pen_names', coalesce((
                select jsonb_agg(jsonb_build_object(
                    'id', p.id,
                    'name', p.name,
                    'slug', p.slug,
                    'bio', p.bio,
                    'is_default', p.is_default,
                    'created_at', p.created_at,
                    'updated_at', p.updated_at
                ) order by p.is_default desc, p.created_at, p.id)
                from pagefold_pen_names p
                where p.author_id = a.id
            ), '[]'::jsonb)
        )
        from pagefold_author_profiles a
        where a.id = author_id
    );
end
$$;

create or replace function pagefold_author_profile_save(
    p_display_name text,
    p_slug text,
    p_bio text,
    p_website_url text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    author_id text := pagefold_author_ensure();
    current_pagefold pagefold_author_profiles;
    clean_name text;
    clean_slug text;
    clean_bio text;
    clean_website text;
    base text;
    candidate text;
    n int := 1;
begin
    select * into current_pagefold from pagefold_author_profiles where id = author_id for update;
    clean_name := left(trim(regexp_replace(coalesce(p_display_name, ''), '[[:cntrl:]]', '', 'g')), 80);
    if clean_name = '' then
        clean_name := current_pagefold.display_name;
    end if;
    clean_bio := left(trim(regexp_replace(coalesce(p_bio, ''), '[[:cntrl:]]', '', 'g')), 2000);
    clean_website := trim(coalesce(p_website_url, ''));
    if length(clean_website) > 200 then
        raise exception 'the website address is too long' using errcode = '22023';
    end if;
    if clean_website <> '' and clean_website !~* '^https?://[^\s<>"'']+$' then
        raise exception 'the website address must start with http:// or https://' using errcode = '22023';
    end if;

    clean_slug := lower(trim(coalesce(p_slug, '')));
    if clean_slug <> '' then
        if not pagefold_author_slug_ok(clean_slug) then
            raise exception 'the author address must be 3 to 40 characters of a-z, 0-9 and single dashes' using errcode = '22023';
        end if;
        if pagefold_author_slug_reserved(clean_slug) then
            raise exception 'that author address is reserved' using errcode = '22023';
        end if;
        if exists (
            select 1 from pagefold_author_profiles
            where slug = clean_slug and id <> author_id
        ) then
            raise exception 'that author address is already taken' using errcode = '23505';
        end if;
    else
        clean_slug := current_pagefold.slug;
    end if;

    update pagefold_author_profiles
    set display_name = clean_name,
        slug = clean_slug,
        bio = clean_bio,
        website_url = clean_website,
        updated_at = now()
    where id = author_id;

    return pagefold_author_me();
end
$$;

create or replace function pagefold_pen_name_add(
    p_name text,
    p_slug text,
    p_bio text,
    p_is_default boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_author_id text := pagefold_author_ensure();
    clean_name text;
    clean_slug text;
    clean_bio text;
    base text;
    candidate text;
    n int := 1;
    has_any boolean;
    made pagefold_pen_names;
begin
    clean_name := left(trim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), 80);
    if clean_name = '' then
        raise exception 'give the pen name a name' using errcode = '22023';
    end if;
    clean_bio := left(trim(regexp_replace(coalesce(p_bio, ''), '[[:cntrl:]]', '', 'g')), 2000);

    clean_slug := lower(trim(coalesce(p_slug, '')));
    if clean_slug <> '' then
        if not pagefold_author_slug_ok(clean_slug) then
            raise exception 'the pen name address must be 3 to 40 characters of a-z, 0-9 and single dashes' using errcode = '22023';
        end if;
        if pagefold_author_slug_reserved(clean_slug) then
            raise exception 'that pen name address is reserved' using errcode = '22023';
        end if;
        if exists (select 1 from pagefold_pen_names where slug = clean_slug) then
            raise exception 'that pen name address is already taken' using errcode = '23505';
        end if;
    else
        base := left(pagefold_slugify(clean_name, 'pen-name'), 34);
        if length(base) < 3 then
            base := base || '-pen';
        end if;
        candidate := base;
        while exists (select 1 from pagefold_pen_names where slug = candidate) loop
            n := n + 1;
            candidate := base || '-' || n::text;
        end loop;
        clean_slug := candidate;
    end if;

    select exists (select 1 from pagefold_pen_names where author_id = v_author_id) into has_any;
    if p_is_default is true then
        update pagefold_pen_names set is_default = false where author_id = v_author_id and is_default;
    end if;
    insert into pagefold_pen_names (id, author_id, name, slug, bio, is_default)
    values (
        'pn_' || left(md5('pen:' || v_author_id || ':' || clock_timestamp()::text || random()::text), 20),
        v_author_id, clean_name, clean_slug, clean_bio,
        p_is_default is true or not has_any
    )
    returning * into made;

    return jsonb_build_object(
        'id', made.id, 'name', made.name, 'slug', made.slug, 'bio', made.bio,
        'is_default', made.is_default, 'created_at', made.created_at, 'updated_at', made.updated_at
    );
end
$$;

-- Null arguments keep the current value.
create or replace function pagefold_pen_name_update(
    p_id text,
    p_name text,
    p_slug text,
    p_bio text,
    p_is_default boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    current_pen pagefold_pen_names;
    clean_name text;
    clean_slug text;
    clean_bio text;
begin
    select p.* into current_pen
    from pagefold_pen_names p
    join pagefold_author_profiles a on a.id = p.author_id
    where p.id = p_id and a.user_id = caller
    for update of p;
    if not found then
        raise exception 'no such pen name' using errcode = 'P0002';
    end if;

    clean_name := current_pen.name;
    if p_name is not null then
        clean_name := left(trim(regexp_replace(p_name, '[[:cntrl:]]', '', 'g')), 80);
        if clean_name = '' then
            raise exception 'give the pen name a name' using errcode = '22023';
        end if;
    end if;
    clean_bio := current_pen.bio;
    if p_bio is not null then
        clean_bio := left(trim(regexp_replace(p_bio, '[[:cntrl:]]', '', 'g')), 2000);
    end if;
    clean_slug := current_pen.slug;
    if p_slug is not null and trim(p_slug) <> '' then
        clean_slug := lower(trim(p_slug));
        if not pagefold_author_slug_ok(clean_slug) then
            raise exception 'the pen name address must be 3 to 40 characters of a-z, 0-9 and single dashes' using errcode = '22023';
        end if;
        if pagefold_author_slug_reserved(clean_slug) then
            raise exception 'that pen name address is reserved' using errcode = '22023';
        end if;
        if exists (select 1 from pagefold_pen_names where slug = clean_slug and id <> p_id) then
            raise exception 'that pen name address is already taken' using errcode = '23505';
        end if;
    end if;

    if p_is_default is true then
        update pagefold_pen_names set is_default = false
        where author_id = current_pen.author_id and is_default and id <> p_id;
    elsif p_is_default is false and current_pen.is_default then
        raise exception 'choose another default pen name first' using errcode = '22023';
    end if;

    update pagefold_pen_names
    set name = clean_name,
        slug = clean_slug,
        bio = clean_bio,
        is_default = coalesce(p_is_default, is_default),
        updated_at = now()
    where id = p_id
    returning * into current_pen;

    return jsonb_build_object(
        'id', current_pen.id, 'name', current_pen.name, 'slug', current_pen.slug,
        'bio', current_pen.bio, 'is_default', current_pen.is_default,
        'created_at', current_pen.created_at, 'updated_at', current_pen.updated_at
    );
end
$$;

create or replace function pagefold_pen_name_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    current_pen pagefold_pen_names;
    used boolean := false;
begin
    select p.* into current_pen
    from pagefold_pen_names p
    join pagefold_author_profiles a on a.id = p.author_id
    where p.id = p_id and a.user_id = caller
    for update of p;
    if not found then
        raise exception 'no such pen name' using errcode = 'P0002';
    end if;
    if current_pen.is_default then
        raise exception 'the default pen name cannot be deleted' using errcode = '22023';
    end if;
    if to_regclass('public.pagefold_works') is not null then
        execute 'select exists (select 1 from pagefold_works where pen_name_id = $1)' into used using p_id;
    end if;
    if used then
        raise exception 'this pen name is used by a work' using errcode = '23503';
    end if;
    delete from pagefold_pen_names where id = p_id;
    return jsonb_build_object('deleted', true, 'id', p_id);
end
$$;

-- Public author profile. Hidden profiles are not visible.
create or replace function pagefold_author_public(p_slug text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'slug', a.slug,
        'display_name', a.display_name,
        'bio', a.bio,
        'website_url', a.website_url,
        'pen_names', coalesce((
            select jsonb_agg(jsonb_build_object(
                'name', p.name, 'slug', p.slug, 'bio', p.bio, 'is_default', p.is_default
            ) order by p.is_default desc, p.created_at, p.id)
            from pagefold_pen_names p where p.author_id = a.id
        ), '[]'::jsonb)
    )
    from pagefold_author_profiles a
    where a.slug = lower(coalesce(p_slug, '')) and a.status = 'active'
$$;

-- ---------------------------------------------------------------------------
-- Backfill existing accounts and terms, idempotently
-- ---------------------------------------------------------------------------

do $$
declare
    u record;
    profile_id text;
    shown text;
    base text;
    candidate text;
    n int;
    pen_id text;
begin
    for u in
        select distinct usr.id, usr.display_name, usr.email
        from pagefold_users usr
        left join auth_credentials c on c.user_id = usr.id
        where usr.is_admin
           or usr.role = 'publisher'
           or exists (select 1 from pagefold_publisher_books b where b.publisher_id = usr.id)
    loop
        if not exists (select 1 from pagefold_author_profiles a where a.user_id = u.id) then
            shown := coalesce(
                nullif(trim(u.display_name), ''),
                nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
                'Author'
            );
            shown := left(shown, 80);
            base := left(pagefold_slugify(shown, 'author'), 34);
            if length(base) < 3 then
                base := base || '-author';
            end if;
            candidate := base;
            n := 1;
            while exists (select 1 from pagefold_author_profiles where slug = candidate)
               or pagefold_author_slug_reserved(candidate) loop
                n := n + 1;
                candidate := base || '-' || n::text;
            end loop;
            profile_id := 'au_' || left(md5('author:' || u.id), 20);
            insert into pagefold_author_profiles (id, user_id, slug, display_name)
            values (profile_id, u.id, candidate, shown)
            on conflict (user_id) do nothing;
        end if;
        select id into profile_id from pagefold_author_profiles where user_id = u.id;
        if not exists (select 1 from pagefold_pen_names p where p.author_id = profile_id) then
            shown := (select display_name from pagefold_author_profiles where id = profile_id);
            base := left(pagefold_slugify(shown, 'author'), 34);
            if length(base) < 3 then
                base := base || '-author';
            end if;
            candidate := base;
            n := 1;
            while exists (select 1 from pagefold_pen_names where slug = candidate) loop
                n := n + 1;
                candidate := base || '-' || n::text;
            end loop;
            pen_id := 'pn_' || left(md5('pen:' || u.id), 20);
            insert into pagefold_pen_names (id, author_id, name, slug, is_default)
            values (pen_id, profile_id, shown, candidate, true)
            on conflict (id) do nothing;
        end if;
    end loop;
end
$$;

insert into pagefold_consent_records (user_id, kind, version, text_hash, accepted_at)
select t.user_id, 'publisher_terms', t.version,
       md5('publisher_terms:' || t.version), t.accepted_at
from pagefold_publisher_terms t
on conflict (user_id, kind, version, text_hash) do nothing;
