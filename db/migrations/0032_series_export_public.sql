-- P1.1/P1.4 Author tools, public work pages, series, export and Studio data.
--
-- Series belong to one author profile. Only approved listings appear on a
-- public series, work or author page. Exports contain the caller's own rows
-- only. Studio overview returns no draft stats to anyone but the author.

create table if not exists pagefold_series (
    id text primary key,
    author_id text not null references pagefold_author_profiles (id) on delete cascade,
    slug text not null unique,
    title text not null,
    description text not null default '',
    status text not null default 'active' check (status in ('active', 'hidden')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_series_author
    on pagefold_series (author_id, created_at desc);

create table if not exists pagefold_series_items (
    series_id text not null references pagefold_series (id) on delete cascade,
    work_id text not null references pagefold_works (id) on delete cascade,
    position integer not null check (position >= 1),
    primary key (series_id, work_id)
);

create index if not exists pagefold_series_items_order
    on pagefold_series_items (series_id, position);

alter table pagefold_series enable row level security;
alter table pagefold_series force row level security;
drop policy if exists pagefold_series_owner on pagefold_series;
create policy pagefold_series_owner on pagefold_series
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

alter table pagefold_series_items enable row level security;
alter table pagefold_series_items force row level security;
drop policy if exists pagefold_series_items_owner on pagefold_series_items;
create policy pagefold_series_items_owner on pagefold_series_items
    for all using (
        exists (
            select 1 from pagefold_series s
            join pagefold_author_profiles a on a.id = s.author_id
            where s.id = series_id and (a.user_id = auth.user_id() or pagefold_is_admin())
        )
    )
    with check (
        exists (
            select 1 from pagefold_series s
            join pagefold_author_profiles a on a.id = s.author_id
            where s.id = series_id and (a.user_id = auth.user_id() or pagefold_is_admin())
        )
    );

-- ---------------------------------------------------------------------------
-- Series management
-- ---------------------------------------------------------------------------

create or replace function pagefold_series_json(p_series_id text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'id', s.id,
        'slug', s.slug,
        'title', s.title,
        'description', s.description,
        'status', s.status,
        'created_at', s.created_at,
        'updated_at', s.updated_at,
        'items', coalesce((
            select jsonb_agg(jsonb_build_object(
                'work_id', si.work_id,
                'position', si.position,
                'title', w.title,
                'slug', w.slug,
                'status', w.status
            ) order by si.position, si.work_id)
            from pagefold_series_items si
            join pagefold_works w on w.id = si.work_id
            where si.series_id = s.id
        ), '[]'::jsonb)
    )
    from pagefold_series s
    where s.id = p_series_id
$$;

create or replace function pagefold_series_list() returns jsonb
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
        select jsonb_agg(pagefold_series_json(s.id) order by s.created_at desc, s.id desc)
        from pagefold_series s
        join pagefold_author_profiles a on a.id = s.author_id
        where a.user_id = caller or pagefold_is_admin()
    ), '[]'::jsonb);
end
$$;

