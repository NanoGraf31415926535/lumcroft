-- P4 Discovery: server side search, fair surfacing and rich public book data.
--
-- Ranking rule, published to readers in every answer:
--   1. Relevance comes first when a reader types words.
--   2. New independent authors get fair rotation: freshness and book
--      completeness (description, cover, categories, tags, sample, length,
--      series, pen name) decide the order. Popularity is capped to a tiny
--      tiebreak so an older popular book cannot bury a new complete one.
--   3. No paid placement: money never lifts a book in search or home sections.
--   4. Home section spots do not repeat the same book across sections.
--
-- Only approved publisher books are returned. Draft, pending, rejected and
-- unpublished books never appear. No base64 file or cover bytes are returned;
-- the store routes serve those under access control.

-- The shared listing rows with price, identity, sample flag, series, rating
-- and completeness scores. Security definer like the store functions.
create or replace function pagefold_discover_candidates()
returns table (
    id text,
    title text,
    author text,
    pen_name text,
    author_slug text,
    work_id text,
    work_slug text,
    description text,
    language text,
    categories text[],
    tags text[],
    format text,
    price_pence integer,
    list_price_pence integer,
    sale_price_pence integer,
    on_sale boolean,
    is_free boolean,
    word_count integer,
    cover_url text,
    share_code text,
    share_url text,
    published_at timestamptz,
    sample_type text,
    sample_percent integer,
    has_sample boolean,
    sample_title text,
    series_id text,
    series_title text,
    series_slug text,
    series_position integer,
    publisher_id text,
    publisher_name text,
    average_rating double precision,
    rating_count integer,
    paid_sales integer,
    completeness numeric,
    freshness numeric
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select
        b.id,
        b.title,
        b.author,
        pn.name,
        ap.slug,
        b.work_id,
        w.slug,
        b.description,
        b.language,
        b.categories,
        b.tags,
        b.format,
        (pr.p ->> 'current_price_pence')::int,
        (pr.p ->> 'list_price_pence')::int,
        (pr.p ->> 'sale_price_pence')::int,
        (pr.p ->> 'on_sale')::boolean,
        (pr.p ->> 'current_price_pence')::int = 0,
        b.word_count,
        case when coalesce(length(b.cover_data), 0) > 0
            then '/api/v1/store/books/' || b.id || '/cover' else null end,
        b.share_code,
        case when b.share_code is not null then '/b/' || b.share_code else null end,
        b.published_at,
        b.sample_type,
        b.sample_percent,
        b.sample_type <> 'none'
            and coalesce(jsonb_array_length(case when jsonb_typeof(b.preview_json -> 'chapters') = 'array' then b.preview_json -> 'chapters' else '[]'::jsonb end), 0) > 0,
        case when jsonb_typeof(b.preview_json -> 'chapters') = 'array'
            then b.preview_json -> 'chapters' -> 0 ->> 'title' else null end,
        ser.id,
        ser.title,
        ser.slug,
        ser.position,
        b.publisher_id,
        coalesce(
            nullif(u.display_name, ''),
            nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
            'Lumcroft publisher'
        ),
        coalesce((
            select round(avg(r.stars)::numeric, 2)::float8
            from pagefold_ratings r
            where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
        ), 0),
        coalesce((
            select count(*)::int
            from pagefold_ratings r
            where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
        ), 0),
        coalesce((
            select count(*)::int
            from pagefold_purchases pu
            where pu.publisher_id = b.publisher_id
              and pu.status = 'paid'
              and pu.environment = 'live'
        ), 0),
        least(1.0,
            (case when length(trim(coalesce(b.description, ''))) >= 200 then 0.25
                  when length(trim(coalesce(b.description, ''))) >= 40 then 0.15
                  else 0 end)
            + (case when coalesce(length(b.cover_data), 0) > 0 then 0.2 else 0 end)
            + (case when coalesce(array_length(b.categories, 1), 0) > 0 then 0.1 else 0 end)
            + (case when coalesce(array_length(b.tags, 1), 0) > 0 then 0.1 else 0 end)
            + (case when b.sample_type <> 'none'
                     and coalesce(jsonb_array_length(case when jsonb_typeof(b.preview_json -> 'chapters') = 'array' then b.preview_json -> 'chapters' else '[]'::jsonb end), 0) > 0
                then 0.15 else 0 end)
            + (case when b.word_count >= 5000 then 0.1
                    when b.word_count >= 1000 then 0.05 else 0 end)
            + (case when ser.id is not null then 0.05 else 0 end)
            + (case when pn.name is not null then 0.05 else 0 end)
        ),
        greatest(0, 1.0 - (extract(epoch from (now() - coalesce(b.published_at, b.created_at))) / 86400.0) / 90.0)
    from pagefold_publisher_books b
    join pagefold_users u on u.id = b.publisher_id
    left join auth_credentials c on c.user_id = b.publisher_id
    left join pagefold_works w on w.id = b.work_id
    left join pagefold_pen_names pn on pn.id = coalesce(b.pen_name_id, w.pen_name_id)
    left join pagefold_author_profiles ap on ap.id = w.author_id
    left join lateral (
        select s.id, s.title, s.slug, si.position
        from pagefold_series_items si
        join pagefold_series s on s.id = si.series_id
        where si.work_id = b.work_id and s.status = 'active'
        order by s.created_at, s.id
        limit 1
    ) ser on true
    cross join lateral (select pagefold_book_price_current(b.id) as p) pr
    where b.status = 'approved'
$$;

-- Token relevance: title beats author and pen name, which beat tag, category
-- and description. Empty query is neutral (0).
create or replace function pagefold_discover_match_score(
    p_query text,
    p_title text,
    p_author text,
    p_pen_name text,
    p_description text,
    p_categories text[],
    p_tags text[]
) returns numeric
language sql
immutable
as $$
    select case when trim(coalesce(p_query, '')) = '' then 0::numeric
    else
        coalesce((
            select sum(
                case when lower(coalesce(p_title, '')) = t then 10
                     when lower(coalesce(p_title, '')) like t || '%' then 7
                     when lower(coalesce(p_title, '')) like '%' || t || '%' then 4
                     else 0 end
                + case when lower(coalesce(p_author, '')) like '%' || t || '%' then 3 else 0 end
                + case when lower(coalesce(p_pen_name, '')) like '%' || t || '%' then 3 else 0 end
                + case when lower(array_to_string(coalesce(p_categories, '{}'), ' ')) like '%' || t || '%' then 2 else 0 end
                + case when lower(array_to_string(coalesce(p_tags, '{}'), ' ')) like '%' || t || '%' then 2 else 0 end
                + case when lower(coalesce(p_description, '')) like '%' || t || '%' then 1 else 0 end
            )
            from (
                select lower(token) as t
                from regexp_split_to_table(trim(coalesce(p_query, '')), '\s+') as token
                where token <> ''
            ) words
        ), 0)::numeric
        + case when lower(coalesce(p_title, '')) like '%' || lower(trim(coalesce(p_query, ''))) || '%' then 3 else 0 end
    end
$$;

-- Search and browse approved books. Matches title, author, pen name, tag,
-- category and description. Every word typed must match at least one field.
create or replace function pagefold_discover_search(
    p_query text,
    p_sort text,
    p_category text,
    p_tag text,
    p_free boolean,
    p_limit integer,
    p_offset integer
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    q text := trim(coalesce(p_query, ''));
    sort_key text := lower(trim(coalesce(p_sort, 'relevance')));
    cat text := lower(trim(coalesce(p_category, '')));
    tag text := lower(trim(coalesce(p_tag, '')));
    lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
    off integer := greatest(coalesce(p_offset, 0), 0);
    tokens text[];
    answer jsonb;
begin
    if sort_key not in ('relevance', 'newest', 'fair', 'price_low', 'price_high', 'title') then
        sort_key := 'relevance';
    end if;
    tokens := case when q = '' then '{}'::text[]
        else (select coalesce(array_agg(token), '{}'::text[])
              from regexp_split_to_table(lower(q), '\s+') as token
              where token <> '') end;

    with base as (
        select c.*,
               pagefold_discover_match_score(q, c.title, c.author, c.pen_name, c.description, c.categories, c.tags) as match_score
        from pagefold_discover_candidates() c
    ),
    filtered as (
        select * from base c
        where (q = '' or not exists (
                select 1 from unnest(tokens) as t
                where lower(concat_ws(' ', c.title, c.author, coalesce(c.pen_name, ''), c.description,
                                     array_to_string(c.categories, ' '), array_to_string(c.tags, ' ')))
                      not like '%' || t || '%'
              ))
          and (cat = '' or exists (select 1 from unnest(c.categories) as x where lower(x) = cat))
          and (tag = '' or exists (select 1 from unnest(c.tags) as x where lower(x) = tag))
          and (p_free is not true or c.is_free)
    ),
    counted as (
        select count(*)::int as total from filtered
    ),
    ordered as (
        select f.*,
               case when sort_key = 'fair'
                   then f.match_score * 2 + f.freshness * 1.2 + f.completeness
                        + least(f.rating_count, 20) * 0.005
                   else 0 end as fair_score
        from filtered f
        order by
            case when sort_key = 'relevance' then f.match_score end desc nulls last,
            case when sort_key = 'fair' then f.match_score * 2 + f.freshness * 1.2 + f.completeness + least(f.rating_count, 20) * 0.005 end desc nulls last,
            case when sort_key = 'newest' then f.published_at end desc nulls last,
            case when sort_key = 'price_low' then f.price_pence end asc nulls last,
            case when sort_key = 'price_high' then f.price_pence end desc nulls last,
            case when sort_key = 'title' then lower(f.title) end asc nulls last,
            f.id asc
        limit lim offset off
    )
    select jsonb_build_object(
        'books', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', o.id,
                'title', o.title,
                'author', o.author,
                'pen_name', o.pen_name,
                'author_slug', o.author_slug,
                'author_url', case when o.author_slug is not null then '/authors/' || o.author_slug else null end,
                'work_id', o.work_id,
                'work_slug', o.work_slug,
                'work_url', case when o.work_slug is not null then '/books/' || o.work_slug else null end,
                'description', o.description,
                'language', o.language,
                'categories', to_jsonb(o.categories),
                'tags', to_jsonb(o.tags),
                'format', o.format,
                'price_pence', o.price_pence,
                'list_price_pence', o.list_price_pence,
                'sale_price_pence', o.sale_price_pence,
                'on_sale', o.on_sale,
                'is_free', o.is_free,
                'cover_url', o.cover_url,
                'published_at', o.published_at,
                'word_count', o.word_count,
                'average_rating', o.average_rating,
                'rating_count', o.rating_count,
                'series', case when o.series_id is not null then jsonb_build_object(
                    'id', o.series_id,
                    'title', o.series_title,
                    'slug', o.series_slug,
                    'position', o.series_position,
                    'url', '/series/' || o.series_slug
                ) else null end,
                'sample_type', o.sample_type,
                'sample_percent', o.sample_percent,
                'has_sample', o.has_sample,
                'sample_title', o.sample_title,
                'sample_url', '/api/v1/discover/books/' || o.id,
                'publisher_name', o.publisher_name,
                'share_code', o.share_code,
                'share_url', o.share_url,
                'match_score', round(o.match_score, 2),
                'fair_score', round(o.fair_score, 4)
            ) order by
                case when sort_key = 'relevance' then o.match_score end desc nulls last,
                case when sort_key = 'fair' then o.fair_score end desc nulls last,
                case when sort_key = 'newest' then o.published_at end desc nulls last,
                case when sort_key = 'price_low' then o.price_pence end asc nulls last,
                case when sort_key = 'price_high' then o.price_pence end desc nulls last,
                case when sort_key = 'title' then lower(o.title) end asc nulls last,
                o.id asc)
            from ordered o
        ), '[]'::jsonb),
        'total', (select total from counted),
        'limit', lim,
        'offset', off,
        'sort', sort_key,
        'query', q,
        'category', nullif(cat, ''),
        'tag', nullif(tag, ''),
        'free_only', p_free is true,
        'ranking', jsonb_build_object(
            'rule', 'Relevance comes first. New independent authors get fair rotation from freshness and completeness. Popularity is capped to a tiny tiebreak. No paid placement.',
            'relevance_first', true,
            'freshness_days', 90,
            'popularity_cap', 20,
            'popularity_weight', 0.005,
            'no_paid_placement', true
        )
    ) into answer;
    return answer;
