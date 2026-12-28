-- P5 community, part 3: short author updates on the public author page and
-- the follower feed.
--
-- Only an approved author can post: an active author profile that owns at
-- least one approved published book. Updates are plain public text, require
-- the community rules consent and a per-account rate limit. Followers get a
-- notification through the existing outbox and see the update in their feed.

create table if not exists pagefold_author_posts (
    id text primary key,
    author_id text not null references pagefold_author_profiles (id) on delete cascade,
    user_id text not null references pagefold_users (id) on delete cascade,
    body text not null default '',
    status text not null default 'visible' check (status in ('visible', 'hidden', 'removed')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_author_posts_author on pagefold_author_posts (author_id, status, created_at desc);
create index if not exists pagefold_author_posts_user on pagefold_author_posts (user_id, created_at desc);

alter table pagefold_author_posts enable row level security;
alter table pagefold_author_posts force row level security;
drop policy if exists pagefold_author_posts_owner on pagefold_author_posts;
create policy pagefold_author_posts_owner on pagefold_author_posts
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

-- Approved author: active profile and at least one approved book they own or
-- wrote under their works.
create or replace function pagefold_author_is_approved(p_author_id text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists (
        select 1 from pagefold_author_profiles a
        where a.id = p_author_id
          and a.status = 'active'
          and exists (
              select 1 from pagefold_publisher_books b
              where b.status = 'approved'
                and (
                    b.publisher_id = a.user_id
                    or exists (
                        select 1 from pagefold_works w
                        where w.id = b.work_id and w.author_id = a.id
                    )
                )
          )
    )
$$;

create or replace function pagefold_author_post_add(p_body text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean text := left(trim(coalesce(p_body, '')), 600);
    author pagefold_author_profiles%rowtype;
    new_id text;
    follower text;
    preview text;
begin
    caller := auth.user_id();
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    perform pagefold_community_require_consent(caller);
    select * into author from pagefold_author_profiles where user_id = caller;
    if author.id is null or not pagefold_author_is_approved(author.id) then
        raise exception 'Only approved authors can post updates.' using errcode = '42501';
    end if;
    if clean = '' then
        raise exception 'An update needs some words.' using errcode = '22023';
    end if;
    if length(trim(coalesce(p_body, ''))) > 500 then
        raise exception 'An update can be at most 500 characters.' using errcode = '22023';
    end if;
    perform pagefold_community_rate_hit(
        'author_post:' || caller, 5, 3600,
        'You are posting updates too fast. Wait a while and try again.'
    );
    new_id := 'ap_' || left(md5(caller || clock_timestamp()::text || random()::text), 20);
    insert into pagefold_author_posts (id, author_id, user_id, body)
    values (new_id, author.id, caller, clean);
    preview := left(clean, 280);
    for follower in select follower_id from pagefold_follows where author_id = author.id and follower_id <> caller loop
        perform pagefold_notification_add(
            follower, 'author_update', 'positive', author.display_name || ' posted an update',
            preview, '/authors/' || author.slug
        );
    end loop;
    return (
        select jsonb_build_object(
            'id', p.id, 'body', p.body, 'status', p.status,
            'author_slug', author.slug, 'author_name', author.display_name,
            'created_at', p.created_at
        )
        from pagefold_author_posts p where p.id = new_id
    );
end
$$;

create or replace function pagefold_author_post_delete(p_id text) returns jsonb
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
    delete from pagefold_author_posts where id = p_id and user_id = caller;
    if not found then
        raise exception 'No such update.' using errcode = 'P0002';
    end if;
    return jsonb_build_object('removed', true, 'id', p_id);
end
$$;

-- Public author page list. Only visible updates are public; the author also
-- learns whether they can post and how many followers they have, and a
-- signed-in reader learns whether they follow the author.
create or replace function pagefold_author_posts_public(p_slug text, p_limit integer default 20) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    author pagefold_author_profiles%rowtype;
    lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
    posts jsonb;
begin
    select * into author from pagefold_author_profiles
    where slug = lower(trim(coalesce(p_slug, ''))) and status = 'active';
    if author.id is null then
        return null;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'body', p.body, 'status', p.status,
        'author_slug', author.slug, 'author_name', author.display_name,
        'created_at', p.created_at
    ) order by p.created_at desc, p.id desc), '[]'::jsonb) into posts
    from (
        select * from pagefold_author_posts
        where author_id = author.id and status = 'visible'
        order by created_at desc, id desc
        limit lim
    ) p;
    return jsonb_build_object(
        'author', jsonb_build_object('slug', author.slug, 'display_name', author.display_name),
        'posts', posts,
        'followers', (select count(*)::int from pagefold_follows where author_id = author.id),
        'following', case when caller is null then false else exists (
            select 1 from pagefold_follows where follower_id = caller and author_id = author.id
        ) end,
        'is_owner', coalesce(caller = author.user_id, false),
        'can_post', coalesce(caller = author.user_id and pagefold_author_is_approved(author.id), false)
    );
end
$$;

create or replace function pagefold_author_posts_mine() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    author pagefold_author_profiles%rowtype;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select * into author from pagefold_author_profiles where user_id = caller;
    if author.id is null then
        return jsonb_build_object('can_post', false, 'posts', '[]'::jsonb);
    end if;
    return jsonb_build_object(
        'can_post', pagefold_author_is_approved(author.id),
        'author_slug', author.slug,
        'posts', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', p.id, 'body', p.body, 'status', p.status,
                'created_at', p.created_at, 'updated_at', p.updated_at
            ) order by p.created_at desc, p.id desc)
            from pagefold_author_posts p where p.user_id = caller
        ), '[]'::jsonb)
    );
end
$$;

-- Updates from the authors a signed-in reader follows.
create or replace function pagefold_author_feed(p_limit integer default 30, p_offset integer default 0) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    lim integer := least(greatest(coalesce(p_limit, 30), 1), 50);
    off integer := greatest(coalesce(p_offset, 0), 0);
    posts jsonb;
begin
    if caller is null then
        raise exception 'Sign in first.' using errcode = '28000';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'body', p.body,
        'author_slug', a.slug, 'author_name', a.display_name,
        'created_at', p.created_at
    ) order by p.created_at desc, p.id desc), '[]'::jsonb) into posts
    from (
        select * from pagefold_author_posts p
        where p.status = 'visible'
          and exists (
              select 1 from pagefold_follows f
              join pagefold_author_profiles a on a.id = f.author_id and a.status = 'active'
              where f.follower_id = caller and f.author_id = p.author_id
          )
        order by p.created_at desc, p.id desc
        limit lim offset off
    ) p
    join pagefold_author_profiles a on a.id = p.author_id;
    return jsonb_build_object(
        'following_count', (select count(*)::int from pagefold_follows where follower_id = caller),
        'posts', posts
    );
end
$$;
