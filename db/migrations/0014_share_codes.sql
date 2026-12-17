-- Share codes and share links for published Pagefold books.
--
-- Every approved publisher book gets one short code, made once when the book
-- is first approved and kept for the life of the book. A code is six uppercase
-- letters or digits, without the look-alike characters 0, O, 1, I and L.

alter table pagefold_publisher_books
    add column if not exists share_code text;

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'pagefold_publisher_books_share_code_check'
    ) then
        alter table pagefold_publisher_books
            add constraint pagefold_publisher_books_share_code_check
            check (share_code is null or share_code ~ '^[A-HJ-KM-NP-Z2-9]{6}$');
    end if;
end
$$;

create unique index if not exists pagefold_publisher_books_share_code_key
    on pagefold_publisher_books (share_code)
    where share_code is not null;

-- One random code from the 31-character alphabet. Offensive words are skipped.
create or replace function pagefold_generate_share_code() returns text
language plpgsql
volatile
as $$
declare
    alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    blocked constant text[] := array[
        'FUCK', 'SHIT', 'CUNT', 'DICK', 'COCK', 'PISS', 'SLUT', 'WHORE',
        'RAPE', 'NAZI', 'FAG', 'SEX', 'ASS', 'TIT', 'PORN', 'KKK', 'SPIC',
        'CHINK', 'NIG', 'JAP', 'WOP', 'DAGO', 'KIKE', 'GOOK', 'TWAT',
        'PRICK', 'ARSE', 'BOOB', 'TURD', 'CRAP', 'PENIS', 'VAGINA', 'RACIST'
    ];
    candidate text;
    i int;
    attempt int := 0;
begin
    loop
        attempt := attempt + 1;
        candidate := '';
        for i in 1..6 loop
            candidate := candidate || substr(
                alphabet,
                1 + floor(random() * length(alphabet))::int,
                1
            );
        end loop;
        if not exists (
            select 1 from unnest(blocked) as word
            where position(word in candidate) > 0
        ) then
            return candidate;
        end if;
        if attempt >= 1000 then
            raise exception 'could not generate a share code';
        end if;
    end loop;
end
$$;

-- A book gets its code the first time it becomes approved. Later edits,
-- unpublishing and republishing keep the same code.
create or replace function pagefold_publisher_share_code_trigger() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    candidate text;
    tries int := 0;
begin
    if new.status = 'approved' and new.share_code is null then
        loop
            tries := tries + 1;
            candidate := pagefold_generate_share_code();
            exit when not exists (
                select 1 from pagefold_publisher_books
                where share_code = candidate and id <> new.id
            );
            if tries >= 100 then
                raise exception 'could not generate a unique share code';
            end if;
        end loop;
        new.share_code := candidate;
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_publisher_share_code on pagefold_publisher_books;
create trigger pagefold_publisher_share_code
before insert or update on pagefold_publisher_books
for each row execute function pagefold_publisher_share_code_trigger();

-- Give every already approved book a code.
update pagefold_publisher_books
set status = status
where status = 'approved' and share_code is null;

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
                'description', b.description,
                'language', b.language,
                'categories', to_jsonb(b.categories),
                'tags', to_jsonb(b.tags),
                'format', b.format,
                'price_pence', b.price_pence,
                'is_free', b.price_pence = 0,
                'feedback_consent_reddit', b.feedback_consent_reddit,
                'publisher_name', coalesce(
                    nullif(u.display_name, ''),
                    nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                    'Pagefold publisher'
                ),
                'word_count', b.word_count,
                'cover_url', '/api/v1/store/books/' || b.id || '/cover',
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
            )
            order by b.published_at desc nulls last, b.created_at desc
        ),
        '[]'::jsonb
    )
    from pagefold_publisher_books b
    join pagefold_users u on u.id = b.publisher_id
    left join auth_credentials c on c.user_id = b.publisher_id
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
        ) into owned;
    end if;
    select coalesce(
        nullif(u.display_name, ''),
        nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
        'Pagefold publisher'
    ) into publisher_name
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id
    where u.id = b.publisher_id;

    return jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'author', b.author,
        'description', b.description,
        'language', b.language,
        'categories', to_jsonb(b.categories),
        'tags', to_jsonb(b.tags),
        'format', b.format,
        'price_pence', b.price_pence,
        'is_free', b.price_pence = 0,
        'feedback_consent_reddit', b.feedback_consent_reddit,
        'publisher_id', b.publisher_id,
        'publisher_name', publisher_name,
        'word_count', b.word_count,
        'cover_url', case when b.cover_data is not null
            then '/api/v1/store/books/' || b.id || '/cover' else null end,
        'preview', b.preview_json,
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

-- Resolve a share code to a published book. Unpublished, pending, rejected and
-- unknown codes all return null, even for the publisher or an admin.
create or replace function pagefold_store_book_by_code(p_code text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    clean text := upper(btrim(coalesce(p_code, '')));
    found_id text;
begin
    if clean !~ '^[A-HJ-KM-NP-Z2-9]{6}$' then
        return null;
    end if;
    select b.id into found_id
    from pagefold_publisher_books b
    where b.share_code = clean and b.status = 'approved';
    if not found then
        return null;
    end if;
    return pagefold_store_book(found_id);
end
$$;
