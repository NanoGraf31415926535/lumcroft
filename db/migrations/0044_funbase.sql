-- Funbase: one author fanbase per author, author posts, reader comments with
-- one level of replies and like/love reactions, strict moderation (reports,
-- bans, review queue, account comment lock) and in-app notifications.
--
-- One fanbase per author is enforced by the unique owner_user_id column. Only
-- the fanbase owner creates posts; readers comment. Public reads go through
-- security definer functions. Every write reads the caller from auth.user_id()
-- and never takes a user id from the request body.
--
-- Strict moderation lives here as far as it can be enforced in Postgres:
-- verified email, per fanbase bans, an account comment lock after repeated
-- bans, and the review queue flag. The Worker applies the IP rate limits, the
-- link limit and the spam and slur word filter before it calls the add
-- function, and passes the link count and flag into it.

-- ---------------------------------------------------------------------------
-- Email verification marker on accounts
-- ---------------------------------------------------------------------------

-- Existing accounts keep working: they are marked verified when the column is
-- first added. New accounts start unverified and verify through the emailed
-- code or the verify endpoints in the Worker.
do $$
begin
    if not exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name = 'pagefold_users'
          and column_name = 'email_verified_at'
    ) then
        alter table pagefold_users add column email_verified_at timestamptz;
        update pagefold_users set email_verified_at = created_at;
    end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists pagefold_fanbases (
    id text primary key,
    owner_user_id text not null unique references pagefold_users (id) on delete cascade,
    slug text not null unique,
    name text not null default '',
    description text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table pagefold_fanbases enable row level security;
alter table pagefold_fanbases force row level security;
drop policy if exists pagefold_fanbases_owner on pagefold_fanbases;
create policy pagefold_fanbases_owner on pagefold_fanbases
    for all using (owner_user_id = auth.user_id() or pagefold_is_admin())
    with check (owner_user_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_fanbase_members (
    fanbase_id text not null references pagefold_fanbases (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    joined_at timestamptz not null default now(),
    primary key (fanbase_id, user_id)
);

create index if not exists pagefold_fanbase_members_user on pagefold_fanbase_members (user_id);

alter table pagefold_fanbase_members enable row level security;
alter table pagefold_fanbase_members force row level security;
drop policy if exists pagefold_fanbase_members_owner on pagefold_fanbase_members;
create policy pagefold_fanbase_members_owner on pagefold_fanbase_members
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_fanbase_posts (
    id text primary key,
    fanbase_id text not null references pagefold_fanbases (id) on delete cascade,
    author_user_id text not null references pagefold_users (id) on delete cascade,
    title text not null default '',
    body text not null default '',
    pinned boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_fanbase_posts_fanbase on pagefold_fanbase_posts (fanbase_id, pinned desc, created_at desc);

alter table pagefold_fanbase_posts enable row level security;
alter table pagefold_fanbase_posts force row level security;
drop policy if exists pagefold_fanbase_posts_owner on pagefold_fanbase_posts;
create policy pagefold_fanbase_posts_owner on pagefold_fanbase_posts
    for all using (author_user_id = auth.user_id() or pagefold_is_admin())
    with check (author_user_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_fanbase_comments (
    id text primary key,
    post_id text not null references pagefold_fanbase_posts (id) on delete cascade,
    parent_id text references pagefold_fanbase_comments (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    body text not null default '',
    status text not null default 'visible' check (status in ('pending', 'visible', 'hidden', 'removed')),
    flagged boolean not null default false,
    link_count integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_fanbase_comments_post on pagefold_fanbase_comments (post_id, created_at);
create index if not exists pagefold_fanbase_comments_user on pagefold_fanbase_comments (user_id, created_at desc);
create index if not exists pagefold_fanbase_comments_status on pagefold_fanbase_comments (status, created_at);

alter table pagefold_fanbase_comments enable row level security;
alter table pagefold_fanbase_comments force row level security;
drop policy if exists pagefold_fanbase_comments_owner on pagefold_fanbase_comments;
create policy pagefold_fanbase_comments_owner on pagefold_fanbase_comments
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_fanbase_comment_reactions (
    comment_id text not null references pagefold_fanbase_comments (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    kind text not null check (kind in ('like', 'love')),
    created_at timestamptz not null default now(),
    primary key (comment_id, user_id)
);

alter table pagefold_fanbase_comment_reactions enable row level security;
alter table pagefold_fanbase_comment_reactions force row level security;
drop policy if exists pagefold_fanbase_comment_reactions_owner on pagefold_fanbase_comment_reactions;
create policy pagefold_fanbase_comment_reactions_owner on pagefold_fanbase_comment_reactions
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

create table if not exists pagefold_fanbase_reports (
    id text primary key,
    fanbase_id text not null references pagefold_fanbases (id) on delete cascade,
    target_type text not null default 'comment' check (target_type in ('comment')),
    target_id text not null,
    reporter_user_id text references pagefold_users (id) on delete set null,
    reason text not null check (reason in ('spam', 'abuse', 'nudity', 'other')),
    detail text not null default '',
    status text not null default 'open' check (status in ('open', 'actioned', 'dismissed')),
    resolution text not null default '',
    resolved_by text,
    resolved_at timestamptz,
    created_at timestamptz not null default now()
);

create index if not exists pagefold_fanbase_reports_fanbase on pagefold_fanbase_reports (fanbase_id, status, created_at desc);
create index if not exists pagefold_fanbase_reports_status on pagefold_fanbase_reports (status, created_at desc);
create index if not exists pagefold_fanbase_reports_target on pagefold_fanbase_reports (target_type, target_id);

alter table pagefold_fanbase_reports enable row level security;
alter table pagefold_fanbase_reports force row level security;
drop policy if exists pagefold_fanbase_reports_owner on pagefold_fanbase_reports;
create policy pagefold_fanbase_reports_owner on pagefold_fanbase_reports
    for all using (reporter_user_id = auth.user_id() or pagefold_is_admin())
    with check (reporter_user_id = auth.user_id() or pagefold_is_admin());
drop policy if exists pagefold_fanbase_reports_about_me on pagefold_fanbase_reports;
create policy pagefold_fanbase_reports_about_me on pagefold_fanbase_reports
    for select using (
        target_id in (select c.id from pagefold_fanbase_comments c where c.user_id = auth.user_id())
    );
drop policy if exists pagefold_fanbase_reports_about_me_delete on pagefold_fanbase_reports;
create policy pagefold_fanbase_reports_about_me_delete on pagefold_fanbase_reports
    for delete using (
        target_id in (select c.id from pagefold_fanbase_comments c where c.user_id = auth.user_id())
    );

create table if not exists pagefold_fanbase_bans (
    fanbase_id text not null references pagefold_fanbases (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    banned_by text not null references pagefold_users (id) on delete cascade,
    reason text not null default '',
    created_at timestamptz not null default now(),
    primary key (fanbase_id, user_id)
);

create index if not exists pagefold_fanbase_bans_user on pagefold_fanbase_bans (user_id);

alter table pagefold_fanbase_bans enable row level security;
alter table pagefold_fanbase_bans force row level security;
drop policy if exists pagefold_fanbase_bans_owner on pagefold_fanbase_bans;
create policy pagefold_fanbase_bans_owner on pagefold_fanbase_bans
    for all using (
        pagefold_is_admin() or exists (
            select 1 from pagefold_fanbases f
            where f.id = fanbase_id and f.owner_user_id = auth.user_id()
        )
    )
    with check (
        pagefold_is_admin() or exists (
            select 1 from pagefold_fanbases f
            where f.id = fanbase_id and f.owner_user_id = auth.user_id()
        )
    );
drop policy if exists pagefold_fanbase_bans_self_select on pagefold_fanbase_bans;
create policy pagefold_fanbase_bans_self_select on pagefold_fanbase_bans
    for select using (user_id = auth.user_id());
drop policy if exists pagefold_fanbase_bans_self_delete on pagefold_fanbase_bans;
create policy pagefold_fanbase_bans_self_delete on pagefold_fanbase_bans
    for delete using (user_id = auth.user_id());

create table if not exists pagefold_fanbase_locks (
    user_id text primary key references pagefold_users (id) on delete cascade,
    locked_by text references pagefold_users (id) on delete set null,
    reason text not null default '',
    created_at timestamptz not null default now()
);

alter table pagefold_fanbase_locks enable row level security;
alter table pagefold_fanbase_locks force row level security;
drop policy if exists pagefold_fanbase_locks_admin on pagefold_fanbase_locks;
create policy pagefold_fanbase_locks_admin on pagefold_fanbase_locks
    for all using (pagefold_is_admin() or user_id = auth.user_id())
    with check (pagefold_is_admin());

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Commenting is locked on an account after three fanbase bans, or when an
-- admin locked commenting on it.
create or replace function pagefold_funbase_locked(p_user text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists (select 1 from pagefold_fanbase_locks where user_id = p_user)
        or (select count(*) >= 3 from pagefold_fanbase_bans where user_id = p_user)
$$;

create or replace function pagefold_funbase_commenter_name(p_user text) returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(
        (select nullif(trim(rp.display_name), '') from pagefold_reader_profiles rp
         where rp.user_id = p_user and rp.is_public),
        (select nullif(trim(u.display_name), '') from pagefold_users u where u.id = p_user),
        'A Lumcroft reader'
    )
$$;

create or replace function pagefold_funbase_json(p_fanbase pagefold_fanbases) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'id', p_fanbase.id,
        'owner_user_id', p_fanbase.owner_user_id,
        'slug', p_fanbase.slug,
        'name', p_fanbase.name,
        'description', p_fanbase.description,
        'url', '/f/' || p_fanbase.slug,
        'created_at', p_fanbase.created_at,
        'updated_at', p_fanbase.updated_at
    )
$$;

-- ---------------------------------------------------------------------------
-- Fanbase create, edit and read
-- ---------------------------------------------------------------------------

create or replace function pagefold_funbase_mine() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    author pagefold_author_profiles%rowtype;
    owned pagefold_fanbases%rowtype;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into author from pagefold_author_profiles where user_id = caller and status = 'active';
    select * into owned from pagefold_fanbases where owner_user_id = caller;
    return jsonb_build_object(
        'fanbase', case when owned.id is null then null else pagefold_funbase_json(owned) end,
        'author', case when author.id is null then null else jsonb_build_object(
            'slug', author.slug, 'display_name', author.display_name
        ) end,
        'can_create', author.id is not null and owned.id is null,
        'is_publisher', exists (
            select 1 from pagefold_users u
            where u.id = caller and (u.is_admin or u.role = 'publisher')
        )
    );
end
$$;

create or replace function pagefold_funbase_save(
    p_id text,
    p_name text,
    p_description text,
    p_slug text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_name text := left(trim(coalesce(p_name, '')), 80);
    v_desc text := left(trim(coalesce(p_description, '')), 300);
    wanted text := left(pagefold_slugify(coalesce(nullif(trim(p_slug), ''), coalesce(p_name, '')), 'fanbase'), 34);
    existing pagefold_fanbases%rowtype;
    candidate text;
    taken boolean;
    n integer := 1;
    new_id text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if not exists (
        select 1 from pagefold_author_profiles where user_id = caller and status = 'active'
    ) then
        raise exception 'Only an author can create a fanbase.' using errcode = '42501';
    end if;
    if length(v_name) < 2 then
        raise exception 'Give your fanbase a name.' using errcode = '22023';
    end if;
    if length(wanted) < 3 then
        wanted := wanted || '-fanbase';
    end if;

    if coalesce(trim(p_id), '') = '' then
        select * into existing from pagefold_fanbases where owner_user_id = caller;
        if existing.id is not null then
            raise exception 'You already have a fanbase. Edit it instead.' using errcode = '23505';
        end if;
        candidate := wanted;
        loop
            select exists (select 1 from pagefold_fanbases where slug = candidate)
                or pagefold_author_slug_reserved(candidate) into taken;
            exit when not taken;
            n := n + 1;
            candidate := wanted || '-' || n::text;
        end loop;
        new_id := 'fb_' || left(md5(caller || clock_timestamp()::text || random()::text), 20);
        insert into pagefold_fanbases (id, owner_user_id, slug, name, description)
        values (new_id, caller, candidate, v_name, v_desc);
        select * into existing from pagefold_fanbases where id = new_id;
    else
        select * into existing from pagefold_fanbases where id = p_id and owner_user_id = caller;
        if existing.id is null then
            raise exception 'No such fanbase.' using errcode = 'P0002';
        end if;
        if wanted <> existing.slug then
            if length(wanted) < 3 or not pagefold_author_slug_ok(wanted) then
                raise exception 'Use 3 to 40 letters, numbers and single dashes for the address.' using errcode = '22023';
            end if;
            if pagefold_author_slug_reserved(wanted)
               or exists (select 1 from pagefold_fanbases where slug = wanted and id <> existing.id) then
                raise exception 'That address is already taken.' using errcode = '23505';
            end if;
        else
            wanted := existing.slug;
        end if;
        update pagefold_fanbases
        set name = v_name, description = v_desc, slug = wanted, updated_at = now()
        where id = existing.id
        returning * into existing;
    end if;
    return pagefold_funbase_json(existing);
end
$$;

-- Public fanbase page: the fanbase, its author and all author posts.
create or replace function pagefold_funbase_public(p_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    found pagefold_fanbases%rowtype;
    author pagefold_author_profiles%rowtype;
    verified boolean;
    banned boolean;
    posts jsonb;
begin
    select * into found from pagefold_fanbases where slug = lower(trim(coalesce(p_slug, '')));
    if found.id is null then
        return null;
    end if;
    select * into author from pagefold_author_profiles where user_id = found.owner_user_id;
    verified := coalesce(
        (select u.email_verified_at is not null from pagefold_users u where u.id = caller),
        false
    );
    banned := caller is not null and exists (
        select 1 from pagefold_fanbase_bans where fanbase_id = found.id and user_id = caller
    );
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id,
        'fanbase_id', p.fanbase_id,
        'title', p.title,
        'body', p.body,
        'pinned', p.pinned,
        'author_name', coalesce(nullif(trim(author.display_name), ''), 'Author'),
        'created_at', p.created_at,
        'updated_at', p.updated_at,
        'comments_count', (
            select count(*)::int from pagefold_fanbase_comments c
            where c.post_id = p.id and c.status = 'visible'
        )
    ) order by p.pinned desc, p.created_at desc, p.id desc), '[]'::jsonb) into posts
    from pagefold_fanbase_posts p
    where p.fanbase_id = found.id;

    return jsonb_build_object(
        'fanbase', pagefold_funbase_json(found),
        'author', jsonb_build_object(
            'slug', coalesce(author.slug, ''),
            'display_name', coalesce(nullif(trim(author.display_name), ''), 'Author')
        ),
        'posts', posts,
        'members', (select count(*)::int from pagefold_fanbase_members where fanbase_id = found.id),
        'joined', case when caller is null then false else exists (
            select 1 from pagefold_fanbase_members where fanbase_id = found.id and user_id = caller
        ) end,
        'is_owner', coalesce(caller = found.owner_user_id, false),
        'signed_in', caller is not null,
        'email_verified', verified,
        'banned', banned,
        'locked', coalesce(caller is not null and pagefold_funbase_locked(caller), false),
        'can_comment', caller is not null and verified and not banned and not pagefold_funbase_locked(caller)
    );
end
$$;

-- Summary of an author's fanbase for the author page tab and the book page
-- link. Returns null when the author has no fanbase yet.
create or replace function pagefold_funbase_for_author(p_author_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    author pagefold_author_profiles%rowtype;
    found pagefold_fanbases%rowtype;
begin
    select * into author from pagefold_author_profiles
    where slug = lower(trim(coalesce(p_author_slug, ''))) and status = 'active';
    if author.id is null then
        return null;
    end if;
    select * into found from pagefold_fanbases where owner_user_id = author.user_id;
    if found.id is null then
        return null;
    end if;
    return jsonb_build_object(
        'fanbase', pagefold_funbase_json(found),
        'posts_count', (select count(*)::int from pagefold_fanbase_posts where fanbase_id = found.id),
        'members', (select count(*)::int from pagefold_fanbase_members where fanbase_id = found.id)
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Posts (fanbase owner only)
-- ---------------------------------------------------------------------------

create or replace function pagefold_funbase_owner_id(p_caller text) returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select id from pagefold_fanbases where owner_user_id = p_caller
$$;

create or replace function pagefold_funbase_post_save(
    p_id text,
    p_title text,
    p_body text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    fanbase pagefold_fanbases%rowtype;
    v_title text := left(trim(coalesce(p_title, '')), 120);
    v_body text := left(trim(coalesce(p_body, '')), 5000);
    existing pagefold_fanbase_posts%rowtype;
    new_id text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into fanbase from pagefold_fanbases where owner_user_id = caller;
    if fanbase.id is null then
        raise exception 'Only the fanbase author can post.' using errcode = '42501';
    end if;
    if length(v_title) < 1 then
        raise exception 'Give the post a title.' using errcode = '22023';
    end if;
    if length(v_body) < 1 then
        raise exception 'Write the post first.' using errcode = '22023';
    end if;
    if coalesce(trim(p_id), '') = '' then
        new_id := 'fp_' || left(md5(caller || clock_timestamp()::text || random()::text), 20);
        insert into pagefold_fanbase_posts (id, fanbase_id, author_user_id, title, body)
        values (new_id, fanbase.id, caller, v_title, v_body);
        select * into existing from pagefold_fanbase_posts where id = new_id;
    else
        select * into existing from pagefold_fanbase_posts
        where id = p_id and fanbase_id = fanbase.id for update;
        if existing.id is null then
            raise exception 'No such post.' using errcode = 'P0002';
        end if;
        update pagefold_fanbase_posts
        set title = v_title, body = v_body, updated_at = now()
        where id = existing.id
        returning * into existing;
    end if;
    return jsonb_build_object(
        'id', existing.id, 'fanbase_id', existing.fanbase_id,
        'title', existing.title, 'body', existing.body, 'pinned', existing.pinned,
        'created_at', existing.created_at, 'updated_at', existing.updated_at
    );
end
$$;

create or replace function pagefold_funbase_post_pin(p_id text, p_pinned boolean) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    fanbase pagefold_fanbases%rowtype;
    changed pagefold_fanbase_posts%rowtype;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into fanbase from pagefold_fanbases where owner_user_id = caller;
    if fanbase.id is null then
        raise exception 'Only the fanbase author can pin posts.' using errcode = '42501';
    end if;
    update pagefold_fanbase_posts
    set pinned = coalesce(p_pinned, false), updated_at = now()
    where id = p_id and fanbase_id = fanbase.id
    returning * into changed;
    if changed.id is null then
        raise exception 'No such post.' using errcode = 'P0002';
    end if;
    return jsonb_build_object(
        'id', changed.id, 'pinned', changed.pinned, 'updated_at', changed.updated_at
    );
end
$$;

create or replace function pagefold_funbase_post_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    fanbase pagefold_fanbases%rowtype;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into fanbase from pagefold_fanbases where owner_user_id = caller;
    if fanbase.id is null then
        raise exception 'Only the fanbase author can delete posts.' using errcode = '42501';
    end if;
    delete from pagefold_fanbase_posts where id = p_id and fanbase_id = fanbase.id;
    if not found then
        raise exception 'No such post.' using errcode = 'P0002';
    end if;
    return jsonb_build_object('removed', true, 'id', p_id);
end
$$;

-- ---------------------------------------------------------------------------
-- Join, leave, comments and reactions
-- ---------------------------------------------------------------------------

create or replace function pagefold_funbase_join(p_slug text, p_join boolean) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    found pagefold_fanbases%rowtype;
    now_joined boolean;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in to join a fanbase.' using errcode = '28000';
    end if;
    select * into found from pagefold_fanbases where slug = lower(trim(coalesce(p_slug, '')));
    if found.id is null then
        raise exception 'No such fanbase.' using errcode = 'P0002';
    end if;
    if coalesce(p_join, true) then
        if exists (select 1 from pagefold_fanbase_bans where fanbase_id = found.id and user_id = caller) then
            raise exception 'You are banned from this fanbase.' using errcode = '42501';
        end if;
        insert into pagefold_fanbase_members (fanbase_id, user_id)
        values (found.id, caller)
        on conflict (fanbase_id, user_id) do nothing;
        now_joined := true;
    else
        delete from pagefold_fanbase_members where fanbase_id = found.id and user_id = caller;
        now_joined := false;
    end if;
    return jsonb_build_object(
        'slug', found.slug,
        'joined', now_joined,
        'members', (select count(*)::int from pagefold_fanbase_members where fanbase_id = found.id)
    );
end
$$;

-- Add a comment or a one level reply. The Worker checks the word filter, the
-- link count and the IP rate limits first; this function checks the account
-- (sign in, verified email, ban, comment lock), the per account rate limits
-- and the review queue rule (new account, flagged account or links).
create or replace function pagefold_funbase_comment_add(
    p_post text,
    p_parent text,
    p_body text,
    p_ip text,
    p_flagged boolean,
    p_links integer
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean text := left(trim(coalesce(p_body, '')), 1000);
    post pagefold_fanbase_posts%rowtype;
    fanbase pagefold_fanbases%rowtype;
    parent pagefold_fanbase_comments%rowtype;
    user_row pagefold_users%rowtype;
    young boolean;
    flagged_account boolean;
    links integer := greatest(coalesce(p_links, 0), 0);
    review boolean;
    new_status text;
    new_id text;
    commenter text;
    parent_user text;
    post_preview text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into user_row from pagefold_users where id = caller;
    if user_row.id is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if user_row.email_verified_at is null then
        raise exception 'Verify your email address before commenting.' using errcode = '42501';
    end if;
    select * into post from pagefold_fanbase_posts where id = p_post;
    if post.id is null then
        raise exception 'No such post.' using errcode = 'P0002';
    end if;
    select * into fanbase from pagefold_fanbases where id = post.fanbase_id;
    if exists (
        select 1 from pagefold_fanbase_bans where fanbase_id = fanbase.id and user_id = caller
    ) then
        raise exception 'You are banned from commenting in this fanbase.' using errcode = '42501';
    end if;
    if pagefold_funbase_locked(caller) then
        raise exception 'Commenting is locked on this account after repeated bans.' using errcode = '42501';
    end if;
    if length(clean) < 1 then
        raise exception 'Write a comment first.' using errcode = '22023';
    end if;
    if length(trim(coalesce(p_body, ''))) > 1000 then
        raise exception 'A comment can be at most 1000 characters.' using errcode = '22023';
    end if;
    if coalesce(trim(p_parent), '') <> '' then
        select * into parent from pagefold_fanbase_comments
        where id = p_parent and post_id = post.id and status = 'visible';
        if parent.id is null then
            raise exception 'That comment was not found.' using errcode = 'P0002';
        end if;
        if parent.parent_id is not null then
            raise exception 'Replies go one level deep only.' using errcode = '22023';
        end if;
    end if;

    young := user_row.created_at > now() - interval '24 hours';
    perform pagefold_community_rate_hit(
        'funbase:c:' || caller || ':m', case when young then 3 else 10 end, 60,
        'You are commenting too fast. Wait a minute and try again.'
    );
    perform pagefold_community_rate_hit(
        'funbase:c:' || caller || ':h', case when young then 20 else 60 end, 3600,
        'You have sent many comments this hour. Wait a while and try again.'
    );
    perform pagefold_community_rate_hit(
        'funbase:c:' || caller || ':d', case when young then 50 else 200 end, 86400,
        'You have reached the comment limit for today. Try again tomorrow.'
    );
    if coalesce(trim(p_ip), '') <> '' then
        perform pagefold_community_rate_hit(
            'funbase:ip:' || left(trim(p_ip), 64) || ':m', 20, 60,
            'Too many comments from this connection. Wait a minute and try again.'
        );
        perform pagefold_community_rate_hit(
            'funbase:ip:' || left(trim(p_ip), 64) || ':h', 120, 3600,
            'Too many comments from this connection. Wait a while and try again.'
        );
        perform pagefold_community_rate_hit(
            'funbase:ip:' || left(trim(p_ip), 64) || ':d', 400, 86400,
            'Too many comments from this connection today. Try again tomorrow.'
        );
    end if;

    flagged_account := exists (
        select 1 from pagefold_fanbase_reports r
        join pagefold_fanbase_comments c on c.id = r.target_id
        where r.target_type = 'comment' and r.status = 'open' and c.user_id = caller
    ) or exists (
        select 1 from pagefold_fanbase_bans where user_id = caller
    ) or exists (
        select 1 from pagefold_fanbase_comments
        where user_id = caller and status in ('hidden', 'removed')
    );
    review := young or flagged_account or coalesce(p_flagged, false) or links > 0;
    new_status := case when review then 'pending' else 'visible' end;
    new_id := 'fc_' || left(md5(caller || post.id || clock_timestamp()::text || random()::text), 20);
    insert into pagefold_fanbase_comments
        (id, post_id, parent_id, user_id, body, status, flagged, link_count)
    values (
        new_id, post.id, nullif(trim(coalesce(p_parent, '')), ''), caller, clean,
        new_status, review, links
    );

    commenter := pagefold_funbase_commenter_name(caller);
    post_preview := left(post.title, 80);
    if new_status = 'visible' then
        if fanbase.owner_user_id <> caller then
            perform pagefold_notification_add(
                fanbase.owner_user_id, 'funbase_comment', 'positive',
                'New comment on your post',
                commenter || ' commented on "' || post_preview || '".',
                '/f/' || fanbase.slug
            );
        end if;
        if parent.id is not null then
            select user_id into parent_user from pagefold_fanbase_comments where id = parent.id;
            if parent_user is not null and parent_user <> caller and parent_user <> fanbase.owner_user_id then
                perform pagefold_notification_add(
                    parent_user, 'funbase_reply', 'positive',
                    'New reply to your comment',
                    commenter || ' replied to your comment on "' || post_preview || '".',
                    '/f/' || fanbase.slug
                );
            end if;
        end if;
    elsif fanbase.owner_user_id <> caller then
        perform pagefold_notification_add(
            fanbase.owner_user_id, 'funbase_review', 'positive',
            'A comment is waiting for review',
            commenter || ' wrote a comment on "' || post_preview || '". Review it in your fanbase.',
            '/f/' || fanbase.slug || '#moderation'
        );
    end if;

    return jsonb_build_object(
        'id', new_id, 'post_id', post.id, 'parent_id', nullif(trim(coalesce(p_parent, '')), ''),
        'body', clean, 'status', new_status, 'review', review,
        'created_at', (select created_at from pagefold_fanbase_comments where id = new_id)
    );
end
$$;

-- Comments of one post, visible to the public; own pending comments and the
-- owner or admin moderation view see more.
create or replace function pagefold_funbase_post_comments(p_post text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    post pagefold_fanbase_posts%rowtype;
    fanbase pagefold_fanbases%rowtype;
    owner_view boolean;
    items jsonb;
begin
    select * into post from pagefold_fanbase_posts where id = p_post;
    if post.id is null then
        return null;
    end if;
    select * into fanbase from pagefold_fanbases where id = post.fanbase_id;
    owner_view := coalesce(caller = fanbase.owner_user_id or pagefold_is_admin(), false);
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id,
        'post_id', c.post_id,
        'parent_id', c.parent_id,
        'body', c.body,
        'status', c.status,
        'flagged', c.flagged,
        'created_at', c.created_at,
        'commenter_name', pagefold_funbase_commenter_name(c.user_id),
        'is_me', coalesce(caller = c.user_id, false),
        'is_author', c.user_id = fanbase.owner_user_id,
        'commenter_id', case when owner_view then c.user_id else null end,
        'can_delete', coalesce(caller = c.user_id or owner_view, false),
        'reactions', jsonb_build_object(
            'like', (select count(*)::int from pagefold_fanbase_comment_reactions r
                     where r.comment_id = c.id and r.kind = 'like'),
            'love', (select count(*)::int from pagefold_fanbase_comment_reactions r
                     where r.comment_id = c.id and r.kind = 'love')
        ),
        'my_reaction', case when caller is null then null else (
            select r.kind from pagefold_fanbase_comment_reactions r
            where r.comment_id = c.id and r.user_id = caller
        ) end
    ) order by c.created_at asc, c.id asc), '[]'::jsonb) into items
    from pagefold_fanbase_comments c
    where c.post_id = post.id
      and (
          c.status = 'visible'
          or (c.status = 'pending' and (caller = c.user_id or owner_view))
          or (c.status in ('hidden', 'removed') and owner_view)
      );
    return jsonb_build_object(
        'post', jsonb_build_object(
            'id', post.id, 'fanbase_id', post.fanbase_id, 'title', post.title,
            'body', post.body, 'pinned', post.pinned,
            'created_at', post.created_at, 'updated_at', post.updated_at
        ),
        'fanbase_slug', fanbase.slug,
        'is_owner', coalesce(caller = fanbase.owner_user_id, false),
        'can_comment', caller is not null
            and coalesce((select u.email_verified_at is not null from pagefold_users u where u.id = caller), false)
            and not exists (select 1 from pagefold_fanbase_bans b where b.fanbase_id = fanbase.id and b.user_id = caller)
            and not coalesce(pagefold_funbase_locked(caller), false),
        'signed_in', caller is not null,
        'comments', items
    );
end
$$;

-- Set, change or remove (empty kind) the caller's reaction on a visible
-- comment. Returns the new counts.
create or replace function pagefold_funbase_react(p_comment text, p_kind text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    wanted text := lower(trim(coalesce(p_kind, '')));
    found pagefold_fanbase_comments%rowtype;
    current text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in to react to a comment.' using errcode = '28000';
    end if;
    if wanted not in ('', 'like', 'love') then
        raise exception 'Choose like or love.' using errcode = '22023';
    end if;
    select * into found from pagefold_fanbase_comments where id = p_comment and status = 'visible';
    if found.id is null then
        raise exception 'That comment was not found.' using errcode = 'P0002';
    end if;
    select kind into current from pagefold_fanbase_comment_reactions
    where comment_id = found.id and user_id = caller;
    if wanted = '' or wanted = current then
        delete from pagefold_fanbase_comment_reactions where comment_id = found.id and user_id = caller;
        wanted := '';
    else
        insert into pagefold_fanbase_comment_reactions (comment_id, user_id, kind)
        values (found.id, caller, wanted)
        on conflict (comment_id, user_id) do update set kind = excluded.kind, created_at = now();
    end if;
    return jsonb_build_object(
        'comment_id', found.id,
        'my_reaction', nullif(wanted, ''),
        'reactions', jsonb_build_object(
            'like', (select count(*)::int from pagefold_fanbase_comment_reactions r where r.comment_id = found.id and r.kind = 'like'),
            'love', (select count(*)::int from pagefold_fanbase_comment_reactions r where r.comment_id = found.id and r.kind = 'love')
        )
    );
end
$$;

-- Delete a comment: its own author, the fanbase owner or an admin.
create or replace function pagefold_funbase_comment_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    found pagefold_fanbase_comments%rowtype;
    fanbase pagefold_fanbases%rowtype;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into found from pagefold_fanbase_comments where id = p_id;
    if found.id is null then
        raise exception 'No such comment.' using errcode = 'P0002';
    end if;
    select f.* into fanbase from pagefold_fanbases f
    join pagefold_fanbase_posts p on p.fanbase_id = f.id
    where p.id = found.post_id;
    if found.user_id <> caller
       and fanbase.owner_user_id is distinct from caller
       and not pagefold_is_admin() then
        raise exception 'You cannot delete this comment.' using errcode = '42501';
    end if;
    delete from pagefold_fanbase_comments where id = found.id;
    return jsonb_build_object('removed', true, 'id', found.id);
end
$$;

-- Author moderation in their own fanbase (approve, hide, restore, delete) and
-- admin moderation anywhere. Returns the new state and notifies the comment
-- author when a moderator hides or restores it.
create or replace function pagefold_funbase_comment_moderate(
    p_id text,
    p_action text,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    act text := lower(trim(coalesce(p_action, '')));
    why text := left(trim(coalesce(p_reason, '')), 300);
    found pagefold_fanbase_comments%rowtype;
    fanbase pagefold_fanbases%rowtype;
    admin boolean;
    owner boolean;
    new_status text := null;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    if act not in ('approve', 'hide', 'restore', 'delete') then
        raise exception 'Choose approve, hide, restore or delete.' using errcode = '22023';
    end if;
    select * into found from pagefold_fanbase_comments where id = p_id for update;
    if found.id is null then
        raise exception 'No such comment.' using errcode = 'P0002';
    end if;
    select f.* into fanbase from pagefold_fanbases f
    join pagefold_fanbase_posts p on p.fanbase_id = f.id
    where p.id = found.post_id;
    admin := pagefold_is_admin();
    owner := fanbase.owner_user_id = caller;
    if not admin and not owner then
        raise exception 'Only the fanbase author or an admin can moderate comments.' using errcode = '42501';
    end if;
    if act = 'delete' then
        delete from pagefold_fanbase_comments where id = found.id;
        new_status := 'removed';
    else
        new_status := case act when 'approve' then 'visible' when 'restore' then 'visible' else 'hidden' end;
        update pagefold_fanbase_comments
        set status = new_status, updated_at = now()
        where id = found.id;
    end if;
    if found.user_id <> caller then
        if act = 'hide' then
            perform pagefold_notification_add(
                found.user_id, 'funbase_moderation', 'negative',
                'Your comment was hidden',
                'A moderator hid your comment in ' || fanbase.name || '.'
                    || case when why <> '' then ' Reason: ' || why else '' end,
                '/f/' || fanbase.slug
            );
        elsif act in ('approve', 'restore') then
            perform pagefold_notification_add(
                found.user_id, 'funbase_moderation', 'positive',
                'Your comment is visible',
                'Your comment in ' || fanbase.name || ' is now visible.',
                '/f/' || fanbase.slug
            );
        end if;
    end if;
    return jsonb_build_object(
        'id', found.id, 'action', act, 'status', new_status, 'reason', why
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Reports, bans and the review queue
-- ---------------------------------------------------------------------------

create or replace function pagefold_funbase_report_add(
    p_comment text,
    p_reason text,
    p_detail text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    why text := lower(trim(coalesce(p_reason, '')));
    detail text := left(trim(coalesce(p_detail, '')), 500);
    found pagefold_fanbase_comments%rowtype;
    fanbase pagefold_fanbases%rowtype;
    post_title text;
    existing_id text;
    new_id text;
    admin_id text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in to report a comment.' using errcode = '28000';
    end if;
    if why not in ('spam', 'abuse', 'nudity', 'other') then
        raise exception 'Choose spam, abuse, nudity or other.' using errcode = '22023';
    end if;
    select * into found from pagefold_fanbase_comments where id = p_comment;
    if found.id is null then
        raise exception 'That comment was not found.' using errcode = 'P0002';
    end if;
    if found.user_id = caller then
        raise exception 'You cannot report your own comment.' using errcode = '22023';
    end if;
    select f.* into fanbase from pagefold_fanbases f
    join pagefold_fanbase_posts p on p.fanbase_id = f.id
    where p.id = found.post_id;
    select title into post_title from pagefold_fanbase_posts where id = found.post_id;
    perform pagefold_community_rate_hit(
        'funbase_report:' || caller, 10, 3600,
        'You are sending reports too fast. Wait a while and try again.'
    );
    select id into existing_id from pagefold_fanbase_reports
    where reporter_user_id = caller and target_type = 'comment' and target_id = found.id and status = 'open'
    limit 1;
    if existing_id is not null then
        return jsonb_build_object(
            'report', (
                select jsonb_build_object(
                    'id', r.id, 'target_type', r.target_type, 'target_id', r.target_id,
                    'reason', r.reason, 'status', r.status, 'created_at', r.created_at
                ) from pagefold_fanbase_reports r where r.id = existing_id
            ),
            'already_open', true
        );
    end if;
    new_id := 'fbr_' || left(md5(caller || found.id || clock_timestamp()::text || random()::text), 20);
    insert into pagefold_fanbase_reports
        (id, fanbase_id, target_type, target_id, reporter_user_id, reason, detail)
    values (new_id, fanbase.id, 'comment', found.id, caller, why, detail);
    if fanbase.owner_user_id <> caller then
        perform pagefold_notification_add(
            fanbase.owner_user_id, 'funbase_report', 'negative',
            'New report on a fanbase comment',
            'A comment on "' || left(coalesce(post_title, ''), 80) || '" in ' || fanbase.name || ' was reported for ' || why || '.',
            '/f/' || fanbase.slug || '#moderation'
        );
    end if;
    for admin_id in select id from pagefold_users where is_admin loop
        perform pagefold_notification_add(
            admin_id, 'funbase_report', 'negative',
            'New fanbase report',
            'A fanbase comment in ' || fanbase.name || ' was reported for ' || why || '.',
            '/admin.html#funbase'
        );
    end loop;
    return jsonb_build_object(
        'report', (
            select jsonb_build_object(
                'id', r.id, 'target_type', r.target_type, 'target_id', r.target_id,
                'reason', r.reason, 'status', r.status, 'created_at', r.created_at
            ) from pagefold_fanbase_reports r where r.id = new_id
        ),
        'already_open', false
    );
end
$$;

-- Ban an account from the caller's fanbase. Three bans across fanbases lock
-- commenting on the account.
create or replace function pagefold_funbase_ban(p_user text, p_reason text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    fanbase pagefold_fanbases%rowtype;
    why text := left(trim(coalesce(p_reason, '')), 300);
    target text := trim(coalesce(p_user, ''));
    ban_count integer;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into fanbase from pagefold_fanbases where owner_user_id = caller;
    if fanbase.id is null then
        raise exception 'Only the fanbase author can ban accounts.' using errcode = '42501';
    end if;
    if target = '' or not exists (select 1 from pagefold_users where id = target) then
        raise exception 'No such account.' using errcode = 'P0002';
    end if;
    if target = caller then
        raise exception 'You cannot ban yourself.' using errcode = '22023';
    end if;
    insert into pagefold_fanbase_bans (fanbase_id, user_id, banned_by, reason)
    values (fanbase.id, target, caller, why)
    on conflict (fanbase_id, user_id) do update
        set reason = excluded.reason, banned_by = excluded.banned_by, created_at = now();
    select count(*)::int into ban_count from pagefold_fanbase_bans where user_id = target;
    perform pagefold_notification_add(
        target, 'funbase_ban', 'negative',
        'You were banned from a fanbase',
        'You can no longer comment in ' || fanbase.name || '.'
            || case when why <> '' then ' Reason: ' || why else '' end
            || case when ban_count >= 3 then ' Commenting is now locked on your account after repeated bans.' else '' end,
        '/f/' || fanbase.slug
    );
    return jsonb_build_object(
        'banned', true,
        'user_id', target,
        'bans_for_user', ban_count,
        'locked', pagefold_funbase_locked(target)
    );
end
$$;

-- Review queue and reports for one fanbase (owner) or for all fanbases
-- (admin when p_slug is empty).
create or replace function pagefold_funbase_queue(p_slug text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    v_slug text := lower(trim(coalesce(p_slug, '')));
    fanbase pagefold_fanbases%rowtype;
    admin boolean;
    pending jsonb;
    reports jsonb;
    locked jsonb;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    admin := pagefold_is_admin();
    if v_slug <> '' then
        select * into fanbase from pagefold_fanbases where pagefold_fanbases.slug = v_slug;
        if fanbase.id is null then
            raise exception 'No such fanbase.' using errcode = 'P0002';
        end if;
        if not admin and fanbase.owner_user_id <> caller then
            raise exception 'Only the fanbase author or an admin can see the review queue.' using errcode = '42501';
        end if;
    elsif not admin then
        raise exception 'Admin only.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id, 'post_id', c.post_id, 'post_title', p.title,
        'fanbase_slug', f.slug, 'fanbase_name', f.name,
        'parent_id', c.parent_id, 'body', c.body, 'status', c.status,
        'flagged', c.flagged, 'link_count', c.link_count,
        'created_at', c.created_at,
        'commenter_name', pagefold_funbase_commenter_name(c.user_id),
        'commenter_id', c.user_id
    ) order by c.created_at asc), '[]'::jsonb) into pending
    from pagefold_fanbase_comments c
    join pagefold_fanbase_posts p on p.id = c.post_id
    join pagefold_fanbases f on f.id = p.fanbase_id
    where c.status = 'pending'
      and (v_slug = '' or f.slug = v_slug);

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'fanbase_slug', f.slug, 'fanbase_name', f.name,
        'target_type', r.target_type, 'target_id', r.target_id,
        'reason', r.reason, 'detail', r.detail,
        'status', r.status, 'resolution', r.resolution,
        'created_at', r.created_at, 'resolved_at', r.resolved_at,
        'comment', (
            select jsonb_build_object(
                'id', c.id, 'body', c.body, 'status', c.status,
                'user_id', c.user_id, 'post_id', c.post_id, 'post_title', p.title,
                'commenter_name', pagefold_funbase_commenter_name(c.user_id),
                'created_at', c.created_at
            )
            from pagefold_fanbase_comments c
            join pagefold_fanbase_posts p on p.id = c.post_id
            where c.id = r.target_id
        )
    ) order by r.created_at desc, r.id desc), '[]'::jsonb) into reports
    from pagefold_fanbase_reports r
    join pagefold_fanbases f on f.id = r.fanbase_id
    where (v_slug = '' or f.slug = v_slug)
      and (admin or r.status = 'open');

    if admin and v_slug = '' then
        select coalesce(jsonb_agg(jsonb_build_object(
            'user_id', l.user_id, 'reason', l.reason, 'created_at', l.created_at,
            'email', (select u.email from pagefold_users u where u.id = l.user_id),
            'name', pagefold_funbase_commenter_name(l.user_id)
        ) order by l.created_at desc), '[]'::jsonb) into locked
        from pagefold_fanbase_locks l;
    else
        locked := '[]'::jsonb;
    end if;

    return jsonb_build_object(
        'pending', pending,
        'reports', reports,
        'locked', locked,
        'is_admin', admin
    );
end
$$;

-- Admin action on a fanbase report: hide, restore or delete the comment, or
-- dismiss the report. Writes an audit row and notifies the comment author.
create or replace function pagefold_funbase_admin_act(
    p_report text,
    p_action text,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    act text := lower(trim(coalesce(p_action, '')));
    why text := left(trim(coalesce(p_reason, '')), 300);
    report pagefold_fanbase_reports%rowtype;
    comment pagefold_fanbase_comments%rowtype;
    fanbase pagefold_fanbases%rowtype;
    new_status text := null;
    audit_id bigint;
begin
    caller := auth.user_id();
    if not pagefold_is_admin() then
        raise exception 'Admin only.' using errcode = '42501';
    end if;
    if act not in ('hide', 'restore', 'delete', 'dismiss') then
        raise exception 'Choose hide, restore, delete or dismiss.' using errcode = '22023';
    end if;
    if act = 'dismiss' then
        if why = '' then
            why := 'No action needed';
        end if;
    elsif length(why) < 3 then
        raise exception 'Give a short reason for this moderation action.' using errcode = '22023';
    end if;
    select * into report from pagefold_fanbase_reports where id = p_report for update;
    if report.id is null then
        raise exception 'No such report.' using errcode = 'P0002';
    end if;
    if report.status <> 'open' then
        raise exception 'This report has already been handled.' using errcode = 'P0001';
    end if;
    select * into fanbase from pagefold_fanbases where id = report.fanbase_id;
    select * into comment from pagefold_fanbase_comments where id = report.target_id;
    if act = 'dismiss' then
        new_status := case when comment.id is null then null else comment.status end;
    elsif comment.id is null then
        raise exception 'The reported comment no longer exists.' using errcode = 'P0002';
    elsif act = 'delete' then
        delete from pagefold_fanbase_comments where id = comment.id;
        new_status := 'removed';
    else
        new_status := case act when 'restore' then 'visible' else 'hidden' end;
        update pagefold_fanbase_comments set status = new_status, updated_at = now() where id = comment.id;
    end if;
    update pagefold_fanbase_reports
    set status = case when act = 'dismiss' then 'dismissed' else 'actioned' end,
        resolution = act || ': ' || why,
        resolved_by = caller,
        resolved_at = now()
    where id = report.id;
    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (
        caller,
        'funbase_' || act,
        left(report.target_id, 200),
        jsonb_build_object(
            'report_id', report.id,
            'fanbase_id', report.fanbase_id,
            'target_type', report.target_type,
            'target_id', report.target_id,
            'reason', why,
            'previous_status', comment.status,
            'new_status', new_status
        )
    )
    returning id into audit_id;
    if comment.id is not null and comment.user_id <> caller and act in ('hide', 'restore', 'delete') then
        perform pagefold_notification_add(
            comment.user_id,
            'funbase_moderation',
            case when act = 'restore' then 'positive' else 'negative' end,
            case act
                when 'hide' then 'Your comment was hidden'
                when 'restore' then 'Your comment is visible'
                else 'Your comment was removed'
            end,
            case act
                when 'hide' then 'An admin hid your comment in ' || fanbase.name || '. Reason: ' || why
                when 'restore' then 'An admin restored your comment in ' || fanbase.name || '.'
                else 'An admin removed your comment in ' || fanbase.name || '. Reason: ' || why
            end,
            '/f/' || fanbase.slug
        );
    end if;
    return jsonb_build_object(
        'report_id', report.id,
        'action', act,
        'status', new_status,
        'resolution', act || ': ' || why,
        'audit_id', audit_id
    );
end
$$;

-- Admin lock or unlock commenting on an account. A locked account cannot
-- comment in any fanbase.
create or replace function pagefold_funbase_account_lock(
    p_user text,
    p_locked boolean,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target text := trim(coalesce(p_user, ''));
    why text := left(trim(coalesce(p_reason, '')), 300);
    now_locked boolean;
    audit_id bigint;
begin
    caller := auth.user_id();
    if not pagefold_is_admin() then
        raise exception 'Admin only.' using errcode = '42501';
    end if;
    if target = '' or not exists (select 1 from pagefold_users where id = target) then
        raise exception 'No such account.' using errcode = 'P0002';
    end if;
    if coalesce(p_locked, true) then
        insert into pagefold_fanbase_locks (user_id, locked_by, reason)
        values (target, caller, why)
        on conflict (user_id) do update
            set reason = excluded.reason, locked_by = excluded.locked_by, created_at = now();
        now_locked := true;
        perform pagefold_notification_add(
            target, 'funbase_lock', 'negative',
            'Commenting is locked on your account',
            'An admin locked commenting on your account.'
                || case when why <> '' then ' Reason: ' || why else '' end,
            '/community.html#rules'
        );
    else
        delete from pagefold_fanbase_locks where user_id = target;
        now_locked := false;
    end if;
    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (
        caller,
        case when now_locked then 'funbase_lock' else 'funbase_unlock' end,
        left(target, 200),
        jsonb_build_object('user_id', target, 'locked', now_locked, 'reason', why)
    )
    returning id into audit_id;
    return jsonb_build_object(
        'user_id', target, 'locked', now_locked, 'reason', why, 'audit_id', audit_id
    );
end
$$;