create or replace function pagefold_series_save(
    p_id text,
    p_title text,
    p_slug text,
    p_description text,
    p_work_ids text[]
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_author_id text;
    clean_title text;
    clean_desc text;
    clean_slug text;
    base text;
    candidate text;
    n int := 1;
    v_series_id text;
    work_count int := 0;
    wanted int := 0;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not (pagefold_is_admin() or pagefold_is_publisher()) then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    v_author_id := pagefold_author_ensure();
    clean_title := left(trim(regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]', '', 'g')), 200);
    if clean_title = '' then
        raise exception 'give the series a title' using errcode = '22023';
    end if;
    clean_desc := left(trim(regexp_replace(coalesce(p_description, ''), '[[:cntrl:]]', '', 'g')), 2000);

    if p_id is not null and trim(p_id) <> '' then
        select s.id into v_series_id from pagefold_series s
        where s.id = p_id and s.author_id = v_author_id;
        if v_series_id is null then
            raise exception 'no such series' using errcode = 'P0002';
        end if;
    end if;

    clean_slug := lower(trim(coalesce(p_slug, '')));
    if clean_slug <> '' then
        if not pagefold_author_slug_ok(clean_slug) or pagefold_author_slug_reserved(clean_slug) or clean_slug = 'series' then
            raise exception 'the series address must be 3 to 40 characters of a-z, 0-9 and single dashes' using errcode = '22023';
        end if;
        if exists (
            select 1 from pagefold_series
            where slug = clean_slug and id is distinct from v_series_id
        ) then
            raise exception 'that series address is already taken' using errcode = '23505';
        end if;
    elsif v_series_id is not null then
        select slug into clean_slug from pagefold_series where id = v_series_id;
    else
        base := left(pagefold_slugify(clean_title, 'series'), 34);
        if length(base) < 3 then base := base || '-series'; end if;
        candidate := base;
        while exists (select 1 from pagefold_series where slug = candidate)
           or pagefold_author_slug_reserved(candidate) loop
            n := n + 1;
            candidate := base || '-' || n::text;
        end loop;
        clean_slug := candidate;
    end if;

    if v_series_id is null then
        v_series_id := 'sr_' || left(md5('series:' || v_author_id || ':' || clock_timestamp()::text || random()::text), 20);
        insert into pagefold_series (id, author_id, slug, title, description)
        values (v_series_id, v_author_id, clean_slug, clean_title, clean_desc);
    else
        update pagefold_series
        set slug = clean_slug, title = clean_title, description = clean_desc, updated_at = now()
        where id = v_series_id;
    end if;

    delete from pagefold_series_items where series_id = v_series_id;
    select count(distinct w) into wanted
    from unnest(coalesce(p_work_ids, '{}'::text[])) as w
    where w is not null and trim(w) <> '';
    insert into pagefold_series_items (series_id, work_id, position)
    select v_series_id, w.work_id, (row_number() over (order by w.first_pos))::int
    from (
        select distinct on (t.work_id) t.work_id, t.ord as first_pos
        from unnest(coalesce(p_work_ids, '{}'::text[])) with ordinality as t(work_id, ord)
        join pagefold_works w on w.id = t.work_id and w.author_id = v_author_id
        order by t.work_id, t.ord
    ) w
    order by w.first_pos;
    get diagnostics work_count = row_count;
    if work_count <> wanted then
        raise exception 'one of the works in the series was not found' using errcode = '22023';
    end if;

    return pagefold_series_json(v_series_id);
end
$$;

create or replace function pagefold_series_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_author_id text;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    v_author_id := pagefold_author_ensure();
    delete from pagefold_series s
    where s.id = p_id and s.author_id = v_author_id;
    if not found then
        raise exception 'no such series' using errcode = 'P0002';
    end if;
    return jsonb_build_object('deleted', true, 'id', p_id);
end
$$;

-- ---------------------------------------------------------------------------
-- Public pages: author works, one work and one series
-- ---------------------------------------------------------------------------

create or replace function pagefold_author_books_public_list(p_slug text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id,
        'work_id', b.work_id,
        'work_slug', w.slug,
        'pen_name_id', b.pen_name_id,
        'title', b.title,
        'author', b.author,
        'author_slug', a.slug,
        'description', b.description,
        'language', b.language,
        'categories', to_jsonb(b.categories),
        'tags', to_jsonb(b.tags),
        'format', b.format,
        'price_pence', (pr.p ->> 'current_price_pence')::int,
        'list_price_pence', (pr.p ->> 'list_price_pence')::int,
        'sale_price_pence', (pr.p ->> 'sale_price_pence')::int,
        'on_sale', (pr.p ->> 'on_sale')::boolean,
        'sale_ends_at', pr.p ->> 'sale_ends_at',
        'is_free', (pr.p ->> 'current_price_pence')::int = 0,
        'cover_url', '/api/v1/store/books/' || b.id || '/cover',
        'cover_data', b.cover_data,
        'share_code', b.share_code,
        'share_url', case when b.share_code is not null then '/b/' || b.share_code else null end,
        'published_at', b.published_at,
        'sample_type', b.sample_type,
        'sample_percent', b.sample_percent
    ) order by b.published_at desc nulls last, b.created_at desc), '[]'::jsonb)
    from pagefold_author_profiles a
    join pagefold_publisher_books b on b.publisher_id = a.user_id
    left join pagefold_pen_names pn on pn.id = b.pen_name_id and pn.author_id = a.id
    left join pagefold_works w on w.id = b.work_id
    cross join lateral (select pagefold_book_price_current(b.id) as p) pr
    where a.slug = lower(coalesce(p_slug, ''))
      and a.status = 'active'
      and b.status = 'approved'
$$;

