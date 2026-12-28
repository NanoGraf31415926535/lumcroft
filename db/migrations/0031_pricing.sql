-- P1.3 Pricing, discounts and server samples.
--
-- A book has one active list price row and at most one active sale row.
-- Earlier rows stay as history with active = false. The listing's price_pence
-- always carries the current list price, so older code keeps working. Sale
-- prices apply only inside their window. Sample text is built on the server
-- from the stored book text, never from the browser.

alter table pagefold_publisher_books
    add column if not exists sample_type text not null default 'percent'
        check (sample_type in ('none', 'percent', 'first_chapter'));

create table if not exists pagefold_book_prices (
    id text primary key,
    book_id text not null references pagefold_publisher_books (id) on delete cascade,
    kind text not null check (kind in ('list', 'sale')),
    price_pence integer not null check (price_pence = 0 or (price_pence >= 99 and price_pence <= 9999)),
    starts_at timestamptz,
    ends_at timestamptz,
    active boolean not null default true,
    created_by text,
    created_at timestamptz not null default now(),
    check (ends_at is null or starts_at is null or ends_at > starts_at)
);

create unique index if not exists pagefold_book_prices_one_active_list
    on pagefold_book_prices (book_id) where active and kind = 'list';
create unique index if not exists pagefold_book_prices_one_active_sale
    on pagefold_book_prices (book_id) where active and kind = 'sale';
create index if not exists pagefold_book_prices_book
    on pagefold_book_prices (book_id, created_at desc);

alter table pagefold_book_prices enable row level security;
alter table pagefold_book_prices force row level security;
drop policy if exists pagefold_book_prices_owner on pagefold_book_prices;
create policy pagefold_book_prices_owner on pagefold_book_prices
    for all using (
        pagefold_is_admin() or exists (
            select 1 from pagefold_publisher_books b
            where b.id = book_id and b.publisher_id = auth.user_id()
        )
    )
    with check (
        pagefold_is_admin() or exists (
            select 1 from pagefold_publisher_books b
            where b.id = book_id and b.publisher_id = auth.user_id()
        )
    );

-- One active list price row per book, kept in step with the listing price.
create or replace function pagefold_book_price_list_sync() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if tg_op = 'UPDATE' and old.price_pence is not distinct from new.price_pence then
        return new;
    end if;
    update pagefold_book_prices
    set active = false
    where book_id = new.id and kind = 'list' and active;
    insert into pagefold_book_prices (id, book_id, kind, price_pence, active, created_by)
    values (
        'pr_' || left(md5('price:' || new.id || ':' || clock_timestamp()::text || random()::text), 20),
        new.id, 'list', new.price_pence, true, auth.user_id()
    );
    return new;
end
$$;

drop trigger if exists pagefold_book_price_list_sync on pagefold_publisher_books;
create trigger pagefold_book_price_list_sync
after insert or update of price_pence on pagefold_publisher_books
for each row execute function pagefold_book_price_list_sync();

insert into pagefold_book_prices (id, book_id, kind, price_pence, active, created_at)
select 'pr_' || left(md5('list:' || b.id), 20), b.id, 'list', b.price_pence, true, coalesce(b.created_at, now())
from pagefold_publisher_books b
where not exists (
    select 1 from pagefold_book_prices p where p.book_id = b.id and p.kind = 'list' and p.active
)
on conflict do nothing;

-- Older rows with a 10% preview are percentage samples; rows with no text
-- keep no sample until the author sets one.
update pagefold_publisher_books
set sample_type = case
    when sample_mode = 'none' then 'none'
    else 'percent'
end
where sample_type = 'percent' and sample_mode = 'none';

-- ---------------------------------------------------------------------------
-- Price readers
-- ---------------------------------------------------------------------------

create or replace function pagefold_book_price_current(p_book_id text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'list_price_pence', coalesce(l.price, b.price_pence),
        'sale_price_pence', case when s.price is not null then s.price else null end,
        'current_price_pence', coalesce(s.price, l.price, b.price_pence),
        'on_sale', s.price is not null,
        'sale_starts_at', case when s.price is not null then s.starts_at else null end,
        'sale_ends_at', case when s.price is not null then s.ends_at else null end,
        'currency', 'gbp'
    )
    from pagefold_publisher_books b
    left join lateral (
        select p.price_pence as price
        from pagefold_book_prices p
        where p.book_id = b.id and p.kind = 'list' and p.active
        order by p.created_at desc, p.id desc
        limit 1
    ) l on true
    left join lateral (
        select p.price_pence as price, p.starts_at, p.ends_at
        from pagefold_book_prices p
        where p.book_id = b.id and p.kind = 'sale' and p.active
          and (p.starts_at is null or p.starts_at <= now())
          and (p.ends_at is null or p.ends_at > now())
        order by p.created_at desc, p.id desc
        limit 1
    ) s on true
    where b.id = p_book_id
