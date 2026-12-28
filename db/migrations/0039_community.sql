-- P5 community, part 1: rules consent, reader profiles, follows, reading
-- lists, book clubs and reviews with ratings.
--
-- Everything here is private by default. A reader profile, a reading list and
-- a book club become public only when the reader sets them public. The bought
-- mark on a review is never stored: it is read live from a live, unrevoked
-- entitlement so a refund removes the mark.
--
-- Writes that post text need the current community rules version accepted, and
-- every posting path goes through a per-account rate limit in auth_tries.

-- ---------------------------------------------------------------------------
-- Community rules and consent
-- ---------------------------------------------------------------------------

create or replace function pagefold_community_rules_version() returns text
language sql
immutable
as $$
    select '2026-12-28'::text
$$;

create or replace function pagefold_community_rules() returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'version', pagefold_community_rules_version(),
        'title', 'Lumcroft community rules',
        'rules', jsonb_build_array(
            'Be kind. Talk about books and writing, not the person who wrote them.',
            'No spam, ads, or repeated posts.',
            'No abuse, threats, hate or private information.',
            'Post only words you have the right to share. Do not paste long extracts from a book.',
            'Reviews are your own honest opinion. One review per book per reader.',
            'Report a problem. A moderator may hide or remove content and records why.',
            'Copyright owners can send a notice to rights@pagefold.app.'
        ),
        'consent', 'By posting you accept these rules. A moderator can hide or remove content that breaks them.'
    )
$$;

create table if not exists pagefold_community_consents (
    user_id text not null references pagefold_users (id) on delete cascade,
    rules_version text not null,
    accepted_at timestamptz not null default now(),
    primary key (user_id, rules_version)
);

alter table pagefold_community_consents enable row level security;
alter table pagefold_community_consents force row level security;
drop policy if exists pagefold_community_consents_owner on pagefold_community_consents;
create policy pagefold_community_consents_owner on pagefold_community_consents
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

create or replace function pagefold_community_consent_state() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    return jsonb_build_object(
        'version', pagefold_community_rules_version(),
        'accepted', exists (
            select 1 from pagefold_community_consents
            where user_id = caller and rules_version = pagefold_community_rules_version()
        )
    );
end
$$;