end
$$;

-- Home section spots: new releases, fresh independent voices and hidden gems.
-- A book appears in at most one section. Fresh voices rotate each ISO week so
-- the same small set of new authors does not hold the spot forever.
create or replace function pagefold_discover_home() returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    used text[] := '{}';
    rel jsonb := '[]'::jsonb;
    fresh jsonb := '[]'::jsonb;
    gems jsonb := '[]'::jsonb;
    cats jsonb := '[]'::jsonb;
    week_key text := to_char(now(), 'IYYY-IW');
begin
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.title, 'author', x.author, 'pen_name', x.pen_name,
        'author_slug', x.author_slug,
        'author_url', case when x.author_slug is not null then '/authors/' || x.author_slug else null end,
        'work_slug', x.work_slug,
        'description', x.description, 'categories', to_jsonb(x.categories), 'tags', to_jsonb(x.tags),
        'format', x.format, 'price_pence', x.price_pence, 'list_price_pence', x.list_price_pence,
        'sale_price_pence', x.sale_price_pence, 'on_sale', x.on_sale, 'is_free', x.is_free,
        'cover_url', x.cover_url, 'published_at', x.published_at, 'word_count', x.word_count,
        'average_rating', x.average_rating, 'rating_count', x.rating_count,
        'series', case when x.series_id is not null then jsonb_build_object(
            'id', x.series_id, 'title', x.series_title, 'slug', x.series_slug,
            'position', x.series_position, 'url', '/series/' || x.series_slug) else null end,
        'has_sample', x.has_sample, 'sample_title', x.sample_title,
        'sample_type', x.sample_type, 'sample_percent', x.sample_percent,
        'sample_url', '/api/v1/discover/books/' || x.id,
        'publisher_name', x.publisher_name, 'share_code', x.share_code, 'share_url', x.share_url,
        'freshness', round(x.freshness, 4), 'completeness', round(x.completeness, 4)
    ) order by x.published_at desc nulls last, x.completeness desc, x.id), '[]'::jsonb)
    into rel
    from (
        select c.* from pagefold_discover_candidates() c
        where c.published_at is not null
        order by c.published_at desc nulls last, c.completeness desc, c.id
        limit 6
    ) x;
    used := used || coalesce((select array_agg(e ->> 'id') from jsonb_array_elements(rel) e), '{}'::text[]);

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.title, 'author', x.author, 'pen_name', x.pen_name,
        'author_slug', x.author_slug,
        'author_url', case when x.author_slug is not null then '/authors/' || x.author_slug else null end,
        'work_slug', x.work_slug,
        'description', x.description, 'categories', to_jsonb(x.categories), 'tags', to_jsonb(x.tags),
        'format', x.format, 'price_pence', x.price_pence, 'list_price_pence', x.list_price_pence,
        'sale_price_pence', x.sale_price_pence, 'on_sale', x.on_sale, 'is_free', x.is_free,
        'cover_url', x.cover_url, 'published_at', x.published_at, 'word_count', x.word_count,
        'average_rating', x.average_rating, 'rating_count', x.rating_count,
        'series', case when x.series_id is not null then jsonb_build_object(
            'id', x.series_id, 'title', x.series_title, 'slug', x.series_slug,
            'position', x.series_position, 'url', '/series/' || x.series_slug) else null end,
        'has_sample', x.has_sample, 'sample_title', x.sample_title,
        'sample_type', x.sample_type, 'sample_percent', x.sample_percent,
        'sample_url', '/api/v1/discover/books/' || x.id,
        'publisher_name', x.publisher_name, 'share_code', x.share_code, 'share_url', x.share_url,
        'freshness', round(x.freshness, 4), 'completeness', round(x.completeness, 4)
    ) order by x.pick_score desc, substr(md5(x.id || week_key), 1, 8), x.id), '[]'::jsonb)
    into fresh
    from (
        select c.*,
               c.freshness * 0.5 + c.completeness * 0.4 as pick_score
        from pagefold_discover_candidates() c
        where c.paid_sales <= 2
          and c.published_at is not null
          and c.published_at >= now() - interval '120 days'
          and c.completeness >= 0.4
          and not (c.id = any(used))
        order by c.freshness * 0.5 + c.completeness * 0.4 desc,
                 substr(md5(c.id || week_key), 1, 8), c.id
        limit 6
    ) x;
    used := used || coalesce((select array_agg(e ->> 'id') from jsonb_array_elements(fresh) e), '{}'::text[]);

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.title, 'author', x.author, 'pen_name', x.pen_name,
        'author_slug', x.author_slug,
        'author_url', case when x.author_slug is not null then '/authors/' || x.author_slug else null end,
        'work_slug', x.work_slug,
        'description', x.description, 'categories', to_jsonb(x.categories), 'tags', to_jsonb(x.tags),
        'format', x.format, 'price_pence', x.price_pence, 'list_price_pence', x.list_price_pence,
        'sale_price_pence', x.sale_price_pence, 'on_sale', x.on_sale, 'is_free', x.is_free,
        'cover_url', x.cover_url, 'published_at', x.published_at, 'word_count', x.word_count,
        'average_rating', x.average_rating, 'rating_count', x.rating_count,
        'series', case when x.series_id is not null then jsonb_build_object(
            'id', x.series_id, 'title', x.series_title, 'slug', x.series_slug,
            'position', x.series_position, 'url', '/series/' || x.series_slug) else null end,
        'has_sample', x.has_sample, 'sample_title', x.sample_title,
        'sample_type', x.sample_type, 'sample_percent', x.sample_percent,
        'sample_url', '/api/v1/discover/books/' || x.id,
        'publisher_name', x.publisher_name, 'share_code', x.share_code, 'share_url', x.share_url,
        'freshness', round(x.freshness, 4), 'completeness', round(x.completeness, 4)
    ) order by x.completeness desc, substr(md5(x.id || week_key), 1, 8), x.id), '[]'::jsonb)
    into gems
    from (
        select c.* from pagefold_discover_candidates() c
        where c.rating_count < 3
          and c.completeness >= 0.6
          and c.published_at is not null
          and c.published_at <= now() - interval '7 days'
          and not (c.id = any(used))
        order by c.completeness desc, substr(md5(c.id || week_key), 1, 8), c.id
        limit 6
    ) x;

    select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'count', t.cnt) order by t.cnt desc, t.name), '[]'::jsonb)
    into cats
    from (
        select cat as name, count(*)::int as cnt
        from pagefold_discover_candidates() c
        cross join lateral unnest(c.categories) as cat
        where trim(cat) <> ''
        group by cat
    ) t;

    return jsonb_build_object(
        'sections', jsonb_build_object(
            'new_releases', rel,
            'fresh_voices', fresh,
            'hidden_gems', gems
        ),
        'categories', cats,
        'rotation_week', week_key,
        'ranking', jsonb_build_object(
            'rule', 'Home spots share no book twice. New releases are newest complete books. Fresh voices are recent complete books from independent authors with at most two paid sales, rotated each week. Hidden gems are complete older books with fewer than three ratings. No paid placement.',
            'fresh_voice_sales_limit', 2,
            'fresh_voice_days', 120,
            'hidden_gem_rating_limit', 3,
            'rotation', 'weekly',
            'no_paid_placement', true
        )
    );