create or replace function pagefold_work_slug_known(p_slug text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists(select 1 from pagefold_works where slug = p_slug);
$$;

create or replace function pagefold_work_public(p_slug text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'id', b.id,
        'work_id', w.id,
        'work_slug', w.slug,
        'title', b.title,
        'author', b.author,
        'author_slug', a.slug,
        'author_name', a.display_name,
        'description', b.description,
        'language', b.language,
        'categories', to_jsonb(b.categories),
        'tags', to_jsonb(b.tags),
        'format', b.format,
        'price_pence', (pr.p ->> 'current_price_pence')::int,
        'list_price_pence', (pr.p ->> 'list_price_pence')::int,
        'sale_price_pence', (pr.p ->> 'sale_price_pence')::int,
        'on_sale', (pr.p ->> 'on_sale')::boolean,
        'sale_ends_at', pr.p ->> 'sale_ends_at',
        'is_free', (pr.p ->> 'current_price_pence')::int = 0,
        'cover_url', case when b.cover_data is not null
            then '/api/v1/store/books/' || b.id || '/cover' else null end,
        'share_code', b.share_code,
        'share_url', case when b.share_code is not null then '/b/' || b.share_code else null end,
        'published_at', b.published_at,
        'sample_type', b.sample_type,
        'sample_percent', b.sample_percent,
        'sample_mode', b.sample_mode,
        'sample_chapter', b.sample_chapter,
        'preview', case when b.sample_type = 'none' then null else b.preview_json end,
        'series', coalesce((
            select jsonb_agg(jsonb_build_object(
                'slug', s.slug, 'title', s.title, 'position', si.position
            ) order by s.created_at, s.id)
            from pagefold_series_items si
            join pagefold_series s on s.id = si.series_id and s.status = 'active'
            where si.work_id = w.id
        ), '[]'::jsonb)
    )
    from pagefold_works w
    join pagefold_author_profiles a on a.id = w.author_id
    join lateral (
        select pb.*
        from pagefold_publisher_books pb
        where pb.work_id = w.id and pb.status = 'approved'
        order by pb.published_at desc nulls last, pb.created_at desc
        limit 1
    ) b on true
    left join pagefold_pen_names pn on pn.id = b.pen_name_id
    cross join lateral (select pagefold_book_price_current(b.id) as p) pr
    where w.slug = lower(coalesce(p_slug, ''))
      and w.status = 'active'
      and a.status = 'active'
$$;

create or replace function pagefold_series_public(p_slug text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'slug', s.slug,
        'title', s.title,
        'description', s.description,
        'author', jsonb_build_object(
            'slug', a.slug,
            'display_name', a.display_name
        ),
        'items', coalesce((
            select jsonb_agg(jsonb_build_object(
                'position', si.position,
                'work_id', w.id,
                'work_slug', w.slug,
                'title', b.title,
                'author', b.author,
                'description', b.description,
                'format', b.format,
                'price_pence', (pr.p ->> 'current_price_pence')::int,
                'list_price_pence', (pr.p ->> 'list_price_pence')::int,
                'on_sale', (pr.p ->> 'on_sale')::boolean,
                'is_free', (pr.p ->> 'current_price_pence')::int = 0,
                'cover_url', case when b.cover_data is not null
                    then '/api/v1/store/books/' || b.id || '/cover' else null end,
                'share_url', case when b.share_code is not null then '/b/' || b.share_code else null end,
                'published_at', b.published_at
            ) order by si.position, si.work_id)
            from pagefold_series_items si
            join pagefold_works w on w.id = si.work_id and w.status = 'active'
            join lateral (
                select pb.*
                from pagefold_publisher_books pb
                where pb.work_id = w.id and pb.status = 'approved'
                order by pb.published_at desc nulls last, pb.created_at desc
                limit 1
            ) b on true
            left join pagefold_pen_names pn on pn.id = b.pen_name_id
            cross join lateral (select pagefold_book_price_current(b.id) as p) pr
            where si.series_id = s.id
        ), '[]'::jsonb)
    )
    from pagefold_series s
    join pagefold_author_profiles a on a.id = s.author_id
    where s.slug = lower(coalesce(p_slug, ''))
      and s.status = 'active'
      and a.status = 'active'
$$;

-- ---------------------------------------------------------------------------
-- Author Studio overview, book export and account export
-- ---------------------------------------------------------------------------

create or replace function pagefold_studio_overview() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_author jsonb;
    v_books jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not (pagefold_is_admin() or pagefold_is_publisher()) then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    v_author := pagefold_author_me();
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'author', b.author,
        'description', b.description,
        'language', b.language,
        'categories', to_jsonb(b.categories),
        'tags', to_jsonb(b.tags),
        'format', b.format,
        'file_name', b.file_name,
        'file_size', b.file_size,
        'word_count', b.word_count,
        'price_pence', (pr.p ->> 'current_price_pence')::int,
        'list_price_pence', (pr.p ->> 'list_price_pence')::int,
        'sale_price_pence', sv.price_pence,
        'sale_starts_at', sv.starts_at,
        'sale_ends_at', sv.ends_at,
        'on_sale', (pr.p ->> 'on_sale')::boolean,
        'is_free', (pr.p ->> 'current_price_pence')::int = 0,
        'sample_type', b.sample_type,
        'sample_percent', b.sample_percent,
        'sample_mode', b.sample_mode,
        'sample_chapter', b.sample_chapter,
        'has_cover', b.cover_data is not null,
        'cover_url', case when b.cover_data is not null
            then '/api/v1/store/books/' || b.id || '/cover' else null end,
        'status', b.status,
        'reject_reason', b.reject_reason,
        'validation_status', b.validation_status,
        'validation_note', b.validation_note,
        'work_id', b.work_id,
        'work_slug', w.slug,
        'pen_name_id', b.pen_name_id,
        'pen_name', pn.name,
        'share_code', b.share_code,
        'share_url', case when b.share_code is not null then '/b/' || b.share_code else null end,
        'submitted_at', b.submitted_at,
        'reviewed_at', b.reviewed_at,
        'published_at', b.published_at,
        'unpublished_at', b.unpublished_at,
        'created_at', b.created_at,
        'updated_at', b.updated_at
    ) order by b.updated_at desc, b.id desc), '[]'::jsonb)
    into v_books
    from pagefold_publisher_books b
    left join pagefold_pen_names pn on pn.id = b.pen_name_id
    left join pagefold_works w on w.id = b.work_id
    cross join lateral (select pagefold_book_price_current(b.id) as p) pr
    left join lateral (
        select p.price_pence, p.starts_at, p.ends_at
        from pagefold_book_prices p
        where p.book_id = b.id and p.kind = 'sale' and p.active
        order by p.created_at desc, p.id desc
        limit 1
    ) sv on true
    where b.publisher_id = caller;

    return jsonb_build_object(
        'author', v_author,
        'consents', pagefold_consent_history(),
        'books', v_books,
        'removal_requests', pagefold_removal_requests_me(),
        'series', pagefold_series_list()
    );
