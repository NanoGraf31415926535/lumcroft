-- P0.5 Entitlements foundation.
--
-- An entitlement is one account's right to read one edition/listing in one
-- environment. It stays valid when a listing is unpublished or removed, so a
-- paid buyer does not lose the book. The unique active index allows one live
-- right per account, edition and environment; revoked rows stay as history.

create table if not exists pagefold_entitlements (
    id text primary key,
    user_id text not null references pagefold_users (id) on delete cascade,
    edition_id text references pagefold_editions (id) on delete set null,
    publisher_book_id text references pagefold_publisher_books (id) on delete set null,
    source text not null default 'purchase'
        check (source in ('purchase', 'free_claim', 'simulated', 'gift')),
    purchase_id text references pagefold_purchases (id) on delete set null,
    environment pagefold_money_env not null default 'live',
    granted_at timestamptz not null default now(),
    revoked_at timestamptz,
    revoked_reason text
);

create unique index if not exists pagefold_entitlements_active
    on pagefold_entitlements (user_id, coalesce(edition_id, ''), coalesce(publisher_book_id, ''), environment)
    where revoked_at is null;

create index if not exists pagefold_entitlements_user
    on pagefold_entitlements (user_id, environment) where revoked_at is null;

alter table pagefold_entitlements enable row level security;
alter table pagefold_entitlements force row level security;
drop policy if exists pagefold_entitlements_owner on pagefold_entitlements;
create policy pagefold_entitlements_owner on pagefold_entitlements
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

-- Grant an entitlement. Internal and idempotent: an active right for the same
-- account, edition/listing and environment is returned, never duplicated.
create or replace function pagefold_entitlement_grant(
    p_user_id text,
    p_publisher_book_id text,
    p_source text default 'purchase',
    p_purchase_id text default null,
    p_environment text default 'live'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    edition text;
    existing text;
    new_id text;
begin
    if coalesce(trim(p_user_id), '') = '' then
        raise exception 'an account is needed' using errcode = '22023';
    end if;
    if not exists (select 1 from pagefold_users where id = p_user_id) then
        raise exception 'no such account' using errcode = 'P0002';
    end if;
    if p_source not in ('purchase', 'free_claim', 'simulated', 'gift') then
        raise exception 'unknown entitlement source' using errcode = '22023';
    end if;
    if p_environment not in ('live', 'simulated') then
        raise exception 'unknown entitlement environment' using errcode = '22023';
    end if;
    if not exists (select 1 from pagefold_publisher_books where id = p_publisher_book_id) then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    select id into edition from pagefold_editions where publisher_book_id = p_publisher_book_id limit 1;

    select id into existing
    from pagefold_entitlements
    where user_id = p_user_id
      and revoked_at is null
      and environment = p_environment
      and coalesce(edition_id, '') = coalesce(edition, '')
      and coalesce(publisher_book_id, '') = coalesce(p_publisher_book_id, '');
    if existing is not null then
        return jsonb_build_object(
            'granted', false, 'id', existing, 'edition_id', edition,
            'publisher_book_id', p_publisher_book_id, 'environment', p_environment
        );
    end if;

    new_id := 'en_' || left(md5('ent:' || coalesce(p_purchase_id, '') || ':' || p_user_id || ':' ||
                                coalesce(p_publisher_book_id, '') || ':' || p_environment), 20);
    insert into pagefold_entitlements (
        id, user_id, edition_id, publisher_book_id, source, purchase_id, environment, granted_at
    ) values (
        new_id, p_user_id, edition, p_publisher_book_id, p_source,
        nullif(trim(coalesce(p_purchase_id, '')), ''), p_environment, now()
    )
    on conflict do nothing;

    select id into existing
    from pagefold_entitlements
    where user_id = p_user_id
      and revoked_at is null
      and environment = p_environment
      and coalesce(edition_id, '') = coalesce(edition, '')
      and coalesce(publisher_book_id, '') = coalesce(p_publisher_book_id, '');

    return jsonb_build_object(
        'granted', existing = new_id, 'id', existing, 'edition_id', edition,
        'publisher_book_id', p_publisher_book_id, 'environment', p_environment
    );
end
$$;

-- Active entitlements of the signed in account, for GET /v1/me/entitlements.
create or replace function pagefold_entitlement_list() returns jsonb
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
            'id', e.id,
            'edition_id', e.edition_id,
            'publisher_book_id', e.publisher_book_id,
            'source', e.source,
            'environment', e.environment,
            'granted_at', e.granted_at,
            'work_id', b.work_id,
            'title', coalesce(b.title, w.title),
            'author', coalesce(b.author, pn.name),
            'format', coalesce(b.format, ed.format),
            'cover_data', b.cover_data,
            'share_code', b.share_code,
            'book_status', b.status
        ) order by e.granted_at desc, e.id)
        from pagefold_entitlements e
        left join pagefold_publisher_books b on b.id = e.publisher_book_id
        left join pagefold_editions ed on ed.id = e.edition_id
        left join pagefold_works w on w.id = coalesce(b.work_id, ed.work_id)
        left join pagefold_pen_names pn on pn.id = b.pen_name_id
        where e.user_id = caller and e.revoked_at is null
    ), '[]'::jsonb);
end
$$;

create or replace function pagefold_entitlement_has_live(p_publisher_book_id text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select auth.user_id() is not null and exists (
        select 1 from pagefold_entitlements e
        where e.user_id = auth.user_id()
          and e.revoked_at is null
          and e.environment = 'live'
          and e.publisher_book_id = p_publisher_book_id
    )
$$;

-- Backfill entitlements for paid purchases, idempotently.
insert into pagefold_entitlements (
    id, user_id, edition_id, publisher_book_id, source, purchase_id, environment, granted_at
)
select 'en_' || left(md5('ent:' || p.id || ':' || p.buyer_id || ':' || p.book_id || ':live'), 20),
       p.buyer_id,
       (select e.id from pagefold_editions e where e.publisher_book_id = p.book_id limit 1),
       p.book_id,
       'purchase',
       p.id,
       'live',
       coalesce(p.paid_at, p.created_at)
from pagefold_purchases p
where p.status = 'paid'
on conflict do nothing;

-- The same access contract as before: full, preview, none or missing. A
-- signed in owner, an admin, a paid buyer or a holder of a live entitlement
-- gets full. An approved free book is full; an approved paid book is preview.
create or replace function pagefold_publisher_access(p_book_id text) returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    bought boolean;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return 'missing';
    end if;
    if caller is not null then
        if b.publisher_id = caller or pagefold_is_admin() then
            return 'full';
        end if;
        select exists (
            select 1 from pagefold_purchases p
            where p.book_id = b.id and p.buyer_id = caller and p.status = 'paid'
              and p.environment = 'live'
        ) into bought;
        if bought then
            return 'full';
        end if;
        if exists (
            select 1 from pagefold_entitlements e
            where e.user_id = caller
              and e.revoked_at is null
              and e.environment = 'live'
              and (e.publisher_book_id = b.id
                   or (e.edition_id is not null and e.edition_id in (
                       select ed.id from pagefold_editions ed where ed.publisher_book_id = b.id
                   )))
        ) then
            return 'full';
        end if;
    end if;
    if b.status = 'approved' then
        if b.price_pence = 0 then
            return 'full';
        end if;
        return 'preview';
    end if;
    return 'none';
end
$$;
