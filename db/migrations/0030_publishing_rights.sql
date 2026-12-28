-- P1.2 Distribution licence records, export, removal requests and work sync.
--
-- The distribution licence is accepted through the same append-only consent
-- table as the publisher terms. A removal request hides the listing from the
-- store and stops new sales; paid buyers keep their entitlement. A work and its
-- edition are kept in step with the listing so every listing has one work.

-- Listings can now be 'removed'. Earlier statuses keep their meaning.
alter table pagefold_publisher_books
    drop constraint if exists pagefold_publisher_books_status_check;
alter table pagefold_publisher_books
    add constraint pagefold_publisher_books_status_check
    check (status in ('draft', 'pending', 'approved', 'rejected', 'unpublished', 'removed'));

create table if not exists pagefold_removal_requests (
    id text primary key,
    book_id text not null,
    user_id text not null references pagefold_users (id) on delete cascade,
    publisher_id text not null,
    book_title text not null default '',
    reason text not null default '',
    status text not null default 'pending' check (status in ('pending', 'completed', 'rejected')),
    created_at timestamptz not null default now(),
    resolved_at timestamptz,
    resolved_by text,
    note text not null default ''
);

create index if not exists pagefold_removal_requests_user
    on pagefold_removal_requests (user_id, created_at desc);
create index if not exists pagefold_removal_requests_book
    on pagefold_removal_requests (book_id, created_at desc);

alter table pagefold_removal_requests enable row level security;
alter table pagefold_removal_requests force row level security;
drop policy if exists pagefold_removal_requests_owner on pagefold_removal_requests;
create policy pagefold_removal_requests_owner on pagefold_removal_requests
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

-- ---------------------------------------------------------------------------
-- Consent records for the distribution licence and privacy notice
-- ---------------------------------------------------------------------------

create or replace function pagefold_consent_accept(
    p_kind text,
    p_version text,
    p_text_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean_kind text := lower(trim(coalesce(p_kind, '')));
    clean_version text := left(trim(coalesce(p_version, '')), 40);
    clean_hash text := left(trim(coalesce(p_text_hash, '')), 80);
    made pagefold_consent_records;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not (pagefold_is_admin() or pagefold_is_publisher()) then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    if clean_kind not in ('publisher_terms', 'distribution_licence', 'privacy_notice') then
        raise exception 'unknown consent kind' using errcode = '22023';
    end if;
    if clean_version = '' then
        raise exception 'a consent version is needed' using errcode = '22023';
    end if;
    if clean_hash = '' then
        clean_hash := md5(clean_kind || ':' || clean_version);
    end if;
    insert into pagefold_consent_records (user_id, kind, version, text_hash, accepted_at)
    values (caller, clean_kind, clean_version, clean_hash, now())
    on conflict (user_id, kind, version, text_hash) do nothing;
    select * into made
    from pagefold_consent_records
    where user_id = caller and kind = clean_kind and version = clean_version and text_hash = clean_hash
    order by accepted_at asc
    limit 1;
    return jsonb_build_object(
        'kind', made.kind,
        'version', made.version,
        'text_hash', made.text_hash,
        'accepted_at', made.accepted_at
    );
end
$$;

create or replace function pagefold_consent_history() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', c.id,
            'kind', c.kind,
            'version', c.version,
            'text_hash', c.text_hash,
            'accepted_at', c.accepted_at
        ) order by c.accepted_at desc, c.id desc)
        from pagefold_consent_records c
        where c.user_id = caller
    ), '[]'::jsonb);
end
$$;

-- True when the caller has accepted the distribution licence or the earlier
-- publisher terms. Publishing routes also check the current licence version.
create or replace function pagefold_licence_accepted() returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null or not (pagefold_is_admin() or pagefold_is_publisher()) then
        return false;
    end if;
    return exists (
        select 1 from pagefold_consent_records c
        where c.user_id = caller and c.kind = 'distribution_licence'
    ) or exists (
        select 1 from pagefold_publisher_terms t where t.user_id = caller
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Removal requests
-- ---------------------------------------------------------------------------

create or replace function pagefold_removal_requests_me() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', r.id,
            'book_id', r.book_id,
            'book_title', r.book_title,
            'reason', r.reason,
            'status', r.status,
            'requested_at', r.created_at,
            'resolved_at', r.resolved_at,
            'note', r.note
        ) order by r.created_at desc, r.id desc)
        from pagefold_removal_requests r
        where r.user_id = caller
    ), '[]'::jsonb);
end
$$;