create or replace function pagefold_community_consent_accept(p_version text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if coalesce(trim(p_version), '') <> pagefold_community_rules_version() then
        raise exception 'The community rules have changed. Read them and accept again.' using errcode = '22023';
    end if;
    insert into pagefold_community_consents (user_id, rules_version)
    values (caller, pagefold_community_rules_version())
    on conflict (user_id, rules_version) do nothing;
    return jsonb_build_object(
        'version', pagefold_community_rules_version(),
        'accepted', true
    );
end
$$;

-- Every posting function calls this first. P0004 tells the Worker to answer
-- 403 with the rules so the page can ask the reader to accept them.
create or replace function pagefold_community_require_consent(p_user text) returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if p_user is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if not exists (
        select 1 from pagefold_community_consents
        where user_id = p_user and rules_version = pagefold_community_rules_version()
    ) then
        raise exception 'Accept the community rules before posting.' using errcode = 'P0004';
    end if;
end
$$;

-- A fixed window counter in the auth_tries table. One account gets p_limit
-- actions per window. PT429 becomes HTTP 429 in the Worker.
create or replace function pagefold_community_rate_hit(
    p_bucket text,
    p_limit integer,
    p_window integer,
    p_message text
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    win bigint := greatest(60, coalesce(p_window, 60));
    start_ts bigint := floor(extract(epoch from now()) / win)::bigint * win;
    used integer;
begin
    delete from auth_tries where window_start < start_ts - 2 * win;
    insert into auth_tries (bucket, window_start, used)
    values (left(p_bucket, 160), start_ts, 1)
    on conflict (bucket, window_start) do update set used = auth_tries.used + 1
    returning auth_tries.used into used;
    if used > greatest(1, coalesce(p_limit, 1)) then
        raise exception '%', coalesce(p_message, 'You are posting too fast. Wait a few minutes and try again.')
            using errcode = 'PT429';
    end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Reader profiles (private by default)
-- ---------------------------------------------------------------------------

create table if not exists pagefold_reader_profiles (
    user_id text primary key references pagefold_users (id) on delete cascade,
    slug text not null unique,
    display_name text not null default '',
    bio text not null default '',
    is_public boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table pagefold_reader_profiles enable row level security;
alter table pagefold_reader_profiles force row level security;
drop policy if exists pagefold_reader_profiles_owner on pagefold_reader_profiles;
create policy pagefold_reader_profiles_owner on pagefold_reader_profiles
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

create or replace function pagefold_reader_profile_save(
    p_display_name text,
    p_bio text,
    p_slug text,
    p_public boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    name text := trim(coalesce(p_display_name, ''));
    about text := trim(coalesce(p_bio, ''));
    wanted text := pagefold_slugify(coalesce(nullif(trim(p_slug), ''), name), 'reader');
    candidate text;
    taken boolean;
    n integer := 1;
    existing pagefold_reader_profiles%rowtype;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if length(name) > 80 then
        raise exception 'A display name can be at most 80 characters.' using errcode = '22023';
    end if;
    if length(about) > 500 then
        raise exception 'A bio can be at most 500 characters.' using errcode = '22023';
    end if;
    select * into existing from pagefold_reader_profiles where user_id = caller;
    if existing.user_id is null and name = '' then
        select coalesce(nullif(trim(u.display_name), ''), split_part(coalesce(u.email, ''), '@', 1), '') into name
        from pagefold_users u where u.id = caller;
        name := left(coalesce(nullif(name, ''), 'A Lumcroft reader'), 80);
    end if;
    if existing.user_id is not null and trim(coalesce(p_slug, '')) <> '' and pagefold_slugify(p_slug, 'reader') <> existing.slug then
        if pagefold_author_slug_reserved(wanted) then
            raise exception 'That reader address is reserved.' using errcode = '22023';
        end if;
        if exists (select 1 from pagefold_reader_profiles where slug = wanted and user_id <> caller) then
            raise exception 'That reader address is already taken.' using errcode = '23505';
        end if;
        candidate := wanted;
    elsif existing.user_id is null then
        if pagefold_author_slug_reserved(wanted) then
            wanted := 'reader-' || wanted;
        end if;
        candidate := wanted;
        loop
            select exists (select 1 from pagefold_reader_profiles where slug = candidate) into taken;
            exit when not taken;
            n := n + 1;
            candidate := wanted || '-' || n::text;
        end loop;
    else
        candidate := existing.slug;
    end if;
    insert into pagefold_reader_profiles (user_id, slug, display_name, bio, is_public)
    values (caller, candidate, name, about, coalesce(p_public, false))
    on conflict (user_id) do update
        set slug = excluded.slug,
            display_name = excluded.display_name,
            bio = excluded.bio,
            is_public = excluded.is_public,
            updated_at = now();
    return (
        select jsonb_build_object(
            'user_id', rp.user_id, 'slug', rp.slug, 'display_name', rp.display_name,
            'bio', rp.bio, 'is_public', rp.is_public,
            'share_url', case when rp.is_public then '/community.html?reader=' || rp.slug else null end
        )
        from pagefold_reader_profiles rp where rp.user_id = caller
    );
end
$$;

create or replace function pagefold_reader_profile_mine() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    profile jsonb;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select jsonb_build_object(
        'user_id', rp.user_id, 'slug', rp.slug, 'display_name', rp.display_name,
        'bio', rp.bio, 'is_public', rp.is_public,
        'share_url', case when rp.is_public then '/community.html?reader=' || rp.slug else null end
    ) into profile
    from pagefold_reader_profiles rp where rp.user_id = caller;
    return coalesce(profile, jsonb_build_object(
        'user_id', caller, 'slug', null, 'display_name', '', 'bio', '',
        'is_public', false, 'share_url', null
    ));
end
$$;

create or replace function pagefold_reader_profile_public(p_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    profile pagefold_reader_profiles%rowtype;
    lists jsonb;
    clubs jsonb;
begin
    select * into profile from pagefold_reader_profiles where slug = lower(trim(coalesce(p_slug, '')));
    if profile.user_id is null then
        return null;
    end if;
    if not profile.is_public and caller is distinct from profile.user_id and not pagefold_is_admin() then
        return null;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
        'slug', l.slug, 'title', l.title, 'description', l.description,
        'is_public', l.is_public, 'items_count', (select count(*)::int from pagefold_reading_list_items i where i.list_id = l.id)
    ) order by l.updated_at desc), '[]'::jsonb) into lists
    from pagefold_reading_lists l
    where l.owner_id = profile.user_id and l.is_public;

    select coalesce(jsonb_agg(jsonb_build_object(
        'slug', c.slug, 'name', c.name, 'description', c.description,
        'is_public', c.is_public, 'role', m.role,
        'members_count', (select count(*)::int from pagefold_book_club_members cm where cm.club_id = c.id)
    ) order by c.updated_at desc), '[]'::jsonb) into clubs
    from pagefold_book_club_members m
    join pagefold_book_clubs c on c.id = m.club_id
    where m.user_id = profile.user_id and c.is_public;

    return jsonb_build_object(
        'user_id', profile.user_id, 'slug', profile.slug, 'display_name', profile.display_name,
        'bio', profile.bio, 'is_public', profile.is_public,
        'lists', lists, 'clubs', clubs
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Follows of authors
-- ---------------------------------------------------------------------------

create table if not exists pagefold_follows (
    follower_id text not null references pagefold_users (id) on delete cascade,
    author_id text not null references pagefold_author_profiles (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (follower_id, author_id)
);

create index if not exists pagefold_follows_author on pagefold_follows (author_id);

alter table pagefold_follows enable row level security;
alter table pagefold_follows force row level security;
drop policy if exists pagefold_follows_owner on pagefold_follows;
create policy pagefold_follows_owner on pagefold_follows
    for all using (follower_id = auth.user_id() or pagefold_is_admin())
    with check (follower_id = auth.user_id() or pagefold_is_admin());

create or replace function pagefold_follow_state(p_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    author pagefold_author_profiles%rowtype;
begin
    select * into author from pagefold_author_profiles
    where slug = lower(trim(coalesce(p_slug, ''))) and status = 'active';
    if author.id is null then
        raise exception 'No such author.' using errcode = 'P0002';
    end if;
    return jsonb_build_object(
        'author_slug', author.slug,
        'followers', (select count(*)::int from pagefold_follows where author_id = author.id),
        'following', case when caller is null then false else exists (
            select 1 from pagefold_follows where follower_id = caller and author_id = author.id
        ) end,
        'is_owner', coalesce(caller = author.user_id, false)
    );
end
$$;

create or replace function pagefold_follow_set(p_slug text, p_follow boolean) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    author pagefold_author_profiles%rowtype;
    now_following boolean;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into author from pagefold_author_profiles
    where slug = lower(trim(coalesce(p_slug, ''))) and status = 'active';
    if author.id is null then
        raise exception 'No such author.' using errcode = 'P0002';
    end if;
    if author.user_id = caller then
        raise exception 'You cannot follow yourself.' using errcode = '22023';
    end if;
    if coalesce(p_follow, true) then
        insert into pagefold_follows (follower_id, author_id)
        values (caller, author.id)
        on conflict (follower_id, author_id) do nothing;
        now_following := true;
    else
        delete from pagefold_follows where follower_id = caller and author_id = author.id;
        now_following := false;
    end if;
    return jsonb_build_object(
        'author_slug', author.slug,
        'following', now_following,
        'followers', (select count(*)::int from pagefold_follows where author_id = author.id)
    );
end
$$;

create or replace function pagefold_follow_list() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'slug', a.slug, 'display_name', a.display_name,
            'followed_at', f.created_at
        ) order by f.created_at desc)
        from pagefold_follows f
        join pagefold_author_profiles a on a.id = f.author_id and a.status = 'active'
        where f.follower_id = caller
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Reading lists (private by default, public only when the owner says so)
-- ---------------------------------------------------------------------------

create table if not exists pagefold_reading_lists (
    id text primary key,
    owner_id text not null references pagefold_users (id) on delete cascade,
    slug text not null unique,
    title text not null default '',
    description text not null default '',
    is_public boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_reading_lists_owner on pagefold_reading_lists (owner_id, updated_at desc);

alter table pagefold_reading_lists enable row level security;
alter table pagefold_reading_lists force row level security;
drop policy if exists pagefold_reading_lists_owner on pagefold_reading_lists;
create policy pagefold_reading_lists_owner on pagefold_reading_lists
    for all using (owner_id = auth.user_id() or pagefold_is_admin())
    with check (owner_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_reading_list_items (
    list_id text not null references pagefold_reading_lists (id) on delete cascade,
    publisher_book_id text not null references pagefold_publisher_books (id) on delete cascade,
    note text not null default '',
    added_at timestamptz not null default now(),
    primary key (list_id, publisher_book_id)
);

create index if not exists pagefold_reading_list_items_book on pagefold_reading_list_items (publisher_book_id);

alter table pagefold_reading_list_items enable row level security;
alter table pagefold_reading_list_items force row level security;
drop policy if exists pagefold_reading_list_items_owner on pagefold_reading_list_items;
create policy pagefold_reading_list_items_owner on pagefold_reading_list_items
    for all using (
        pagefold_is_admin() or exists (
            select 1 from pagefold_reading_lists l
            where l.id = list_id and l.owner_id = auth.user_id()
        )
    )
    with check (
        pagefold_is_admin() or exists (
            select 1 from pagefold_reading_lists l
            where l.id = list_id and l.owner_id = auth.user_id()
        )
    );

create or replace function pagefold_reading_list_json(p_list pagefold_reading_lists, p_owner_view boolean) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'id', p_list.id, 'slug', p_list.slug, 'title', p_list.title,
        'description', p_list.description, 'is_public', p_list.is_public,
        'items_count', (select count(*)::int from pagefold_reading_list_items i where i.list_id = p_list.id),
        'share_url', case when p_list.is_public then '/community.html?list=' || p_list.slug else null end,
        'created_at', p_list.created_at, 'updated_at', p_list.updated_at
    ) || case when p_owner_view then jsonb_build_object('owner_id', p_list.owner_id) else '{}'::jsonb end
$$;

create or replace function pagefold_reading_list_save(
    p_id text,
    p_title text,
    p_description text,
    p_public boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_title text := trim(coalesce(p_title, ''));
    v_about text := trim(coalesce(p_description, ''));
    existing pagefold_reading_lists%rowtype;
    base text;
    candidate text;
    taken boolean;
    n integer := 1;
    new_id text;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if v_title = '' then
        raise exception 'Give the list a title.' using errcode = '22023';
    end if;
    if length(v_title) > 120 then
        raise exception 'A list title can be at most 120 characters.' using errcode = '22023';
    end if;
    if length(v_about) > 500 then
        raise exception 'A list description can be at most 500 characters.' using errcode = '22023';
    end if;
    if coalesce(trim(p_id), '') = '' then
        new_id := 'rl_' || left(md5(caller || clock_timestamp()::text || random()::text), 20);
        base := pagefold_slugify(v_title, 'list');
        candidate := base;
        loop
            select exists (select 1 from pagefold_reading_lists where slug = candidate) into taken;
            exit when not taken;
            n := n + 1;
            candidate := base || '-' || n::text;
        end loop;
        insert into pagefold_reading_lists (id, owner_id, slug, title, description, is_public)
        values (new_id, caller, candidate, v_title, v_about, coalesce(p_public, false));
        select * into existing from pagefold_reading_lists where id = new_id;
    else
        select * into existing from pagefold_reading_lists where id = p_id and owner_id = caller;
        if existing.id is null then
            raise exception 'No such reading list.' using errcode = 'P0002';
        end if;
        update pagefold_reading_lists
        set title = v_title, description = v_about,
            is_public = coalesce(p_public, is_public), updated_at = now()
        where id = existing.id
        returning * into existing;
    end if;
    return pagefold_reading_list_json(existing, true);
end
$$;

create or replace function pagefold_reading_list_item(
    p_list text,
    p_book text,
    p_add boolean,
    p_note text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    owned boolean;
    book_title text;
    list_count integer;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select exists (
        select 1 from pagefold_reading_lists where id = p_list and owner_id = caller
    ) into owned;
    if not owned then
        raise exception 'No such reading list.' using errcode = 'P0002';
    end if;
    if coalesce(p_add, true) then
        select b.title into book_title from pagefold_publisher_books b
        where b.id = p_book and b.status = 'approved';
        if book_title is null then
            raise exception 'That book is not in the store.' using errcode = 'P0002';
        end if;
        select count(*) into list_count from pagefold_reading_list_items where list_id = p_list;
        if list_count >= 200 and not exists (
            select 1 from pagefold_reading_list_items where list_id = p_list and publisher_book_id = p_book
        ) then
            raise exception 'A reading list can hold at most 200 books.' using errcode = 'P0001';
        end if;
        insert into pagefold_reading_list_items (list_id, publisher_book_id, note)
        values (p_list, p_book, left(trim(coalesce(p_note, '')), 300))
        on conflict (list_id, publisher_book_id) do update set note = excluded.note;
    else
        delete from pagefold_reading_list_items where list_id = p_list and publisher_book_id = p_book;
    end if;
    update pagefold_reading_lists set updated_at = now() where id = p_list;
    return jsonb_build_object(
        'list_id', p_list,
        'book_id', p_book,
        'added', coalesce(p_add, true) and exists (
            select 1 from pagefold_reading_list_items where list_id = p_list and publisher_book_id = p_book
        ),
        'items_count', (select count(*)::int from pagefold_reading_list_items where list_id = p_list)
    );
end
$$;

create or replace function pagefold_reading_lists_mine() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(pagefold_reading_list_json(l, true) order by l.updated_at desc)
        from pagefold_reading_lists l where l.owner_id = caller
    ), '[]'::jsonb);
end
$$;

create or replace function pagefold_reading_list_shared(p_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    found pagefold_reading_lists%rowtype;
    owner_name text;
    items jsonb;
begin
    select * into found from pagefold_reading_lists where slug = lower(trim(coalesce(p_slug, '')));
    if found.id is null then
        return null;
    end if;
    if not found.is_public and caller is distinct from found.owner_id and not pagefold_is_admin() then
        return null;
    end if;
    select coalesce(
        (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp where rp.user_id = found.owner_id and rp.is_public),
        'A Lumcroft reader'
    ) into owner_name;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id, 'title', b.title, 'author', b.author, 'cover_url', b.cover_data,
        'format', b.format, 'is_free', coalesce((pagefold_book_price_current(b.id) ->> 'current_price_pence')::int, b.price_pence) = 0,
        'price_pence', coalesce((pagefold_book_price_current(b.id) ->> 'current_price_pence')::int, b.price_pence),
        'work_slug', (select w.slug from pagefold_works w where w.id = b.work_id),
        'note', i.note, 'added_at', i.added_at
    ) order by i.added_at desc), '[]'::jsonb) into items
    from pagefold_reading_list_items i
    join pagefold_publisher_books b on b.id = i.publisher_book_id and b.status = 'approved'
    where i.list_id = found.id;
    return jsonb_build_object(
        'slug', found.slug, 'title', found.title, 'description', found.description,
        'is_public', found.is_public, 'owner_name', owner_name,
        'is_owner', coalesce(caller = found.owner_id, false),
        'items', items
    );
end
$$;

create or replace function pagefold_reading_list_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    delete from pagefold_reading_lists where id = p_id and owner_id = caller;
    if not found then
        raise exception 'No such reading list.' using errcode = 'P0002';
    end if;
    return jsonb_build_object('removed', true, 'id', p_id);
end
$$;

-- ---------------------------------------------------------------------------
-- Book clubs (private by default with a join code; public only by choice)
-- ---------------------------------------------------------------------------

create table if not exists pagefold_book_clubs (
    id text primary key,
    owner_id text not null references pagefold_users (id) on delete cascade,
    slug text not null unique,
    name text not null default '',
    description text not null default '',
    current_book_id text references pagefold_publisher_books (id) on delete set null,
    is_public boolean not null default false,
    join_code text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_book_clubs_owner on pagefold_book_clubs (owner_id, updated_at desc);

alter table pagefold_book_clubs enable row level security;
alter table pagefold_book_clubs force row level security;
drop policy if exists pagefold_book_clubs_owner on pagefold_book_clubs;
create policy pagefold_book_clubs_owner on pagefold_book_clubs
    for all using (owner_id = auth.user_id() or pagefold_is_admin())
    with check (owner_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_book_club_members (
    club_id text not null references pagefold_book_clubs (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    role text not null default 'member' check (role in ('owner', 'member')),
    joined_at timestamptz not null default now(),
    primary key (club_id, user_id)
);

create index if not exists pagefold_book_club_members_user on pagefold_book_club_members (user_id);

alter table pagefold_book_club_members enable row level security;
alter table pagefold_book_club_members force row level security;
drop policy if exists pagefold_book_club_members_reader on pagefold_book_club_members;
create policy pagefold_book_club_members_reader on pagefold_book_club_members
    for all using (
        user_id = auth.user_id() or pagefold_is_admin() or exists (
            select 1 from pagefold_book_clubs c where c.id = club_id and c.owner_id = auth.user_id()
        )
    )
    with check (
        user_id = auth.user_id() or pagefold_is_admin() or exists (
            select 1 from pagefold_book_clubs c where c.id = club_id and c.owner_id = auth.user_id()
        )
    );

create or replace function pagefold_book_club_json(p_club pagefold_book_clubs, p_viewer text, p_include_code boolean) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'id', p_club.id, 'slug', p_club.slug, 'name', p_club.name,
        'description', p_club.description, 'is_public', p_club.is_public,
        'is_owner', coalesce(p_viewer = p_club.owner_id, false),
        'is_member', case when p_viewer is null then false else exists (
            select 1 from pagefold_book_club_members m where m.club_id = p_club.id and m.user_id = p_viewer
        ) end,
        'members_count', (select count(*)::int from pagefold_book_club_members m where m.club_id = p_club.id),
        'join_code', case when p_include_code then p_club.join_code else null end,
        'share_url', '/community.html?club=' || p_club.slug,
        'current_book', (
            select jsonb_build_object(
                'id', b.id, 'title', b.title, 'author', b.author, 'cover_url', b.cover_data,
                'format', b.format,
                'price_pence', coalesce((pagefold_book_price_current(b.id) ->> 'current_price_pence')::int, b.price_pence),
                'is_free', coalesce((pagefold_book_price_current(b.id) ->> 'current_price_pence')::int, b.price_pence) = 0,
                'work_slug', (select w.slug from pagefold_works w where w.id = b.work_id)
            )
            from pagefold_publisher_books b
            where b.id = p_club.current_book_id and b.status = 'approved'
        ),
        'created_at', p_club.created_at, 'updated_at', p_club.updated_at
    )
$$;

create or replace function pagefold_book_club_save(
    p_id text,
    p_name text,
    p_description text,
    p_public boolean,
    p_current_book text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_name text := trim(coalesce(p_name, ''));
    v_about text := trim(coalesce(p_description, ''));
    book text := nullif(trim(coalesce(p_current_book, '')), '');
    existing pagefold_book_clubs%rowtype;
    base text;
    candidate text;
    taken boolean;
    n integer := 1;
    new_id text;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if v_name = '' then
        raise exception 'Give the club a name.' using errcode = '22023';
    end if;
    if length(v_name) > 120 then
        raise exception 'A club name can be at most 120 characters.' using errcode = '22023';
    end if;
    if length(v_about) > 1000 then
        raise exception 'A club description can be at most 1000 characters.' using errcode = '22023';
    end if;
    if book is not null and not exists (
        select 1 from pagefold_publisher_books where id = book and status = 'approved'
    ) then
        raise exception 'That current book is not in the store.' using errcode = 'P0002';
    end if;
    if coalesce(trim(p_id), '') = '' then
        new_id := 'bc_' || left(md5(caller || clock_timestamp()::text || random()::text), 20);
        base := pagefold_slugify(v_name, 'club');
        candidate := base;
        loop
            select exists (select 1 from pagefold_book_clubs where slug = candidate) into taken;
            exit when not taken;
            n := n + 1;
            candidate := base || '-' || n::text;
        end loop;
        insert into pagefold_book_clubs (id, owner_id, slug, name, description, current_book_id, is_public, join_code)
        values (new_id, caller, candidate, v_name, v_about, book, coalesce(p_public, false),
                upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)));
        insert into pagefold_book_club_members (club_id, user_id, role)
        values (new_id, caller, 'owner')
        on conflict (club_id, user_id) do nothing;
        select * into existing from pagefold_book_clubs where id = new_id;
    else
        select * into existing from pagefold_book_clubs where id = p_id and owner_id = caller;
        if existing.id is null then
            raise exception 'No such book club.' using errcode = 'P0002';
        end if;
        update pagefold_book_clubs
        set name = v_name, description = v_about,
            current_book_id = coalesce(book, current_book_id),
            is_public = coalesce(p_public, is_public), updated_at = now()
        where id = existing.id
        returning * into existing;
    end if;
    return pagefold_book_club_json(existing, caller, true);
end
$$;

create or replace function pagefold_book_club_get(p_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    club pagefold_book_clubs%rowtype;
    is_member boolean;
    allowed boolean;
    members jsonb;
begin
    select * into club from pagefold_book_clubs where slug = lower(trim(coalesce(p_slug, '')));
    if club.id is null then
        return null;
    end if;
    is_member := caller is not null and exists (
        select 1 from pagefold_book_club_members where club_id = club.id and user_id = caller
    );
    allowed := coalesce(club.is_public, false) or coalesce(is_member, false)
        or coalesce(caller = club.owner_id, false) or pagefold_is_admin();
    if not allowed then
        return null;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', m.user_id, 'role', m.role, 'joined_at', m.joined_at,
        'display_name', coalesce(
            (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp where rp.user_id = m.user_id and rp.is_public),
            'A Lumcroft reader'
        )
    ) order by case when m.role = 'owner' then 0 else 1 end, m.joined_at), '[]'::jsonb) into members
    from pagefold_book_club_members m where m.club_id = club.id;
    return pagefold_book_club_json(club, caller, allowed and (is_member or caller = club.owner_id or pagefold_is_admin()))
        || jsonb_build_object('members', members);
end
$$;

create or replace function pagefold_book_club_join(p_slug text, p_code text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    club pagefold_book_clubs%rowtype;
    members integer;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into club from pagefold_book_clubs where slug = lower(trim(coalesce(p_slug, '')));
    if club.id is null then
        raise exception 'No such book club.' using errcode = 'P0002';
    end if;
    if exists (select 1 from pagefold_book_club_members where club_id = club.id and user_id = caller) then
        return pagefold_book_club_json(club, caller, true);
    end if;
    if not club.is_public and upper(trim(coalesce(p_code, ''))) <> upper(club.join_code) then
        raise exception 'This club is private. Ask the owner for the join code.' using errcode = '42501';
    end if;
    select count(*) into members from pagefold_book_club_members where club_id = club.id;
    if members >= 200 then
        raise exception 'This club is full.' using errcode = 'P0001';
    end if;
    insert into pagefold_book_club_members (club_id, user_id, role)
    values (club.id, caller, 'member')
    on conflict (club_id, user_id) do nothing;
    perform pagefold_notification_add(
        club.owner_id, 'club_member', 'positive', 'New club member',
        'A reader joined your club ' || club.name || '.', '/community.html?club=' || club.slug
    );
    return pagefold_book_club_json(club, caller, true);
end
$$;

create or replace function pagefold_book_club_leave(p_slug text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    club pagefold_book_clubs%rowtype;
    removed integer;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into club from pagefold_book_clubs where slug = lower(trim(coalesce(p_slug, '')));
    if club.id is null then
        raise exception 'No such book club.' using errcode = 'P0002';
    end if;
    if club.owner_id = caller then
        raise exception 'The owner cannot leave their own club.' using errcode = '22023';
    end if;
    delete from pagefold_book_club_members where club_id = club.id and user_id = caller;
    get diagnostics removed = row_count;
    return jsonb_build_object('left', removed > 0, 'slug', club.slug);
end
$$;

create or replace function pagefold_book_clubs_public(p_limit integer default 30) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    return coalesce((
        select jsonb_agg(pagefold_book_club_json(c, caller, false) order by c.updated_at desc)
        from (
            select * from pagefold_book_clubs where is_public order by updated_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100)
        ) c
    ), '[]'::jsonb);
end
$$;

create or replace function pagefold_book_clubs_mine() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    return coalesce((
        select jsonb_agg(pagefold_book_club_json(c, caller, true) order by c.updated_at desc)
        from pagefold_book_clubs c
        where exists (select 1 from pagefold_book_club_members m where m.club_id = c.id and m.user_id = caller)
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Reviews and ratings
-- ---------------------------------------------------------------------------

create table if not exists pagefold_reviews (
    id text primary key,
    book_id text not null references pagefold_publisher_books (id) on delete cascade,
    work_id text,
    reviewer_id text not null references pagefold_users (id) on delete cascade,
    rating integer not null check (rating between 1 and 5),
    body text not null default '',
    status text not null default 'visible' check (status in ('visible', 'hidden', 'removed')),
    author_reply text,
    author_reply_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (book_id, reviewer_id)
);

create index if not exists pagefold_reviews_book on pagefold_reviews (book_id, status, created_at desc);
create index if not exists pagefold_reviews_reviewer on pagefold_reviews (reviewer_id, created_at desc);

alter table pagefold_reviews enable row level security;
alter table pagefold_reviews force row level security;
drop policy if exists pagefold_reviews_owner on pagefold_reviews;
create policy pagefold_reviews_owner on pagefold_reviews
    for all using (reviewer_id = auth.user_id() or pagefold_is_admin())
    with check (reviewer_id = auth.user_id() or pagefold_is_admin());

-- The bought mark. True only for a live, unrevoked, non-simulated entitlement.
create or replace function pagefold_review_bought(p_user text, p_book text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists (
        select 1 from pagefold_entitlements e
        where e.user_id = p_user
          and e.publisher_book_id = p_book
          and e.environment = 'live'
          and e.revoked_at is null
          and e.source in ('purchase', 'gift', 'free_claim')
    )
$$;

create or replace function pagefold_review_save(p_book text, p_rating integer, p_body text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean text := trim(coalesce(p_body, ''));
    book pagefold_publisher_books%rowtype;
    existing pagefold_reviews%rowtype;
    new_id text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    perform pagefold_community_require_consent(caller);
    if p_rating is null or p_rating < 1 or p_rating > 5 then
        raise exception 'Give a star rating from 1 to 5.' using errcode = '22023';
    end if;
    if length(clean) < 20 then
        raise exception 'A review needs at least 20 characters.' using errcode = '22023';
    end if;
    if length(clean) > 2000 then
        raise exception 'A review can be at most 2000 characters.' using errcode = '22023';
    end if;
    select * into book from pagefold_publisher_books where id = p_book and status = 'approved';
    if book.id is null then
        raise exception 'That book is not in the store.' using errcode = 'P0002';
    end if;
    select * into existing from pagefold_reviews where book_id = book.id and reviewer_id = caller;
    if existing.id is null then
        perform pagefold_community_rate_hit(
            'review:' || caller, 3, 600,
            'You are posting reviews too fast. Wait a few minutes and try again.'
        );
        new_id := 'rv_' || left(md5(caller || p_book || clock_timestamp()::text || random()::text), 20);
        insert into pagefold_reviews (id, book_id, work_id, reviewer_id, rating, body)
        values (new_id, book.id, book.work_id, caller, p_rating, clean);
    else
        if existing.status = 'removed' then
            raise exception 'This review was removed by a moderator.' using errcode = 'P0001';
        end if;
        -- A hidden review stays hidden after an edit until a moderator restores it.
        update pagefold_reviews
        set rating = p_rating, body = clean, updated_at = now()
        where id = existing.id;
    end if;
    return (
        select jsonb_build_object(
            'id', r.id, 'book_id', r.book_id, 'rating', r.rating, 'body', r.body,
            'status', r.status, 'bought_it', pagefold_review_bought(r.reviewer_id, r.book_id),
            'author_reply', r.author_reply, 'author_reply_at', r.author_reply_at,
            'created_at', r.created_at, 'updated_at', r.updated_at
        )
        from pagefold_reviews r where r.book_id = book.id and r.reviewer_id = caller
    );
end
$$;

create or replace function pagefold_review_list(
    p_book text,
    p_limit integer default 20,
    p_offset integer default 0
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    book pagefold_publisher_books%rowtype;
    lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
    off integer := greatest(coalesce(p_offset, 0), 0);
    total integer;
    avg_rating double precision;
    reviews jsonb;
    mine jsonb;
    can_reply boolean;
begin
    select * into book from pagefold_publisher_books where id = p_book and status = 'approved';
    if book.id is null then
        return null;
    end if;
    can_reply := caller is not null and (caller = book.publisher_id or pagefold_is_admin());
    select count(*)::int, round(avg(r.rating)::numeric, 2)::double precision
    into total, avg_rating
    from pagefold_reviews r
    where r.book_id = book.id and r.status = 'visible' and (
        caller is null or not exists (
            select 1 from pagefold_community_blocks b
            where (b.blocker_id = caller and b.blocked_id = r.reviewer_id)
               or (b.blocker_id = r.reviewer_id and b.blocked_id = caller)
        )
    );
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'book_id', r.book_id, 'rating', r.rating, 'body', r.body,
        'reviewer_name', coalesce(
            (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp
             where rp.user_id = r.reviewer_id and rp.is_public),
            'A Lumcroft reader'
        ),
        'reviewer_is_me', coalesce(caller = r.reviewer_id, false),
        'bought_it', pagefold_review_bought(r.reviewer_id, r.book_id),
        'author_reply', r.author_reply, 'author_reply_at', r.author_reply_at,
        'can_reply', can_reply and r.author_reply is null,
        'can_comment', caller is not null,
        'created_at', r.created_at, 'updated_at', r.updated_at,
        'comments', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', cm.id, 'body', cm.body,
                'commenter_name', coalesce(
                    (select nullif(trim(rp2.display_name), '') from pagefold_reader_profiles rp2
                     where rp2.user_id = cm.user_id and rp2.is_public),
                    'A Lumcroft reader'
                ),
                'commenter_is_me', coalesce(caller = cm.user_id, false),
                'created_at', cm.created_at
            ) order by cm.created_at asc)
            from pagefold_review_comments cm
            where cm.review_id = r.id and cm.status = 'visible' and (
                caller is null or not exists (
                    select 1 from pagefold_community_blocks b
                    where (b.blocker_id = caller and b.blocked_id = cm.user_id)
                       or (b.blocker_id = cm.user_id and b.blocked_id = caller)
                )
            )
        ), '[]'::jsonb)
    ) order by r.created_at desc, r.id))
    into reviews
    from (
        select * from pagefold_reviews r
        where r.book_id = book.id and r.status = 'visible' and (
            caller is null or not exists (
                select 1 from pagefold_community_blocks b
                where (b.blocker_id = caller and b.blocked_id = r.reviewer_id)
                   or (b.blocker_id = r.reviewer_id and b.blocked_id = caller)
            )
        )
        order by r.created_at desc, r.id
        limit lim offset off
    ) r;

    if caller is not null then
        select jsonb_build_object(
            'id', r.id, 'book_id', r.book_id, 'rating', r.rating, 'body', r.body,
            'status', r.status, 'bought_it', pagefold_review_bought(r.reviewer_id, r.book_id),
            'author_reply', r.author_reply, 'author_reply_at', r.author_reply_at,
            'created_at', r.created_at, 'updated_at', r.updated_at
        ) into mine
        from pagefold_reviews r where r.book_id = book.id and r.reviewer_id = caller;
    end if;

    return jsonb_build_object(
        'book_id', book.id,
        'average_rating', coalesce(avg_rating, 0),
        'rating_count', coalesce(total, 0),
        'reviews', coalesce(reviews, '[]'::jsonb),
        'mine', mine
    );