end
$$;

create or replace function pagefold_publisher_book_export(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    v_price jsonb;
    v_author text;
    v_work jsonb;
    v_edition jsonb;
    v_prices jsonb;
    v_series jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b
    from pagefold_publisher_books
    where id = p_book_id and (publisher_id = caller or pagefold_is_admin());
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    v_price := pagefold_book_price_current(b.id);
    select pn.name into v_author from pagefold_pen_names pn where pn.id = b.pen_name_id;
    v_author := coalesce(v_author, b.author);
    select jsonb_build_object('id', w.id, 'slug', w.slug, 'title', w.title,
                              'language', w.language, 'status', w.status)
    into v_work from pagefold_works w where w.id = b.work_id;
    select jsonb_build_object('id', e.id, 'format', e.format, 'edition_name', e.edition_name,
                              'is_primary', e.is_primary)
    into v_edition from pagefold_editions e where e.publisher_book_id = b.id;
    select coalesce(jsonb_agg(jsonb_build_object(
        'kind', p.kind, 'price_pence', p.price_pence, 'starts_at', p.starts_at,
        'ends_at', p.ends_at, 'active', p.active, 'created_at', p.created_at
    ) order by p.created_at desc, p.id desc), '[]'::jsonb)
    into v_prices from pagefold_book_prices p where p.book_id = b.id;
    select coalesce(jsonb_agg(jsonb_build_object(
        'slug', s.slug, 'title', s.title, 'position', si.position
    )), '[]'::jsonb)
    into v_series
    from pagefold_series_items si
    join pagefold_series s on s.id = si.series_id
    join pagefold_works w on w.id = si.work_id
    where w.id = b.work_id;

    return jsonb_build_object(
        'exported_at', now(),
        'format_version', 1,
        'book', jsonb_build_object(
            'id', b.id,
            'title', b.title,
            'author', v_author,
            'description', b.description,
            'language', b.language,
            'categories', to_jsonb(b.categories),
            'tags', to_jsonb(b.tags),
            'format', b.format,
            'file_name', b.file_name,
            'file_size', b.file_size,
            'file_sha256', b.file_sha256,
            'word_count', b.word_count,
            'price_pence', (v_price ->> 'current_price_pence')::int,
            'list_price_pence', (v_price ->> 'list_price_pence')::int,
            'sale_price_pence', (v_price ->> 'sale_price_pence')::int,
            'on_sale', (v_price ->> 'on_sale')::boolean,
            'status', b.status,
            'validation_status', b.validation_status,
            'validation_note', b.validation_note,
            'sample_type', b.sample_type,
            'sample_percent', b.sample_percent,
            'sample_mode', b.sample_mode,
            'sample_chapter', b.sample_chapter,
            'share_code', b.share_code,
            'submitted_at', b.submitted_at,
            'reviewed_at', b.reviewed_at,
            'published_at', b.published_at,
            'unpublished_at', b.unpublished_at,
            'created_at', b.created_at,
            'updated_at', b.updated_at,
            'cover', case when b.cover_data is not null
                then jsonb_build_object('type', b.cover_type, 'data_base64', b.cover_data)
                else null end,
            'file', jsonb_build_object(
                'name', b.file_name, 'format', b.format, 'sha256', b.file_sha256,
                'data_base64', b.file_data
            ),
            'document', b.document_json,
            'preview', b.preview_json
        ),
        'work', v_work,
        'edition', v_edition,
        'prices', v_prices,
        'series', v_series
    );
end
$$;

create or replace function pagefold_me_export() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    u pagefold_users;
    v_author jsonb;
    v_books jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into u from pagefold_users where id = caller;
    if not found then
        raise exception 'no such account' using errcode = '28000';
    end if;
    select jsonb_build_object(
        'profile', jsonb_build_object(
            'id', a.id, 'user_id', a.user_id, 'slug', a.slug, 'display_name', a.display_name,
            'bio', a.bio, 'website_url', a.website_url, 'status', a.status,
            'created_at', a.created_at, 'updated_at', a.updated_at
        ),
        'pen_names', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', p.id, 'name', p.name, 'slug', p.slug, 'bio', p.bio,
                'is_default', p.is_default, 'created_at', p.created_at
            ) order by p.is_default desc, p.created_at, p.id)
            from pagefold_pen_names p where p.author_id = a.id
        ), '[]'::jsonb)
    ) into v_author
    from pagefold_author_profiles a
    where a.user_id = caller;

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id, 'title', b.title, 'author', b.author, 'description', b.description,
        'language', b.language, 'categories', to_jsonb(b.categories), 'tags', to_jsonb(b.tags),
        'format', b.format, 'file_name', b.file_name, 'file_size', b.file_size,
        'word_count', b.word_count, 'price_pence', b.price_pence, 'status', b.status,
        'work_id', b.work_id, 'pen_name_id', b.pen_name_id,
        'validation_status', b.validation_status, 'sample_type', b.sample_type,
        'sample_percent', b.sample_percent, 'share_code', b.share_code,
        'created_at', b.created_at, 'published_at', b.published_at, 'updated_at', b.updated_at
    ) order by b.created_at, b.id), '[]'::jsonb)
    into v_books
    from pagefold_publisher_books b
    where b.publisher_id = caller;

    return jsonb_build_object(
        'exported_at', now(),
        'format_version', 1,
        'account', jsonb_build_object(
            'id', u.id, 'email', u.email, 'display_name', u.display_name,
            'role', case when u.is_admin then 'admin' else u.role end,
            'created_at', u.created_at
        ),
        'author', v_author,
        'consents', pagefold_consent_history(),
        'entitlements', pagefold_entitlement_list(),
        'publisher_books', v_books,
        'removal_requests', pagefold_removal_requests_me(),
        'series', pagefold_series_list(),
        'shelf_books', coalesce((
            select jsonb_agg(to_jsonb(pb) order by pb.added_at, pb.id)
            from pagefold_books pb where pb.user_id = caller
        ), '[]'::jsonb),
        'settings', (
            select to_jsonb(s) from pagefold_settings s where s.user_id = caller
        )
    );
end
$$;