$$;

create or replace function pagefold_book_current_price(p_book_id text) returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce((pagefold_book_price_current(p_book_id) ->> 'current_price_pence')::int, 0)
$$;

create or replace function pagefold_book_pricing_view(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    active_sale pagefold_book_prices;
    current_price jsonb;
    history jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b from pagefold_publisher_books
    where id = p_book_id and (publisher_id = caller or pagefold_is_admin());
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    current_price := pagefold_book_price_current(b.id);
    select * into active_sale from pagefold_book_prices
    where book_id = b.id and kind = 'sale' and active
    order by created_at desc, id desc limit 1;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id,
        'kind', p.kind,
        'price_pence', p.price_pence,
        'starts_at', p.starts_at,
        'ends_at', p.ends_at,
        'active', p.active,
        'created_at', p.created_at
    ) order by p.created_at desc, p.id desc), '[]'::jsonb)
    into history
    from pagefold_book_prices p
    where p.book_id = b.id;
    return jsonb_build_object(
        'book_id', b.id,
        'list_price_pence', (current_price ->> 'list_price_pence')::int,
        'sale_price_pence', active_sale.price_pence,
        'sale_starts_at', active_sale.starts_at,
        'sale_ends_at', active_sale.ends_at,
        'current_price_pence', (current_price ->> 'current_price_pence')::int,
        'on_sale', (current_price ->> 'on_sale')::boolean,
        'is_free', (current_price ->> 'current_price_pence')::int = 0,
        'sample_type', b.sample_type,
        'sample_percent', b.sample_percent,
        'sample_mode', b.sample_mode,
        'sample_chapter', b.sample_chapter,
        'preview', case when b.sample_type = 'none' then null else b.preview_json end,
        'history', history
    );
end
$$;

