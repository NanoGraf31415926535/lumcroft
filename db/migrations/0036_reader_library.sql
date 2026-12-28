-- P3 Reader ecosystem: live entitlements follow the purchase, admin gifts
-- grant a live right, and single-row reader writes keep progress, highlights,
-- notes and collections from overwriting one another across devices.

-- Keep the live purchase entitlement in step with the purchase row.
--   paid     -> one active live entitlement (source purchase)
--   refunded -> the live entitlement is revoked; access closes
--   disputed -> held (revoked) while the dispute is open
-- A won dispute returns the purchase to paid and the same row is active again.
-- Simulated purchases are never touched here: they keep their own environment.
create or replace function pagefold_purchase_entitlement_sync() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    edition text;
    existing text;
    row_id text;
begin
    if new.environment is distinct from 'live' then
        return new;
    end if;
    select id into edition from pagefold_editions where publisher_book_id = new.book_id limit 1;
    row_id := 'en_' || left(md5('ent:' || new.id || ':' || new.buyer_id || ':' || new.book_id || ':live'), 20);

    if new.status = 'paid' then
        select id into existing
        from pagefold_entitlements
        where user_id = new.buyer_id
          and environment = 'live'
          and revoked_at is null
          and (publisher_book_id = new.book_id
               or (edition is not null and edition_id = edition))
        limit 1;
        if existing is null then
            update pagefold_entitlements
            set revoked_at = null,
                revoked_reason = null,
                granted_at = now(),
                purchase_id = new.id,
                edition_id = coalesce(edition_id, edition),
                publisher_book_id = new.book_id
            where id = row_id;
            if not found then
                insert into pagefold_entitlements (
                    id, user_id, edition_id, publisher_book_id, source, purchase_id, environment, granted_at
                ) values (
                    row_id, new.buyer_id, edition, new.book_id, 'purchase', new.id, 'live', now()
                )
                on conflict do nothing;
            end if;
        end if;
    elsif new.status in ('refunded', 'disputed') then
        update pagefold_entitlements
        set revoked_at = now(),
            revoked_reason = case when new.status = 'disputed' then 'dispute' else 'refunded' end
        where user_id = new.buyer_id
          and environment = 'live'
          and revoked_at is null
          and source = 'purchase'
          and purchase_id = new.id;
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_purchases_entitlement on pagefold_purchases;
create trigger pagefold_purchases_entitlement
after insert or update of status, environment, buyer_id, book_id on pagefold_purchases
for each row execute function pagefold_purchase_entitlement_sync();

-- Paid live purchases made before the trigger existed still get their right.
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
  and p.environment = 'live'
  and not exists (
      select 1 from pagefold_entitlements e
      where e.user_id = p.buyer_id
        and e.environment = 'live'
        and e.revoked_at is null
        and e.publisher_book_id = p.book_id
  )
on conflict do nothing;

-- A live gift from an admin. A gift is its own right: refunding a purchase
-- never removes a gift, and a simulated purchase never grants one.
create or replace function pagefold_gift_grant(p_email text, p_book_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target text;
    edition text;
    existing text;
    new_id text;
begin
    if caller is null or not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    if coalesce(trim(p_email), '') = '' then
        raise exception 'an email address is needed' using errcode = '22023';
    end if;
    if not exists (select 1 from pagefold_publisher_books where id = p_book_id) then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    select u.id into target
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id
    where lower(coalesce(c.email, u.email, '')) = lower(trim(p_email))
    limit 1;
    if target is null then
        raise exception 'no account uses that email address' using errcode = 'P0002';
    end if;
    select id into edition from pagefold_editions where publisher_book_id = p_book_id limit 1;
    select id into existing
    from pagefold_entitlements
    where user_id = target
      and environment = 'live'
      and revoked_at is null
      and (publisher_book_id = p_book_id
           or (edition is not null and edition_id = edition))
    limit 1;
    if existing is not null then
        return jsonb_build_object(
            'granted', false, 'already_owned', true, 'id', existing,
            'user_id', target, 'book_id', p_book_id, 'source', 'gift',
            'environment', 'live', 'simulated', false
        );
    end if;
    new_id := 'en_' || left(md5('gift:' || target || ':' || p_book_id || ':' || clock_timestamp()::text), 20);
    insert into pagefold_entitlements (
        id, user_id, edition_id, publisher_book_id, source, purchase_id, environment, granted_at
    ) values (
        new_id, target, edition, p_book_id, 'gift', null, 'live', now()
    );
    return jsonb_build_object(
        'granted', true, 'already_owned', false, 'id', new_id,
        'user_id', target, 'book_id', p_book_id, 'source', 'gift',
        'environment', 'live', 'simulated', false
    );
end
$$;

-- Live books the signed in reader owns: purchases and gifts, never simulated.
create or replace function pagefold_reader_library() returns jsonb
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
            'entitlement_id', e.id,
            'book_id', e.publisher_book_id,
            'title', coalesce(b.title, w.title),
            'author', coalesce(b.author, pn.name),
            'format', coalesce(b.format, ed.format),
            'cover_data', b.cover_data,
            'cover_url', case when b.cover_data is not null and e.publisher_book_id is not null
                then '/api/v1/store/books/' || e.publisher_book_id || '/cover' else null end,
            'work_id', coalesce(b.work_id, ed.work_id),
            'work_slug', w.slug,
            'share_code', b.share_code,
            'source', e.source,
            'environment', e.environment,
            'book_status', b.status,
            'granted_at', e.granted_at
        ) order by e.granted_at desc, e.id)
        from pagefold_entitlements e
        left join pagefold_publisher_books b on b.id = e.publisher_book_id
        left join pagefold_editions ed on ed.id = e.edition_id
        left join pagefold_works w on w.id = coalesce(b.work_id, ed.work_id)
        left join pagefold_pen_names pn on pn.id = b.pen_name_id
        where e.user_id = caller
          and e.revoked_at is null
          and e.environment = 'live'
    ), '[]'::jsonb);
