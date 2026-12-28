-- P0.3 Works and editions.
--
-- A work is one authored title. An edition is one published form of a work,
-- linked to one publisher listing (pagefold_publisher_books) when that listing
-- exists. Listings keep their old columns and behaviour; work_id and
-- pen_name_id are added as nullable references and backfilled for every
-- existing listing. Nothing is deleted.

create table if not exists pagefold_works (
    id text primary key,
    author_id text not null references pagefold_author_profiles (id) on delete cascade,
    pen_name_id text references pagefold_pen_names (id) on delete set null,
    slug text not null unique,
    title text not null,
    language text not null default 'en',
    status text not null default 'active' check (status in ('active', 'hidden')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_works_author
    on pagefold_works (author_id, created_at desc);

create table if not exists pagefold_editions (
    id text primary key,
    work_id text not null references pagefold_works (id) on delete cascade,
    publisher_book_id text unique references pagefold_publisher_books (id) on delete set null,
    format text not null check (format in ('epub', 'pdf')),
    edition_name text not null default '',
    is_primary boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_editions_work
    on pagefold_editions (work_id, created_at);

alter table pagefold_publisher_books
    add column if not exists work_id text references pagefold_works (id) on delete set null;
alter table pagefold_publisher_books
    add column if not exists pen_name_id text references pagefold_pen_names (id) on delete set null;

create index if not exists pagefold_publisher_books_work
    on pagefold_publisher_books (work_id);
create index if not exists pagefold_publisher_books_pen_name
    on pagefold_publisher_books (pen_name_id);

alter table pagefold_works enable row level security;
alter table pagefold_works force row level security;
drop policy if exists pagefold_works_owner on pagefold_works;
create policy pagefold_works_owner on pagefold_works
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

alter table pagefold_editions enable row level security;
alter table pagefold_editions force row level security;
drop policy if exists pagefold_editions_owner on pagefold_editions;
create policy pagefold_editions_owner on pagefold_editions
    for all using (
        exists (
            select 1 from pagefold_works w
            join pagefold_author_profiles a on a.id = w.author_id
            where w.id = work_id and (a.user_id = auth.user_id() or pagefold_is_admin())
        )
    )
    with check (
        exists (
            select 1 from pagefold_works w
            join pagefold_author_profiles a on a.id = w.author_id
            where w.id = work_id and (a.user_id = auth.user_id() or pagefold_is_admin())
        )
    );

-- One key format for a publisher book on a shelf and in progress/rating rows.
create or replace function pagefold_edition_shelf_id(p_publisher_book_id text) returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select case
        when b.id is null then null
        else 'store:pub-' || b.id || '.' || b.format
    end
    from (select 1) as one
    left join pagefold_publisher_books b on b.id = p_publisher_book_id
$$;

create or replace function pagefold_shelf_id_publisher_book_id(p_shelf_id text) returns text
language sql
immutable
as $$
    select case
        when coalesce(p_shelf_id, '') ~ '^store:pub-[A-Za-z0-9_-]+\.(epub|pdf)$'
        then regexp_replace(p_shelf_id, '^store:pub-([A-Za-z0-9_-]+)\.(epub|pdf)$', '\1')
        else null
    end
$$;

-- Approved listings of one author, public columns only.
create or replace function pagefold_author_books_public(p_slug text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id,
        'work_id', b.work_id,
        'pen_name_id', b.pen_name_id,
        'title', b.title,
        'author', coalesce(pn.name, b.author),
        'description', b.description,
        'language', b.language,
        'categories', b.categories,
        'tags', b.tags,
        'format', b.format,
        'price_pence', b.price_pence,
        'is_free', b.price_pence = 0,
        'cover_data', b.cover_data,
        'share_code', b.share_code,
        'published_at', b.published_at
    ) order by b.published_at desc nulls last, b.created_at desc), '[]'::jsonb)
    from pagefold_author_profiles a
    join pagefold_publisher_books b on b.publisher_id = a.user_id
    left join pagefold_pen_names pn on pn.id = b.pen_name_id and pn.author_id = a.id
    where a.slug = lower(coalesce(p_slug, ''))
      and a.status = 'active'
      and b.status = 'approved'
$$;

-- Backfill one author profile (when an old listing owner has none), one work
-- and one edition per listing, idempotently.
do $$
declare
    b record;
    profile_id text;
    pen_id text;
    shown text;
    base text;
    candidate text;
    n int;
    v_work_id text;
    edition_id text;
begin
    for b in
        select * from pagefold_publisher_books order by created_at, id
    loop
        select id into profile_id from pagefold_author_profiles where user_id = b.publisher_id;
        if profile_id is null then
            select coalesce(
                nullif(trim(u.display_name), ''),
                nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
                nullif(trim(b.author), ''),
                'Author'
            ) into shown
            from pagefold_users u where u.id = b.publisher_id;
            shown := left(coalesce(shown, 'Author'), 80);
            base := left(pagefold_slugify(shown, 'author'), 34);
            if length(base) < 3 then base := base || '-author'; end if;
            candidate := base;
            n := 1;
            while exists (select 1 from pagefold_author_profiles where slug = candidate)
               or pagefold_author_slug_reserved(candidate) loop
                n := n + 1;
                candidate := base || '-' || n::text;
            end loop;
            profile_id := 'au_' || left(md5('author:' || b.publisher_id), 20);
            insert into pagefold_author_profiles (id, user_id, slug, display_name)
            values (profile_id, b.publisher_id, candidate, shown)
            on conflict (user_id) do nothing;
            select id into profile_id from pagefold_author_profiles where user_id = b.publisher_id;
        end if;

        select id into pen_id from pagefold_pen_names
        where author_id = profile_id
        order by is_default desc, created_at, id limit 1;
        if pen_id is null then
            shown := (select display_name from pagefold_author_profiles where id = profile_id);
            base := left(pagefold_slugify(shown, 'author'), 34);
            if length(base) < 3 then base := base || '-author'; end if;
            candidate := base;
            n := 1;
            while exists (select 1 from pagefold_pen_names where slug = candidate) loop
                n := n + 1;
                candidate := base || '-' || n::text;
            end loop;
            pen_id := 'pn_' || left(md5('pen:' || b.publisher_id), 20);
            insert into pagefold_pen_names (id, author_id, name, slug, is_default)
            values (pen_id, profile_id, shown, candidate, true)
            on conflict (id) do nothing;
        end if;

        v_work_id := b.work_id;
        if v_work_id is null then
            v_work_id := 'wk_' || left(md5('work:' || b.id), 20);
            base := left(pagefold_slugify(b.title, 'work'), 34);
            if length(base) < 3 then base := base || '-work'; end if;
            candidate := base;
            n := 1;
            while exists (select 1 from pagefold_works where slug = candidate) loop
                n := n + 1;
                candidate := base || '-' || n::text;
            end loop;
            insert into pagefold_works (id, author_id, pen_name_id, slug, title, language)
            values (v_work_id, profile_id, pen_id, candidate, left(coalesce(nullif(trim(b.title), ''), 'Untitled'), 200), coalesce(nullif(b.language, ''), 'en'))
            on conflict (id) do nothing;
            update pagefold_publisher_books
            set work_id = v_work_id, pen_name_id = coalesce(pen_name_id, pen_id), updated_at = now()
            where id = b.id and work_id is null;
        end if;

        edition_id := 'ed_' || left(md5('edition:' || b.id), 20);
        insert into pagefold_editions (id, work_id, publisher_book_id, format, is_primary)
        select edition_id, v_work_id, b.id, b.format, true
        where not exists (select 1 from pagefold_editions where publisher_book_id = b.id)
        on conflict (id) do nothing;
    end loop;
end
$$;