-- Set list price, optional sale window and sample mode. A change to an
-- approved book sends it back to review. A changed current price clears the
-- Stripe price id so the next checkout makes a fresh price.
create or replace function pagefold_book_pricing_set(
    p_book_id text,
    p_list_pence integer,
    p_sale_pence integer,
    p_sale_starts_at timestamptz,
    p_sale_ends_at timestamptz,
    p_sample_type text,
    p_sample_percent integer,
    p_preview jsonb default null,
    p_sample_chapter text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    v_list integer;
    v_sale integer;
    v_start timestamptz;
    v_end timestamptz;
    v_sample_type text;
    v_sample_percent integer;
    v_sample_mode text;
    v_old_current integer;
    v_new_current integer;
    v_changed boolean := false;
    active_sale_id text;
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
        raise exception 'this book has been removed' using errcode = 'P0001';
    end if;

    v_list := coalesce(p_list_pence, b.price_pence);
    if v_list is null or (v_list <> 0 and (v_list < 99 or v_list > 9999)) then
        raise exception 'a book price must be free (0) or between 99 and 9999 pence' using errcode = '22023';
    end if;

    v_sale := case when p_sale_pence is null or p_sale_pence = 0 then null else p_sale_pence end;
    if v_sale is not null then
        if v_list = 0 then
            raise exception 'a free book cannot have a sale price' using errcode = '22023';
        end if;
        if v_sale < 99 or v_sale > 9999 then
            raise exception 'a sale price must be between 99 and 9999 pence' using errcode = '22023';
        end if;
        if v_sale >= v_list then
            raise exception 'a sale price must be lower than the list price' using errcode = '22023';
        end if;
        v_start := coalesce(p_sale_starts_at, now());
        v_end := p_sale_ends_at;
        if v_end is not null and v_end <= v_start then
            raise exception 'a sale must end after it starts' using errcode = '22023';
        end if;
    end if;

    v_sample_type := coalesce(nullif(trim(p_sample_type), ''), b.sample_type, 'percent');
    if v_sample_type not in ('none', 'percent', 'first_chapter') then
        raise exception 'sample type must be none, percent or first_chapter' using errcode = '22023';
    end if;
    v_sample_percent := coalesce(p_sample_percent, b.sample_percent, 10);
    if v_sample_type = 'percent' then
        if v_sample_percent < 1 or v_sample_percent > 50 then
            raise exception 'a sample must be between 1 and 50 percent of the book' using errcode = '22023';
        end if;
    else
        v_sample_percent := least(greatest(v_sample_percent, 0), 100);
    end if;
    v_sample_mode := case
        when v_sample_type = 'none' then 'none'
        when b.format = 'epub' then 'server_extract'
        else 'admin_review'
    end;

    v_old_current := pagefold_book_current_price(b.id);
    v_new_current := coalesce(v_sale, v_list);
    if v_sale is not null and not (v_start <= now() and (v_end is null or v_end > now())) then
        v_new_current := v_list;
    end if;

    v_changed :=
        v_list is distinct from b.price_pence
        or v_sample_type is distinct from b.sample_type
        or v_sample_percent is distinct from b.sample_percent
        or exists (
            select 1 from pagefold_book_prices p
            where p.book_id = b.id and p.kind = 'sale' and p.active
              and (p.price_pence is distinct from v_sale
                   or p.starts_at is distinct from v_start
                   or p.ends_at is distinct from v_end)
        )
        or (v_sale is not null and not exists (
            select 1 from pagefold_book_prices p
            where p.book_id = b.id and p.kind = 'sale' and p.active
        ));

    update pagefold_book_prices
    set active = false
    where book_id = b.id and kind = 'sale' and active;
    if v_sale is not null then
        insert into pagefold_book_prices (id, book_id, kind, price_pence, starts_at, ends_at, active, created_by)
        values (
            'pr_' || left(md5('sale:' || b.id || ':' || clock_timestamp()::text || random()::text), 20),
            b.id, 'sale', v_sale, v_start, v_end, true, caller
        )
        returning id into active_sale_id;
    end if;

    update pagefold_publisher_books
    set price_pence = v_list,
        sample_type = v_sample_type,
        sample_percent = v_sample_percent,
        sample_mode = v_sample_mode,
        sample_chapter = case
            when v_sample_type = 'none' then null
            else coalesce(nullif(trim(p_sample_chapter), ''), sample_chapter)
        end,
        preview_json = coalesce(p_preview, preview_json),
        stripe_price_id = case when b.price_pence is distinct from v_list or v_old_current is distinct from v_new_current then null else stripe_price_id end,
        status = case
            when status = 'approved' and v_changed then 'pending'
            when status = 'rejected' then 'draft'
            else status
        end,
        submitted_at = case
            when status = 'approved' and v_changed then now()
            else submitted_at
        end,
        reject_reason = case when status = 'rejected' then null else reject_reason end,
        updated_at = now()
    where id = b.id;

    return pagefold_book_pricing_view(b.id);
end
$$;

-- ---------------------------------------------------------------------------
-- Storefront: sale and was price, pen names and sample metadata
-- ---------------------------------------------------------------------------

create or replace function pagefold_store_books() returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'id', b.id,
                'title', b.title,
                'author', b.author,
                'author_slug', ap.slug,
                'work_id', b.work_id,
                'work_slug', w.slug,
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
                'feedback_consent_reddit', b.feedback_consent_reddit,
                'publisher_name', coalesce(
                    nullif(u.display_name, ''),
                    nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                    'Lumcroft publisher'
                ),
                'word_count', b.word_count,
                'cover_url', '/api/v1/store/books/' || b.id || '/cover',
                'share_code', b.share_code,
                'share_url', case when b.share_code is not null
                    then '/b/' || b.share_code else null end,
                'published_at', b.published_at,
                'sample_type', b.sample_type,
                'sample_percent', b.sample_percent,
                'average_rating', coalesce((
                    select round(avg(r.stars)::numeric, 2)::float8
                    from pagefold_ratings r
                    where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
                ), 0),
                'rating_count', coalesce((
                    select count(*)::int from pagefold_ratings r
                    where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
                ), 0)
            )
            order by b.published_at desc nulls last, b.created_at desc
        ),
        '[]'::jsonb
    )
    from pagefold_publisher_books b
    join pagefold_users u on u.id = b.publisher_id
    left join auth_credentials c on c.user_id = b.publisher_id
    left join pagefold_pen_names pn on pn.id = b.pen_name_id
    left join pagefold_works w on w.id = b.work_id
    left join pagefold_author_profiles ap on ap.id = w.author_id
    cross join lateral (select pagefold_book_price_current(b.id) as p) pr
    where b.status = 'approved'