end
$$;

-- Rich public book page built only from stored rows. Approved books are
-- public; the owner and an admin can still see their own unapproved book.
-- A paid book carries its stored preview sample to signed-out visitors; a free
-- approved book is readable and names its content route. No placeholders.
create or replace function pagefold_discover_book(p_book_id text) returns jsonb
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
    sample jsonb;
    series jsonb;
    ap_slug text;
    work_slug text;
    pen text;
    publisher_name text;
    v_price jsonb;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    access := pagefold_publisher_access(p_book_id);
    if access in ('none', 'missing') then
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

    sample := case when b.sample_type = 'none' then null
        else nullif(case when jsonb_typeof(b.preview_json -> 'chapters') = 'array'
            then b.preview_json else null end, '{}'::jsonb) end;

    select coalesce(
        nullif(u.display_name, ''),
        nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
        'Lumcroft publisher'
    ) into publisher_name
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id
    where u.id = b.publisher_id;

    v_price := pagefold_book_price_current(b.id);

    select ap.slug, w.slug, pn.name
    into ap_slug, work_slug, pen
    from pagefold_works w
    left join pagefold_author_profiles ap on ap.id = w.author_id
    left join pagefold_pen_names pn on pn.id = coalesce(b.pen_name_id, w.pen_name_id)
    where w.id = b.work_id
    limit 1;

    if pen is null and b.pen_name_id is not null then
        select name into pen from pagefold_pen_names where id = b.pen_name_id;
    end if;

    select jsonb_build_object(
        'id', s.id,
        'title', s.title,
        'slug', s.slug,
        'description', s.description,
        'url', '/series/' || s.slug,
        'position', si.position,
        'items', coalesce((
            select jsonb_agg(jsonb_build_object(
                'work_id', w2.id,
                'title', w2.title,
                'slug', w2.slug,
                'position', si2.position,
                'status', w2.status,
                'book_id', (
                    select pb2.id from pagefold_publisher_books pb2
                    where pb2.work_id = w2.id and pb2.status = 'approved'
                    order by pb2.published_at desc nulls last, pb2.id
                    limit 1
                )
            ) order by si2.position, w2.id)
            from pagefold_series_items si2
            join pagefold_works w2 on w2.id = si2.work_id
            where si2.series_id = s.id
        ), '[]'::jsonb)
    ) into series
    from pagefold_series_items si
    join pagefold_series s on s.id = si.series_id
    where si.work_id = b.work_id and s.status = 'active'
    order by s.created_at, s.id
    limit 1;

    return jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'author', b.author,
        'pen_name', pen,
        'author_slug', ap_slug,
        'author_url', case when ap_slug is not null then '/authors/' || ap_slug else null end,
        'work_id', b.work_id,
        'work_slug', work_slug,
        'work_url', case when work_slug is not null then '/books/' || work_slug else null end,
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
        'currency', 'gbp',
        'cover_url', case when coalesce(length(b.cover_data), 0) > 0
            then '/api/v1/store/books/' || b.id || '/cover' else null end,
        'word_count', b.word_count,
        'publisher_id', b.publisher_id,
        'publisher_name', publisher_name,
        'series', series,
        'preview', sample,
        'sample', sample,
        'has_sample', sample is not null,
        'sample_type', b.sample_type,
        'sample_percent', b.sample_percent,
        'sample_mode', b.sample_mode,
        'sample_chapter', b.sample_chapter,
        'verified', b.validation_status = 'passed',
        'validation_status', b.validation_status,
        'owned', owned,
        'can_read', access = 'full',
        'access', access,
        'content_url', case when access = 'full' then '/api/v1/store/books/' || b.id || '/content' else null end,
        'share_code', b.share_code,
        'share_url', case when b.share_code is not null then '/b/' || b.share_code else null end,
        'published_at', b.published_at,
        'average_rating', coalesce((
            select round(avg(r.stars)::numeric, 2)::float8
            from pagefold_ratings r
            where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
        ), 0),
        'rating_count', coalesce((
            select count(*)::int
            from pagefold_ratings r
            where r.book_id = 'store:pub-' || b.id || '.' || b.format and r.stars > 0
        ), 0)
    );
end
$$;