create or replace function pagefold_publisher_book_removal_request(
    p_book_id text,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    clean_reason text;
    request_id text;
    made pagefold_removal_requests;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b
    from pagefold_publisher_books
    where id = p_book_id and (publisher_id = caller or pagefold_is_admin())
    for update;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    if b.status = 'removed' then
        raise exception 'this book is already removed' using errcode = 'P0001';
    end if;
    clean_reason := left(trim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g')), 1000);
    request_id := 'rr_' || left(md5('removal:' || b.id || ':' || clock_timestamp()::text || random()::text), 20);
    insert into pagefold_removal_requests (id, book_id, user_id, publisher_id, book_title, reason)
    values (request_id, b.id, caller, b.publisher_id, b.title, clean_reason)
    returning * into made;
    update pagefold_publisher_books
    set status = 'removed',
        unpublished_at = now(),
        updated_at = now()
    where id = b.id
    returning * into b;
    return jsonb_build_object(
        'request', jsonb_build_object(
            'id', made.id,
            'book_id', made.book_id,
            'book_title', made.book_title,
            'reason', made.reason,
            'status', made.status,
            'requested_at', made.created_at
        ),
        'book', jsonb_build_object(
            'id', b.id, 'title', b.title, 'status', b.status, 'unpublished_at', b.unpublished_at
        )
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Keep every listing attached to one work and one edition
-- ---------------------------------------------------------------------------

create or replace function pagefold_book_work_sync(p_book_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    v_author_id text;
    v_pen_id text;
    v_work_id text;
    v_work_slug text;
    v_pen_name text;
    base text;
    candidate text;
    n int := 1;
    edition_id text;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b
    from pagefold_publisher_books
    where id = p_book_id and (publisher_id = caller or pagefold_is_admin())
    for update;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    v_author_id := pagefold_author_ensure();

    select p.id, p.name into v_pen_id, v_pen_name
    from pagefold_pen_names p
    where p.author_id = v_author_id
      and (p.id = b.pen_name_id or b.pen_name_id is null)
    order by (p.id = b.pen_name_id) desc, p.is_default desc, p.created_at, p.id
    limit 1;
    if v_pen_id is null then
        select p.id, p.name into v_pen_id, v_pen_name
        from pagefold_pen_names p
        where p.author_id = v_author_id
        order by p.is_default desc, p.created_at, p.id
        limit 1;
    end if;
    if v_pen_id is null then
        raise exception 'an author needs a pen name' using errcode = 'P0001';
    end if;

    v_work_id := b.work_id;
    if v_work_id is not null then
        select w.id, w.slug into v_work_id, v_work_slug
        from pagefold_works w
        where w.id = b.work_id and w.author_id = v_author_id;
    end if;
    if v_work_id is null then
        base := left(pagefold_slugify(b.title, 'work'), 40);
        if length(base) < 3 then
            base := base || '-work';
        end if;
        candidate := base;
        n := 1;
        while exists (select 1 from pagefold_works where slug = candidate) loop
            n := n + 1;
            candidate := base || '-' || n::text;
        end loop;
        v_work_id := 'wk_' || left(md5('work:' || b.id), 20);
        v_work_slug := candidate;
        insert into pagefold_works (id, author_id, pen_name_id, slug, title, language)
        values (v_work_id, v_author_id, v_pen_id, v_work_slug,
                left(coalesce(nullif(trim(b.title), ''), 'Untitled'), 200),
                coalesce(nullif(b.language, ''), 'en'))
        on conflict (id) do update set
            pen_name_id = excluded.pen_name_id,
            title = excluded.title,
            language = excluded.language,
            updated_at = now();
    else
        update pagefold_works
        set pen_name_id = v_pen_id,
            title = left(coalesce(nullif(trim(b.title), ''), 'Untitled'), 200),
            language = coalesce(nullif(b.language, ''), 'en'),
            updated_at = now()
        where id = v_work_id
        returning slug into v_work_slug;
    end if;

    edition_id := 'ed_' || left(md5('edition:' || b.id), 20);
    insert into pagefold_editions (id, work_id, publisher_book_id, format, is_primary)
    values (edition_id, v_work_id, b.id, b.format, true)
    on conflict (publisher_book_id) do update set
        work_id = excluded.work_id,
        format = excluded.format,
        updated_at = now();

    update pagefold_publisher_books
    set work_id = v_work_id,
        pen_name_id = v_pen_id,
        updated_at = now()
    where id = b.id
      and (work_id is distinct from v_work_id or pen_name_id is distinct from v_pen_id);

    return jsonb_build_object(
        'work_id', v_work_id,
        'work_slug', v_work_slug,
        'pen_name_id', v_pen_id,
        'pen_name', v_pen_name
    );
end
$$;

-- Choose one of the caller's pen names for a listing. An empty id keeps the
-- current pen name. The work and edition follow the listing.
create or replace function pagefold_book_pen_set(p_book_id text, p_pen_name_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    pen pagefold_pen_names;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b
    from pagefold_publisher_books
    where id = p_book_id and (publisher_id = caller or pagefold_is_admin())
    for update;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    if p_pen_name_id is not null and trim(p_pen_name_id) <> '' then
        select p.* into pen
        from pagefold_pen_names p
        join pagefold_author_profiles a on a.id = p.author_id
        where p.id = p_pen_name_id and (a.user_id = caller or pagefold_is_admin());
        if not found then
            raise exception 'that pen name is not yours' using errcode = '22023';
        end if;
        update pagefold_publisher_books
        set pen_name_id = pen.id, author = pen.name, updated_at = now()
        where id = b.id;
    end if;
    return pagefold_book_work_sync(b.id) || jsonb_build_object(
        'pen_name_id', coalesce(pen.id, b.pen_name_id),
        'pen_name', case when pen.id is not null then pen.name else null end
    );
end
$$;