$$;

create or replace function pagefold_store_book(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
    access text;
    caller text := auth.user_id();
    owned boolean := false;
    publisher_name text;
    v_price jsonb;
    v_author text;
    v_author_slug text;
    v_work_slug text;
    v_pen_name text;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    access := pagefold_publisher_access(p_book_id);
    if access = 'none' or access = 'missing' then
        return null;
    end if;
    if caller is not null then
        select exists (
            select 1 from pagefold_purchases p
            where p.book_id = b.id and p.buyer_id = caller and p.status = 'paid'
              and p.environment = 'live'
        ) or exists (
            select 1 from pagefold_entitlements e
            where e.publisher_book_id = b.id and e.user_id = caller
              and e.revoked_at is null and e.environment = 'live'
        ) into owned;
    end if;
    select coalesce(
        nullif(u.display_name, ''),
        nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
        'Lumcroft publisher'
    ) into publisher_name
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id
    where u.id = b.publisher_id;

    v_price := pagefold_book_price_current(b.id);
    select pn.name, ap.slug, w.slug into v_pen_name, v_author_slug, v_work_slug
    from pagefold_publisher_books pb
    left join pagefold_pen_names pn on pn.id = pb.pen_name_id
    left join pagefold_works w on w.id = pb.work_id
    left join pagefold_author_profiles ap on ap.id = w.author_id
    where pb.id = b.id;
    v_author := b.author;

    return jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'author', v_author,
        'author_slug', v_author_slug,
        'work_id', b.work_id,
        'work_slug', v_work_slug,
        'description', b.description,
        'language', b.language,
        'categories', to_jsonb(b.categories),
        'tags', to_jsonb(b.tags),
        'format', b.format,
        'price_pence', (v_price ->> 'current_price_pence')::int,
        'list_price_pence', (v_price ->> 'list_price_pence')::int,
        'sale_price_pence', (v_price ->> 'sale_price_pence')::int,
        'on_sale', (v_price ->> 'on_sale')::boolean,
        'sale_ends_at', v_price ->> 'sale_ends_at',
        'is_free', (v_price ->> 'current_price_pence')::int = 0,
        'feedback_consent_reddit', b.feedback_consent_reddit,
        'publisher_id', b.publisher_id,
        'publisher_name', publisher_name,
        'word_count', b.word_count,
        'cover_url', case when b.cover_data is not null
            then '/api/v1/store/books/' || b.id || '/cover' else null end,
        'preview', case when b.sample_type = 'none' then null else b.preview_json end,
        'sample_type', b.sample_type,
        'sample_percent', b.sample_percent,
        'sample_mode', b.sample_mode,
        'sample_chapter', b.sample_chapter,
        'owned', owned,
        'can_read', access = 'full',
        'status', case when access = 'full' or pagefold_is_admin() then b.status else 'approved' end,
        'share_code', b.share_code,
        'share_url', case when b.share_code is not null
            then '/b/' || b.share_code else null end,
        'published_at', b.published_at,
        'average_rating', coalesce((
            select round(avg(r.stars)::numeric, 2)::float8
            from pagefold_ratings r
            where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
        ), 0),
        'rating_count', coalesce((
            select count(*)::int from pagefold_ratings r
            where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
        ), 0)
    );
end
$$;

create or replace function pagefold_publisher_checkout_book(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
    publisher_email_text text;
    v_price jsonb;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    select coalesce(nullif(u.email, ''), c.email, '') into publisher_email_text
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id
    where u.id = b.publisher_id;
    v_price := pagefold_book_price_current(b.id);
    return jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'publisher_id', b.publisher_id,
        'publisher_email', coalesce(publisher_email_text, ''),
        'price_pence', (v_price ->> 'current_price_pence')::int,
        'list_price_pence', (v_price ->> 'list_price_pence')::int,
        'sale_price_pence', (v_price ->> 'sale_price_pence')::int,
        'on_sale', (v_price ->> 'on_sale')::boolean,
        'status', b.status,
        'stripe_product_id', b.stripe_product_id,
        'stripe_price_id', b.stripe_price_id
    );
end
$$;