end
$$;

-- Average rating and count of visible reviews for every book that has one.
-- The discovery routes merge this over the older shelf rating aggregate so a
-- book with no community reviews keeps its existing numbers.
create or replace function pagefold_community_rating_map() returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(jsonb_object_agg(t.book_id, jsonb_build_object(
        'average_rating', t.average_rating,
        'rating_count', t.rating_count
    )), '{}'::jsonb)
    from (
        select book_id,
               round(avg(rating)::numeric, 2)::double precision as average_rating,
               count(*)::int as rating_count
        from pagefold_reviews
        where status = 'visible'
        group by book_id
    ) t
$$;

create or replace function pagefold_review_reply(p_review text, p_body text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    review pagefold_reviews%rowtype;
    book pagefold_publisher_books%rowtype;
    clean text := trim(coalesce(p_body, ''));
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    perform pagefold_community_require_consent(caller);
    select * into review from pagefold_reviews where id = p_review for update;
    if review.id is null then
        raise exception 'No such review.' using errcode = 'P0002';
    end if;
    select * into book from pagefold_publisher_books where id = review.book_id;
    if book.publisher_id is distinct from caller and not pagefold_is_admin() then
        raise exception 'Only the author of this book can reply to its reviews.' using errcode = '42501';
    end if;
    if review.status <> 'visible' then
        raise exception 'This review is not visible.' using errcode = 'P0001';
    end if;
    if review.author_reply is not null then
        raise exception 'The author has already replied to this review.' using errcode = 'P0001';
    end if;
    if length(clean) < 2 then
        raise exception 'Write a short reply first.' using errcode = '22023';
    end if;
    if length(clean) > 1000 then
        raise exception 'A reply can be at most 1000 characters.' using errcode = '22023';
    end if;
    update pagefold_reviews
    set author_reply = clean, author_reply_at = now(), updated_at = now()
    where id = review.id;
    perform pagefold_notification_add(
        review.reviewer_id, 'review_reply', 'positive', 'The author replied to your review',
        'The author of "' || book.title || '" replied to your review.', '/books/' || coalesce(
            (select w.slug from pagefold_works w where w.id = book.work_id), ''
        )
    );
    return (
        select jsonb_build_object(
            'id', r.id, 'book_id', r.book_id,
            'author_reply', r.author_reply, 'author_reply_at', r.author_reply_at
        )
        from pagefold_reviews r where r.id = review.id
    );
end
$$;