end
$$;

-- One position write. Two devices saving the same book keep the latest write
-- and never replace the rest of the shelf.
create or replace function pagefold_reader_position_save(
    p_book text,
    p_chapter integer,
    p_block integer,
    p_percent real
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    chapter_value integer;
    block_value integer;
    percent_value real;
    stamp bigint;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not exists (select 1 from pagefold_books where user_id = owner and id = p_book) then
        raise exception 'that book is not on your shelf' using errcode = 'P0002';
    end if;
    chapter_value := greatest(0, coalesce(p_chapter, 0));
    block_value := greatest(0, coalesce(p_block, 0));
    percent_value := least(1, greatest(0, coalesce(p_percent, 0)));
    stamp := extract(epoch from now())::bigint;
    insert into pagefold_positions (user_id, book_id, chapter, block, percent, updated_at)
    values (owner, p_book, chapter_value, block_value, percent_value, stamp)
    on conflict (user_id, book_id) do update set
        chapter = excluded.chapter,
        block = excluded.block,
        percent = excluded.percent,
        updated_at = excluded.updated_at;
    update pagefold_books
    set last_read = stamp, updated_at = now()
    where user_id = owner and id = p_book;
    return jsonb_build_object(
        'book', p_book, 'chapter', chapter_value, 'block', block_value,
        'percent', percent_value, 'updated_at', stamp
    );
end
$$;

create or replace function pagefold_reader_highlight_save(
    p_id text,
    p_book text,
    p_chapter integer,
    p_block integer,
    p_start integer,
    p_end integer,
    p_text text,
    p_colour text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    row_id text;
    start_value integer;
    end_value integer;
    body text := trim(coalesce(p_text, ''));
    colour_value text := coalesce(nullif(trim(coalesce(p_colour, '')), ''), 'yellow');
    stamp bigint := extract(epoch from now())::bigint;
    created bigint;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not exists (select 1 from pagefold_books where user_id = owner and id = p_book) then
        raise exception 'that book is not on your shelf' using errcode = 'P0002';
    end if;
    if body = '' then
        raise exception 'the highlight is empty' using errcode = '22023';
    end if;
    row_id := coalesce(nullif(trim(coalesce(p_id, '')), ''),
                       'h_' || left(md5(owner || ':' || p_book || ':' || stamp::text || ':' || random()::text), 20));
    start_value := greatest(0, coalesce(p_start, 0));
    end_value := greatest(start_value, coalesce(p_end, start_value));
    select created_at into created
    from pagefold_highlights
    where user_id = owner and id = row_id;
    insert into pagefold_highlights (
        user_id, id, book_id, chapter, block, start_char, end_char, text, colour, created_at
    ) values (
        owner, row_id, p_book, greatest(0, coalesce(p_chapter, 0)), greatest(0, coalesce(p_block, 0)),
        start_value, end_value, body, colour_value, coalesce(created, stamp)
    )
    on conflict (user_id, id) do update set
        book_id = excluded.book_id,
        chapter = excluded.chapter,
        block = excluded.block,
        start_char = excluded.start_char,
        end_char = excluded.end_char,
        text = excluded.text,
        colour = excluded.colour;
    return jsonb_build_object(
        'id', row_id, 'book', p_book, 'chapter', greatest(0, coalesce(p_chapter, 0)),
        'block', greatest(0, coalesce(p_block, 0)), 'start', start_value, 'end', end_value,
        'text', body, 'colour', colour_value, 'created_at', coalesce(created, stamp)
    );
end
$$;

create or replace function pagefold_reader_highlight_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    removed integer;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    delete from pagefold_highlights where user_id = owner and id = p_id;
    get diagnostics removed = row_count;
    update pagefold_notes set highlight_id = null
    where user_id = owner and highlight_id = p_id;
    return jsonb_build_object('id', p_id, 'removed', removed > 0);
end
$$;

create or replace function pagefold_reader_note_save(
    p_id text,
    p_book text,
    p_chapter integer,
    p_block integer,
    p_start integer,
    p_end integer,
    p_text text,
    p_highlight text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    row_id text;
    start_value integer;
    end_value integer;
    body text := trim(coalesce(p_text, ''));
    stamp bigint := extract(epoch from now())::bigint;
    created bigint;
    link text := nullif(trim(coalesce(p_highlight, '')), '');
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not exists (select 1 from pagefold_books where user_id = owner and id = p_book) then
        raise exception 'that book is not on your shelf' using errcode = 'P0002';
    end if;
    if body = '' then
        raise exception 'the note is empty' using errcode = '22023';
    end if;
    row_id := coalesce(nullif(trim(coalesce(p_id, '')), ''),
                       'n_' || left(md5(owner || ':' || p_book || ':' || stamp::text || ':' || random()::text), 20));
    start_value := greatest(0, coalesce(p_start, 0));
    end_value := greatest(start_value, coalesce(p_end, start_value));
    select created_at into created
    from pagefold_notes
    where user_id = owner and id = row_id;
    insert into pagefold_notes (
        user_id, id, book_id, chapter, block, start_char, end_char, text, highlight_id, created_at
    ) values (
        owner, row_id, p_book, greatest(0, coalesce(p_chapter, 0)), greatest(0, coalesce(p_block, 0)),
        start_value, end_value, body, link, coalesce(created, stamp)
    )
    on conflict (user_id, id) do update set
        book_id = excluded.book_id,
        chapter = excluded.chapter,
        block = excluded.block,
        start_char = excluded.start_char,
        end_char = excluded.end_char,
        text = excluded.text,
        highlight_id = excluded.highlight_id;
    return jsonb_build_object(
        'id', row_id, 'book', p_book, 'chapter', greatest(0, coalesce(p_chapter, 0)),
        'block', greatest(0, coalesce(p_block, 0)), 'start', start_value, 'end', end_value,
        'text', body, 'highlight', link, 'created_at', coalesce(created, stamp)
    );
end
$$;

create or replace function pagefold_reader_note_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    removed integer;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    delete from pagefold_notes where user_id = owner and id = p_id;
    get diagnostics removed = row_count;
    return jsonb_build_object('id', p_id, 'removed', removed > 0);
end
$$;

create or replace function pagefold_reader_collection_save(
    p_id text,
    p_name text,
    p_order integer
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    row_id text;
    title text := trim(coalesce(p_name, ''));
    stamp bigint := extract(epoch from now())::bigint;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if title = '' then
        raise exception 'a collection needs a name' using errcode = '22023';
    end if;
    insert into pagefold_users (id) values (owner) on conflict (id) do nothing;
    row_id := coalesce(nullif(trim(coalesce(p_id, '')), ''),
                       'c_' || left(md5(owner || ':' || title || ':' || stamp::text || ':' || random()::text), 20));
    insert into pagefold_collections (user_id, id, name, sort_order, updated_at)
    values (owner, row_id, title, coalesce(p_order, 0), now())
    on conflict (user_id, id) do update set
        name = excluded.name,
        sort_order = excluded.sort_order,
        updated_at = now();
    return jsonb_build_object('id', row_id, 'name', title, 'order', coalesce(p_order, 0));
end
$$;

create or replace function pagefold_reader_collection_delete(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    removed integer;
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    delete from pagefold_collections where user_id = owner and id = p_id;
    get diagnostics removed = row_count;
    update pagefold_books
    set collections = array_remove(collections, p_id), updated_at = now()
    where user_id = owner and p_id = any(collections);
    return jsonb_build_object('id', p_id, 'removed', removed > 0);
end
$$;

create or replace function pagefold_reader_collection_member(
    p_collection text,
    p_book text,
    p_member boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner text := auth.user_id();
    joined text[];
begin
    if owner is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not exists (select 1 from pagefold_collections where user_id = owner and id = p_collection) then
        raise exception 'there is no such collection' using errcode = 'P0002';
    end if;
    if not exists (select 1 from pagefold_books where user_id = owner and id = p_book) then
        raise exception 'that book is not on your shelf' using errcode = 'P0002';
    end if;
    update pagefold_books
    set collections = case when coalesce(p_member, true) then
            case when p_collection = any(collections) then collections
                 else array_append(collections, p_collection) end
        else array_remove(collections, p_collection) end,
        updated_at = now()
    where user_id = owner and id = p_book
    returning collections into joined;
    return jsonb_build_object(
        'book', p_book, 'collection', p_collection,
        'member', coalesce(p_member, true), 'collections', to_jsonb(coalesce(joined, '{}'::text[]))
    );
end
$$;
