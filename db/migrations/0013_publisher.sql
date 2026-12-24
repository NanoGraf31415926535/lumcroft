-- Publisher role, publishing, moderation, paid books and the monthly split.
--
-- One account is a reader, a publisher or an admin. Existing admins stay
-- admin and every other existing account becomes a reader. A client can only
-- ask for reader or publisher at sign up; the admin flag still comes from the
-- listed admin emails and never from a request body.
--
-- Publisher books live in pagefold_publisher_books, with the EPUB or PDF file
-- stored as base64. Paid books are sold once through Stripe Checkout; a paid
-- purchase is only ever written after a signed Stripe webhook. The month
-- report splits the net revenue (gross minus Stripe fees minus refunds) 50/50
-- between the publisher and Lumcroft.

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------

alter table pagefold_users
    add column if not exists role text not null default 'reader';

alter table pagefold_users
    add column if not exists display_name text;

do $$
begin
    if not exists (
        select 1 from pg_constraint where conname = 'pagefold_users_role_check'
    ) then
        alter table pagefold_users
            add constraint pagefold_users_role_check
            check (role in ('reader', 'publisher', 'admin'));
    end if;
end
$$;

update pagefold_users
set role = 'admin'
where is_admin = true and role <> 'admin';

update pagefold_users
set role = 'reader'
where is_admin = false and role = 'admin';

-- The admin email list sets the role too. A listed email is always admin, and
-- an admin row always carries the admin role.
create or replace function pagefold_users_admin_email() returns trigger
language plpgsql
as $$
begin
    if tg_op = 'INSERT' or new.email is distinct from old.email then
        if lower(trim(coalesce(new.email, ''))) in (
            'artemsakhnyuk33@gmail.com',
            'artem.krvna@gmail.com'
        ) then
            new.is_admin := true;
        end if;
    end if;
    if new.is_admin then
        new.role := 'admin';
    elsif new.role = 'admin' then
        new.is_admin := true;
    end if;
    if new.role is null or new.role not in ('reader', 'publisher', 'admin') then
        raise exception 'unknown role' using errcode = '22023';
    end if;
    if length(coalesce(new.display_name, '')) > 80 then
        new.display_name := left(new.display_name, 80);
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_users_admin_email on pagefold_users;
create trigger pagefold_users_admin_email
before insert or update of email, is_admin, role, display_name on pagefold_users
for each row execute function pagefold_users_admin_email();

-- The session row keeps the admin flag it was made with; add the role too so
-- the sign in answer and the live check can both name it.
alter table auth_sessions add column if not exists role text not null default 'reader';
update auth_sessions s
set role = coalesce(u.role, 'reader')
from pagefold_users u
where u.id = s.user_id;

-- ---------------------------------------------------------------------------
-- Helper functions (security definer, so they can read the caller's row)
-- ---------------------------------------------------------------------------

create or replace function pagefold_is_admin() returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(
        (select u.is_admin from pagefold_users u where u.id = auth.user_id()),
        false
    )
$$;

create or replace function pagefold_current_role() returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(
        (select case when u.is_admin then 'admin' else u.role end
         from pagefold_users u where u.id = auth.user_id()),
        'reader'
    )
$$;

create or replace function pagefold_is_publisher() returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select pagefold_current_role() in ('publisher', 'admin')
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists pagefold_publisher_terms (
    user_id text primary key references pagefold_users (id) on delete cascade,
    version text not null,
    accepted_at timestamptz not null default now()
);

create table if not exists pagefold_publisher_books (
    id text primary key,
    publisher_id text not null references pagefold_users (id) on delete cascade,
    title text not null,
    author text not null,
    description text not null default '',
    language text not null default 'en',
    categories text[] not null default '{}',
    tags text[] not null default '{}',
    cover_type text,
    cover_data text,
    format text not null check (format in ('epub', 'pdf')),
    file_name text not null,
    file_size integer not null default 0,
    file_sha256 text not null default '',
    file_data text not null,
    document_json jsonb not null default '{}'::jsonb,
    preview_json jsonb not null default '{}'::jsonb,
    word_count integer not null default 0,
    price_pence integer not null default 0
        check (price_pence = 0 or (price_pence >= 99 and price_pence <= 9999)),
    feedback_consent_reddit boolean not null default false,
    status text not null default 'draft'
        check (status in ('draft', 'pending', 'approved', 'rejected', 'unpublished')),
    reject_reason text,
    stripe_product_id text,
    stripe_price_id text,
    submitted_at timestamptz,
    reviewed_at timestamptz,
    reviewed_by text,
    published_at timestamptz,
    unpublished_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists pagefold_publisher_books_publisher
    on pagefold_publisher_books (publisher_id);
create index if not exists pagefold_publisher_books_status
    on pagefold_publisher_books (status);

create table if not exists pagefold_purchases (
    id text primary key,
    book_id text not null references pagefold_publisher_books (id) on delete cascade,
    buyer_id text not null references pagefold_users (id) on delete cascade,
    publisher_id text not null references pagefold_users (id) on delete cascade,
    amount_pence integer not null check (amount_pence >= 0),
    currency text not null default 'gbp',
    stripe_checkout_session_id text,
    stripe_payment_intent_id text,
    stripe_price_id text,
    stripe_fee_pence integer not null default 0 check (stripe_fee_pence >= 0),
    stripe_refund_id text,
    stripe_event_id text,
    status text not null default 'pending'
        check (status in ('pending', 'paid', 'refunded', 'disputed')),
    refund_note text,
    created_at timestamptz not null default now(),
    paid_at timestamptz,
    refunded_at timestamptz,
    refunded_by text
);

create unique index if not exists pagefold_purchases_one_paid
    on pagefold_purchases (book_id, buyer_id)
    where status = 'paid';
create index if not exists pagefold_purchases_book on pagefold_purchases (book_id);
create index if not exists pagefold_purchases_buyer on pagefold_purchases (buyer_id);
create index if not exists pagefold_purchases_publisher on pagefold_purchases (publisher_id);
create index if not exists pagefold_purchases_session on pagefold_purchases (stripe_checkout_session_id);
create index if not exists pagefold_purchases_intent on pagefold_purchases (stripe_payment_intent_id);

create table if not exists pagefold_publisher_payouts (
    publisher_id text not null references pagefold_users (id) on delete cascade,
    month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    status text not null default 'pending' check (status in ('pending', 'paid')),
    reference text,
    paid_at timestamptz,
    paid_by text,
    updated_at timestamptz not null default now(),
    primary key (publisher_id, month)
);

create table if not exists pagefold_publisher_events (
    id bigserial primary key,
    book_id text not null references pagefold_publisher_books (id) on delete cascade,
    kind text not null check (kind in ('preview', 'view')),
    user_id text,
    created_at timestamptz not null default now()
);

create index if not exists pagefold_publisher_events_book
    on pagefold_publisher_events (book_id, kind);

create table if not exists pagefold_admin_audit (
    id bigserial primary key,
    actor_id text,
    action text not null,
    target text not null default '',
    detail jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists pagefold_admin_audit_created on pagefold_admin_audit (created_at);

-- Row level security on every new pagefold_* table.
alter table pagefold_publisher_terms enable row level security;
alter table pagefold_publisher_terms force row level security;
drop policy if exists pagefold_publisher_terms_owner on pagefold_publisher_terms;
create policy pagefold_publisher_terms_owner on pagefold_publisher_terms
    for all using (user_id = auth.user_id() or pagefold_is_admin())
    with check (user_id = auth.user_id() or pagefold_is_admin());

alter table pagefold_publisher_books enable row level security;
alter table pagefold_publisher_books force row level security;
drop policy if exists pagefold_publisher_books_owner on pagefold_publisher_books;
create policy pagefold_publisher_books_owner on pagefold_publisher_books
    for all using (publisher_id = auth.user_id() or pagefold_is_admin())
    with check (publisher_id = auth.user_id() or pagefold_is_admin());

alter table pagefold_purchases enable row level security;
alter table pagefold_purchases force row level security;
drop policy if exists pagefold_purchases_owner on pagefold_purchases;
create policy pagefold_purchases_owner on pagefold_purchases
    for all using (
        buyer_id = auth.user_id()
        or publisher_id = auth.user_id()
        or pagefold_is_admin()
    )
    with check (pagefold_is_admin());

alter table pagefold_publisher_payouts enable row level security;
alter table pagefold_publisher_payouts force row level security;
drop policy if exists pagefold_publisher_payouts_owner on pagefold_publisher_payouts;
create policy pagefold_publisher_payouts_owner on pagefold_publisher_payouts
    for all using (publisher_id = auth.user_id() or pagefold_is_admin())
    with check (pagefold_is_admin());

alter table pagefold_publisher_events enable row level security;
alter table pagefold_publisher_events force row level security;
drop policy if exists pagefold_publisher_events_owner on pagefold_publisher_events;
create policy pagefold_publisher_events_owner on pagefold_publisher_events
    for all using (
        pagefold_is_admin()
        or exists (
            select 1 from pagefold_publisher_books b
            where b.id = book_id and b.publisher_id = auth.user_id()
        )
    )
    with check (pagefold_is_admin());

alter table pagefold_admin_audit enable row level security;
alter table pagefold_admin_audit force row level security;
drop policy if exists pagefold_admin_audit_owner on pagefold_admin_audit;
create policy pagefold_admin_audit_owner on pagefold_admin_audit
    for all using (pagefold_is_admin())
    with check (pagefold_is_admin());

-- ---------------------------------------------------------------------------
-- Publisher onboarding
-- ---------------------------------------------------------------------------

create or replace function pagefold_publisher_terms_accept(
    p_version text,
    p_display_name text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean_name text;
    saved pagefold_publisher_terms;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if not pagefold_is_publisher() then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    if coalesce(trim(p_version), '') = '' or length(p_version) > 40 then
        raise exception 'a terms version is needed' using errcode = '22023';
    end if;
    clean_name := left(regexp_replace(coalesce(p_display_name, ''), '[[:cntrl:]]', '', 'g'), 80);
    clean_name := trim(clean_name);

    insert into pagefold_publisher_terms (user_id, version, accepted_at)
    values (caller, p_version, now())
    on conflict (user_id) do update set
        version = excluded.version,
        accepted_at = now()
    returning * into saved;

    if clean_name <> '' then
        update pagefold_users set display_name = clean_name where id = caller;
    elsif coalesce((select nullif(trim(display_name), '') from pagefold_users where id = caller), '') = '' then
        update pagefold_users
        set display_name = coalesce(
            nullif(split_part(coalesce((select email from pagefold_users where id = caller), ''), '@', 1), ''),
            nullif(split_part(coalesce((select email from auth_credentials where user_id = caller), ''), '@', 1), ''),
            'Publisher'
        )
        where id = caller;
    end if;

    return jsonb_build_object(
        'accepted', true,
        'version', saved.version,
        'accepted_at', saved.accepted_at,
        'display_name', (select display_name from pagefold_users where id = caller)
    );
end
$$;

create or replace function pagefold_publisher_profile() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    u pagefold_users;
    t pagefold_publisher_terms;
    email_text text;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into u from pagefold_users where id = caller;
    if not found then
        raise exception 'no such account' using errcode = '28000';
    end if;
    select * into t from pagefold_publisher_terms where user_id = caller;
    select c.email into email_text from auth_credentials c where c.user_id = caller;
    return jsonb_build_object(
        'id', u.id,
        'email', coalesce(nullif(u.email, ''), email_text, ''),
        'role', case when u.is_admin then 'admin' else u.role end,
        'is_admin', u.is_admin,
        'display_name', coalesce(nullif(u.display_name, ''), nullif(split_part(coalesce(nullif(u.email, ''), email_text, ''), '@', 1), ''), ''),
        'terms_accepted', t.user_id is not null,
        'terms_version', t.version,
        'terms_accepted_at', t.accepted_at
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Storefront access and content gating
-- ---------------------------------------------------------------------------

create or replace function pagefold_publisher_checkout_book(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
    buyer_email text;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    select coalesce(nullif(u.email, ''), c.email, '') into buyer_email
    from pagefold_users u
    left join auth_credentials c on c.user_id = u.id
    where u.id = b.publisher_id;
    return jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'publisher_id', b.publisher_id,
        'publisher_email', coalesce(buyer_email, ''),
        'price_pence', b.price_pence,
        'status', b.status,
        'stripe_product_id', b.stripe_product_id,
        'stripe_price_id', b.stripe_price_id
    );
end
$$;

-- How much of one publisher book the caller may read:
--   full    - the publisher, an admin, a paid buyer, or anyone for an approved free book
--   preview - any visitor for an approved paid book
--   none    - otherwise (draft, pending, rejected, unpublished)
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
        ) into bought;
        if bought then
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

create or replace function pagefold_publisher_talk_policy(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    return jsonb_build_object(
        'id', b.id,
        'status', b.status,
        'allowed', b.feedback_consent_reddit,
        'title', b.title,
        'author', b.author
    );
end
$$;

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
                    'Lumcroft publisher'
                ),
                'word_count', b.word_count,
                'cover_url', '/api/v1/store/books/' || b.id || '/cover',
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
        'Lumcroft publisher'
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

create or replace function pagefold_publisher_content(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
    access text;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    access := pagefold_publisher_access(p_book_id);
    if access = 'full' then
        return jsonb_build_object(
            'book_id', b.id,
            'full', true,
            'document', b.document_json,
            'preview', b.preview_json
        );
    end if;
    if access = 'preview' then
        return jsonb_build_object(
            'book_id', b.id,
            'full', false,
            'preview', b.preview_json
        );
    end if;
    return null;
end
$$;

create or replace function pagefold_publisher_file(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
begin
    if pagefold_publisher_access(p_book_id) <> 'full' then
        return null;
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        return null;
    end if;
    return jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'format', b.format,
        'file_name', b.file_name,
        'file_sha256', b.file_sha256,
        'file_data', b.file_data
    );
end
$$;

create or replace function pagefold_publisher_cover(p_book_id text) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
begin
    if pagefold_publisher_access(p_book_id) in ('none', 'missing') then
        return null;
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found or b.cover_data is null then
        return null;
    end if;
    return jsonb_build_object('cover_type', b.cover_type, 'cover_data', b.cover_data);
end
$$;

create or replace function pagefold_publisher_events_track(p_book_id text, p_kind text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    b_status text;
begin
    if p_kind not in ('preview', 'view') then
        raise exception 'unknown event' using errcode = '22023';
    end if;
    select status into b_status from pagefold_publisher_books where id = p_book_id;
    if not found or b_status <> 'approved' then
        return jsonb_build_object('tracked', false);
    end if;
    insert into pagefold_publisher_events (book_id, kind, user_id)
    values (p_book_id, p_kind, auth.user_id());
    return jsonb_build_object('tracked', true);
end
$$;

-- ---------------------------------------------------------------------------
-- Purchases
-- ---------------------------------------------------------------------------

create or replace function pagefold_purchase_pending(
    p_id text,
    p_book_id text,
    p_buyer_id text,
    p_amount integer,
    p_currency text,
    p_session_id text,
    p_price_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    saved pagefold_purchases;
begin
    if caller is null or caller <> p_buyer_id then
        raise exception 'buyer only' using errcode = '42501';
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    insert into pagefold_purchases (
        id, book_id, buyer_id, publisher_id, amount_pence, currency,
        stripe_checkout_session_id, stripe_price_id, status
    ) values (
        p_id, p_book_id, p_buyer_id, b.publisher_id, p_amount, lower(p_currency),
        p_session_id, p_price_id, 'pending'
    )
    on conflict (id) do update set
        stripe_checkout_session_id = excluded.stripe_checkout_session_id,
        stripe_price_id = excluded.stripe_price_id,
        amount_pence = excluded.amount_pence
    returning * into saved;
    return jsonb_build_object('id', saved.id, 'status', saved.status);
end
$$;

create or replace function pagefold_purchase_paid(
    p_purchase_id text,
    p_session_id text,
    p_payment_intent text,
    p_amount integer,
    p_currency text,
    p_fee integer,
    p_event_id text,
    p_book_id text,
    p_buyer_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
    existing text;
    saved pagefold_purchases;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;

    select id into existing
    from pagefold_purchases
    where book_id = p_book_id and buyer_id = p_buyer_id and status = 'paid'
    limit 1;

    if existing is not null and existing <> p_purchase_id then
        delete from pagefold_purchases where id = p_purchase_id and status = 'pending';
        return jsonb_build_object('purchase_id', existing, 'duplicate', true);
    end if;

    begin
        insert into pagefold_purchases (
            id, book_id, buyer_id, publisher_id, amount_pence, currency,
            stripe_checkout_session_id, stripe_payment_intent_id,
            stripe_fee_pence, stripe_event_id, status, paid_at
        ) values (
            p_purchase_id, p_book_id, p_buyer_id, b.publisher_id, p_amount, lower(p_currency),
            p_session_id, p_payment_intent, greatest(0, coalesce(p_fee, 0)),
            p_event_id, 'paid', now()
        )
        on conflict (id) do update set
            status = 'paid',
            paid_at = coalesce(pagefold_purchases.paid_at, now()),
            stripe_checkout_session_id = coalesce(excluded.stripe_checkout_session_id, pagefold_purchases.stripe_checkout_session_id),
            stripe_payment_intent_id = coalesce(excluded.stripe_payment_intent_id, pagefold_purchases.stripe_payment_intent_id),
            stripe_fee_pence = greatest(pagefold_purchases.stripe_fee_pence, excluded.stripe_fee_pence),
            stripe_event_id = excluded.stripe_event_id,
            amount_pence = excluded.amount_pence,
            currency = excluded.currency,
            refunded_at = null,
            refunded_by = null
        returning * into saved;
    exception when unique_violation then
        select * into saved from pagefold_purchases
        where book_id = p_book_id and buyer_id = p_buyer_id and status = 'paid'
        limit 1;
        return jsonb_build_object('purchase_id', saved.id, 'duplicate', true);
    end;

    return jsonb_build_object('purchase_id', saved.id, 'duplicate', false);
end
$$;

create or replace function pagefold_purchase_has(p_book_id text) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists (
        select 1 from pagefold_purchases p
        where p.book_id = p_book_id
          and p.buyer_id = auth.user_id()
          and p.status = 'paid'
    )
$$;

create or replace function pagefold_purchase_by_session(p_session_id text) returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select to_jsonb(p) from pagefold_purchases p
    where p.stripe_checkout_session_id = p_session_id
    limit 1
$$;

create or replace function pagefold_purchase_refund_from_stripe(
    p_payment_intent text,
    p_status text,
    p_refund_id text,
    p_refunded boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    saved pagefold_purchases;
begin
    if p_status not in ('refunded', 'disputed', 'paid') then
        raise exception 'unknown purchase status' using errcode = '22023';
    end if;
    if p_status = 'paid' and not p_refunded then
        return jsonb_build_object('updated', false);
    end if;
    update pagefold_purchases
    set status = p_status,
        refunded_at = case when p_status in ('refunded', 'disputed') then now() else refunded_at end,
        stripe_refund_id = coalesce(p_refund_id, stripe_refund_id)
    where stripe_payment_intent_id = p_payment_intent
      and status in ('paid', 'refunded', 'disputed')
    returning * into saved;
    return jsonb_build_object('updated', saved.id is not null, 'purchase_id', saved.id);
end
$$;

create or replace function pagefold_admin_purchase_get(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    return (
        select to_jsonb(p) from pagefold_purchases p where p.id = p_id
    );
end
$$;

create or replace function pagefold_admin_refund_purchase(
    p_id text,
    p_note text,
    p_stripe_refund_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    p pagefold_purchases;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    select * into p from pagefold_purchases where id = p_id for update;
    if not found then
        raise exception 'no such purchase' using errcode = 'P0002';
    end if;
    if p.status <> 'paid' then
        raise exception 'purchase is not paid' using errcode = 'P0001';
    end if;
    update pagefold_purchases
    set status = 'refunded',
        refunded_at = now(),
        refunded_by = caller,
        refund_note = left(coalesce(p_note, ''), 500),
        stripe_refund_id = coalesce(p_stripe_refund_id, stripe_refund_id)
    where id = p_id
    returning * into p;

    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (caller, 'refund_purchase', p.id, jsonb_build_object(
        'book_id', p.book_id, 'buyer_id', p.buyer_id, 'amount_pence', p.amount_pence,
        'note', left(coalesce(p_note, ''), 500)
    ));
    return to_jsonb(p);
end
$$;

create or replace function pagefold_admin_stripe_set(
    p_book_id text,
    p_product_id text,
    p_price_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id for update;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    if not (pagefold_is_admin() or (b.status = 'approved' and b.price_pence > 0)) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    update pagefold_publisher_books
    set stripe_product_id = p_product_id,
        stripe_price_id = p_price_id,
        updated_at = now()
    where id = p_book_id
    returning * into b;

    if pagefold_is_admin() then
        insert into pagefold_admin_audit (actor_id, action, target, detail)
        values (caller, 'stripe_product', b.id, jsonb_build_object(
            'product_id', p_product_id, 'price_id', p_price_id
        ));
    end if;
    return jsonb_build_object(
        'book_id', b.id, 'stripe_product_id', b.stripe_product_id,
        'stripe_price_id', b.stripe_price_id
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Moderation and audit
-- ---------------------------------------------------------------------------

create or replace function pagefold_admin_review_book(
    p_book_id text,
    p_action text,
    p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    clean_reason text;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id for update;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;
    if b.status <> 'pending' then
        raise exception 'book is not waiting for review' using errcode = 'P0001';
    end if;
    if p_action = 'approve' then
        update pagefold_publisher_books
        set status = 'approved',
            reject_reason = null,
            reviewed_at = now(),
            reviewed_by = caller,
            published_at = coalesce(published_at, now()),
            unpublished_at = null,
            updated_at = now()
        where id = p_book_id
        returning * into b;
        insert into pagefold_admin_audit (actor_id, action, target, detail)
        values (caller, 'approve_book', b.id, jsonb_build_object('title', b.title));
    elsif p_action = 'reject' then
        clean_reason := left(trim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g')), 500);
        if clean_reason = '' then
            raise exception 'a reason is needed' using errcode = '22023';
        end if;
        update pagefold_publisher_books
        set status = 'rejected',
            reject_reason = clean_reason,
            reviewed_at = now(),
            reviewed_by = caller,
            updated_at = now()
        where id = p_book_id
        returning * into b;
        insert into pagefold_admin_audit (actor_id, action, target, detail)
        values (caller, 'reject_book', b.id, jsonb_build_object('title', b.title, 'reason', clean_reason));
    else
        raise exception 'unknown review action' using errcode = '22023';
    end if;

    return jsonb_build_object(
        'id', b.id, 'status', b.status, 'reject_reason', b.reject_reason,
        'reviewed_at', b.reviewed_at, 'reviewed_by', b.reviewed_by
    );
end
$$;

create or replace function pagefold_admin_audit_write(
    p_action text,
    p_target text,
    p_detail jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    made pagefold_admin_audit;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (caller, left(p_action, 80), left(coalesce(p_target, ''), 200), coalesce(p_detail, '{}'::jsonb))
    returning * into made;
    return jsonb_build_object('id', made.id);
end
$$;

create or replace function pagefold_admin_audit_list() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', a.id, 'actor_id', a.actor_id, 'action', a.action,
            'target', a.target, 'detail', a.detail, 'created_at', a.created_at
        ) order by a.created_at desc, a.id desc)
        from (
            select * from pagefold_admin_audit order by created_at desc, id desc limit 100
        ) a
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Monthly payout report and mark as paid
-- ---------------------------------------------------------------------------

create or replace function pagefold_admin_mark_payout(
    p_publisher_id text,
    p_month text,
    p_reference text,
    p_paid_on date
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    clean_ref text;
    saved pagefold_publisher_payouts;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    if p_month is null or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
        raise exception 'bad month' using errcode = '22007';
    end if;
    clean_ref := left(trim(regexp_replace(coalesce(p_reference, ''), '[[:cntrl:]]', ' ', 'g')), 120);
    if clean_ref = '' then
        raise exception 'a reference is needed' using errcode = '22023';
    end if;
    if not exists (select 1 from pagefold_users where id = p_publisher_id) then
        raise exception 'no such publisher' using errcode = 'P0002';
    end if;

    insert into pagefold_publisher_payouts (
        publisher_id, month, status, reference, paid_at, paid_by, updated_at
    ) values (
        p_publisher_id, p_month, 'paid', clean_ref,
        coalesce(p_paid_on, (now() at time zone 'UTC')::date)::timestamp at time zone 'UTC',
        caller, now()
    )
    on conflict (publisher_id, month) do update set
        status = 'paid',
        reference = excluded.reference,
        paid_at = excluded.paid_at,
        paid_by = caller,
        updated_at = now()
    returning * into saved;

    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (caller, 'mark_payout_paid', p_publisher_id || ':' || p_month, jsonb_build_object(
        'publisher_id', p_publisher_id, 'month', p_month, 'reference', clean_ref,
        'paid_on', coalesce(p_paid_on, (now() at time zone 'UTC')::date)::text
    ));
    return jsonb_build_object(
        'publisher_id', saved.publisher_id, 'month', saved.month,
        'status', saved.status, 'reference', saved.reference,
        'paid_at', saved.paid_at, 'paid_by', saved.paid_by
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Publisher dashboard and admin overview (real rows only)
-- ---------------------------------------------------------------------------

create or replace function pagefold_publisher_dashboard(
    p_publisher_id text,
    p_month text
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    caller_admin boolean;
    target text;
    v_month text;
    v_books jsonb;
    v_totals jsonb;
    v_publishers jsonb;
    v_statements jsonb;
    v_pending jsonb;
    v_purchases jsonb;
    v_charts jsonb;
    v_profile jsonb;
    v_pending_count int;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    caller_admin := pagefold_is_admin();
    target := nullif(trim(coalesce(p_publisher_id, '')), '');
    if target is null then
        if caller_admin then
            target := null;
        else
            target := caller;
        end if;
    elsif target <> caller and not caller_admin then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    if not caller_admin and not pagefold_is_publisher() then
        raise exception 'publisher only' using errcode = '42501';
    end if;

    v_month := coalesce(nullif(trim(coalesce(p_month, '')), ''), to_char(now() at time zone 'UTC', 'YYYY-MM'));
    if v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
        raise exception 'bad month' using errcode = '22007';
    end if;

    if target is not null then
        select jsonb_build_object(
            'id', u.id,
            'email', coalesce(nullif(u.email, ''), c.email, ''),
            'role', case when u.is_admin then 'admin' else u.role end,
            'display_name', coalesce(nullif(u.display_name, ''), nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''), 'Publisher'),
            'terms_accepted', t.user_id is not null,
            'terms_version', t.version,
            'terms_accepted_at', t.accepted_at
        ) into v_profile
        from pagefold_users u
        left join auth_credentials c on c.user_id = u.id
        left join pagefold_publisher_terms t on t.user_id = u.id
        where u.id = target;
    end if;

    select coalesce(jsonb_agg(item order by item->>'updated_at' desc), '[]'::jsonb)
    into v_books
    from (
        select jsonb_build_object(
            'id', b.id,
            'publisher_id', b.publisher_id,
            'publisher_name', coalesce(
                nullif(u.display_name, ''),
                nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                'Publisher'
            ),
            'publisher_email', coalesce(nullif(u.email, ''), c.email, ''),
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
            'status', b.status,
            'reject_reason', b.reject_reason,
            'stripe_product_id', b.stripe_product_id,
            'stripe_price_id', b.stripe_price_id,
            'file_name', b.file_name,
            'file_size', b.file_size,
            'word_count', b.word_count,
            'has_cover', b.cover_data is not null,
            'cover_url', case when b.cover_data is not null
                then '/api/v1/store/books/' || b.id || '/cover' else null end,
            'submitted_at', b.submitted_at,
            'reviewed_at', b.reviewed_at,
            'published_at', b.published_at,
            'unpublished_at', b.unpublished_at,
            'created_at', b.created_at,
            'updated_at', b.updated_at,
            'stats', jsonb_build_object(
                'shelf_adds', coalesce((
                    select count(*)::int from pagefold_books pb
                    where pb.id = 'store:pub-' || b.id || '.' || b.format
                ), 0),
                'copies_bought', coalesce((
                    select count(*)::int from pagefold_purchases pu
                    where pu.book_id = b.id and pu.status = 'paid'
                ), 0),
                'revenue_pence', coalesce((
                    select sum(pu.amount_pence)::int from pagefold_purchases pu
                    where pu.book_id = b.id and pu.status = 'paid'
                ), 0),
                'readers_finished', coalesce((
                    select count(*)::int
                    from pagefold_positions pp
                    join pagefold_books pb on pb.user_id = pp.user_id and pb.id = pp.book_id
                    where pp.book_id = 'store:pub-' || b.id || '.' || b.format
                      and pp.percent >= 0.99
                ), 0),
                'still_reading', coalesce((
                    select count(*)::int
                    from pagefold_positions pp
                    join pagefold_books pb on pb.user_id = pp.user_id and pb.id = pp.book_id
                    where pp.book_id = 'store:pub-' || b.id || '.' || b.format
                      and pp.percent > 0 and pp.percent < 0.99
                      and pp.updated_at > (extract(epoch from now() - interval '30 days'))::bigint
                ), 0),
                'rating_count', coalesce((
                    select count(*)::int from pagefold_ratings pr
                    where pr.book_id = 'store:pub-' || b.id || '.' || b.format and pr.stars > 0
                ), 0),
                'average_rating', coalesce((
                    select round(avg(pr.stars)::numeric, 2)::float8 from pagefold_ratings pr
                    where pr.book_id = 'store:pub-' || b.id || '.' || b.format and pr.stars > 0
                ), 0),
                'reader_talk_count', coalesce((
                    select sum(x.cnt)::int from (
                        select distinct on (rt.lang) jsonb_array_length(rt.posts) as cnt
                        from reader_talk rt
                        where lower(trim(rt.title)) = lower(trim(b.title))
                          and lower(trim(rt.author)) = lower(trim(b.author))
                          and jsonb_typeof(rt.posts) = 'array'
                        order by rt.lang, rt.made_at desc
                    ) x
                ), 0),
                'preview_reads', coalesce((
                    select count(*)::int from pagefold_publisher_events pe
                    where pe.book_id = b.id and pe.kind = 'preview'
                ), 0)
            )
        ) as item
        from pagefold_publisher_books b
        join pagefold_users u on u.id = b.publisher_id
        left join auth_credentials c on c.user_id = b.publisher_id
        where (target is null or b.publisher_id = target)
    ) books;

    select jsonb_build_object(
        'books', count(*),
        'published', count(*) filter (where item->>'status' = 'approved'),
        'pending', count(*) filter (where item->>'status' = 'pending'),
        'draft', count(*) filter (where item->>'status' = 'draft'),
        'shelf_adds', coalesce(sum((item->'stats'->>'shelf_adds')::int), 0),
        'copies_bought', coalesce(sum((item->'stats'->>'copies_bought')::int), 0),
        'revenue_pence', coalesce(sum((item->'stats'->>'revenue_pence')::int), 0),
        'readers_finished', coalesce(sum((item->'stats'->>'readers_finished')::int), 0),
        'still_reading', coalesce(sum((item->'stats'->>'still_reading')::int), 0),
        'rating_count', coalesce(sum((item->'stats'->>'rating_count')::int), 0),
        'average_rating', coalesce(round((
            sum((item->'stats'->>'average_rating')::numeric * (item->'stats'->>'rating_count')::int)
            / nullif(sum((item->'stats'->>'rating_count')::int), 0)
        )::numeric, 2)::float8, 0),
        'reader_talk_count', coalesce(sum((item->'stats'->>'reader_talk_count')::int), 0),
        'preview_reads', coalesce(sum((item->'stats'->>'preview_reads')::int), 0)
    ) into v_totals
    from jsonb_array_elements(v_books) item;

    -- Every publisher, for the admin view only.
    if caller_admin then
        select coalesce(jsonb_agg(row_json order by row_json->>'display_name'), '[]'::jsonb)
        into v_publishers
        from (
            select jsonb_build_object(
                'id', u.id,
                'display_name', coalesce(
                    nullif(u.display_name, ''),
                    nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                    'Publisher'
                ),
                'email', coalesce(nullif(u.email, ''), c.email, ''),
                'role', case when u.is_admin then 'admin' else u.role end,
                'terms_accepted', t.user_id is not null,
                'book_count', (select count(*)::int from pagefold_publisher_books b where b.publisher_id = u.id),
                'published_count', (select count(*)::int from pagefold_publisher_books b where b.publisher_id = u.id and b.status = 'approved'),
                'pending_count', (select count(*)::int from pagefold_publisher_books b where b.publisher_id = u.id and b.status = 'pending')
            ) as row_json
            from pagefold_users u
            left join auth_credentials c on c.user_id = u.id
            left join pagefold_publisher_terms t on t.user_id = u.id
            where u.role = 'publisher'
               or u.is_admin
               or exists (select 1 from pagefold_publisher_books b where b.publisher_id = u.id)
               or exists (select 1 from pagefold_purchases p where p.publisher_id = u.id)
        ) rows;
    else
        v_publishers := '[]'::jsonb;
    end if;

    -- Monthly statements for the selected month. A publisher sees only own.
    with pubs as (
        select
            u.id,
            coalesce(
                nullif(u.display_name, ''),
                nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                'Publisher'
            ) as display_name,
            coalesce(nullif(u.email, ''), c.email, '') as email
        from pagefold_users u
        left join auth_credentials c on c.user_id = u.id
        where (target is null or u.id = target)
          and (
              exists (select 1 from pagefold_purchases p where p.publisher_id = u.id)
              or exists (select 1 from pagefold_publisher_books b where b.publisher_id = u.id)
          )
    ),
    agg as (
        select
            p.publisher_id,
            count(*)::int as sales_count,
            coalesce(sum(p.amount_pence), 0)::int as gross_pence,
            coalesce(sum(p.stripe_fee_pence), 0)::int as fees_pence,
            coalesce(sum(case when p.status in ('refunded', 'disputed') then p.amount_pence else 0 end), 0)::int as refunds_pence
        from pagefold_purchases p
        where to_char(coalesce(p.paid_at, p.created_at) at time zone 'UTC', 'YYYY-MM') = v_month
          and p.status in ('paid', 'refunded', 'disputed')
          and (target is null or p.publisher_id = target)
        group by p.publisher_id
    ),
    rows as (
        select
            pubs.id as publisher_id,
            pubs.display_name,
            pubs.email,
            v_month as month,
            coalesce(agg.sales_count, 0) as sales_count,
            coalesce(agg.gross_pence, 0) as gross_pence,
            coalesce(agg.fees_pence, 0) as fees_pence,
            coalesce(agg.refunds_pence, 0) as refunds_pence,
            (coalesce(agg.gross_pence, 0) - coalesce(agg.fees_pence, 0) - coalesce(agg.refunds_pence, 0)) as net_pence,
            round((coalesce(agg.gross_pence, 0) - coalesce(agg.fees_pence, 0) - coalesce(agg.refunds_pence, 0))::numeric * 0.5)::int as publisher_share_pence,
            (coalesce(agg.gross_pence, 0) - coalesce(agg.fees_pence, 0) - coalesce(agg.refunds_pence, 0))
                - round((coalesce(agg.gross_pence, 0) - coalesce(agg.fees_pence, 0) - coalesce(agg.refunds_pence, 0))::numeric * 0.5)::int as pagefold_share_pence,
            coalesce(pay.status, 'pending') as payout_status,
            pay.reference as payout_reference,
            pay.paid_at as paid_at
        from pubs
        left join agg on agg.publisher_id = pubs.id
        left join pagefold_publisher_payouts pay
               on pay.publisher_id = pubs.id and pay.month = v_month
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'publisher_id', r.publisher_id,
        'publisher_name', r.display_name,
        'publisher_email', r.email,
        'month', r.month,
        'sales_count', r.sales_count,
        'gross_pence', r.gross_pence,
        'fees_pence', r.fees_pence,
        'refunds_pence', r.refunds_pence,
        'net_pence', r.net_pence,
        'publisher_share_pence', r.publisher_share_pence,
        'pagefold_share_pence', r.pagefold_share_pence,
        'payout_status', r.payout_status,
        'payout_reference', r.payout_reference,
        'paid_at', r.paid_at
    ) order by r.display_name), '[]'::jsonb)
    into v_statements
    from rows r;

    -- Pending queue (admin sees all; a publisher sees own pending count only).
    select count(*)::int into v_pending_count
    from pagefold_publisher_books b
    where b.status = 'pending' and (target is null or b.publisher_id = target);

    if caller_admin then
        select coalesce(jsonb_agg(jsonb_build_object(
            'id', b.id,
            'title', b.title,
            'author', b.author,
            'publisher_id', b.publisher_id,
            'publisher_name', coalesce(
                nullif(u.display_name, ''),
                nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                'Publisher'
            ),
            'price_pence', b.price_pence,
            'format', b.format,
            'status', b.status,
            'submitted_at', b.submitted_at,
            'updated_at', b.updated_at,
            'description', b.description,
            'cover_url', case when b.cover_data is not null
                then '/api/v1/store/books/' || b.id || '/cover' else null end
        ) order by b.submitted_at asc nulls last, b.updated_at asc), '[]'::jsonb)
        into v_pending
        from pagefold_publisher_books b
        join pagefold_users u on u.id = b.publisher_id
        left join auth_credentials c on c.user_id = b.publisher_id
        where b.status = 'pending';
    else
        v_pending := '[]'::jsonb;
    end if;

    -- Recent purchases and refunds, admin only.
    if caller_admin then
        select coalesce(jsonb_agg(jsonb_build_object(
            'id', p.id,
            'book_id', p.book_id,
            'book_title', b.title,
            'buyer_id', p.buyer_id,
            'buyer_email', coalesce(nullif(bu.email, ''), bc.email, ''),
            'publisher_id', p.publisher_id,
            'publisher_name', coalesce(
                nullif(pu.display_name, ''),
                nullif(split_part(coalesce(nullif(pu.email, ''), pc.email, ''), '@', 1), ''),
                'Publisher'
            ),
            'amount_pence', p.amount_pence,
            'currency', p.currency,
            'status', p.status,
            'stripe_fee_pence', p.stripe_fee_pence,
            'created_at', p.created_at,
            'paid_at', p.paid_at,
            'refunded_at', p.refunded_at,
            'refund_note', p.refund_note
        ) order by p.created_at desc)
        , '[]'::jsonb)
        into v_purchases
        from (
            select * from pagefold_purchases
            where status <> 'pending'
            order by created_at desc
            limit 200
        ) p
        join pagefold_publisher_books b on b.id = p.book_id
        join pagefold_users bu on bu.id = p.buyer_id
        left join auth_credentials bc on bc.user_id = bu.id
        join pagefold_users pu on pu.id = p.publisher_id
        left join auth_credentials pc on pc.user_id = pu.id;
    else
        v_purchases := '[]'::jsonb;
    end if;

    -- Six month sales chart ending at the selected month.
    with months as (
        select (to_date(v_month || '-01', 'YYYY-MM-DD') - (n || ' months')::interval)::date as month_start
        from generate_series(0, 5) n
    ),
    agg as (
        select
            to_char(coalesce(p.paid_at, p.created_at) at time zone 'UTC', 'YYYY-MM') as month,
            count(*)::int as sales_count,
            coalesce(sum(p.amount_pence), 0)::int as gross_pence,
            round(coalesce(sum(p.amount_pence - p.stripe_fee_pence - case when p.status in ('refunded', 'disputed') then p.amount_pence else 0 end), 0)::numeric * 0.5)::int as publisher_share_pence
        from pagefold_purchases p
        where p.status in ('paid', 'refunded', 'disputed')
          and (target is null or p.publisher_id = target)
          and to_char(coalesce(p.paid_at, p.created_at) at time zone 'UTC', 'YYYY-MM') >= to_char((to_date(v_month || '-01', 'YYYY-MM-DD') - interval '5 months')::date, 'YYYY-MM')
          and to_char(coalesce(p.paid_at, p.created_at) at time zone 'UTC', 'YYYY-MM') <= v_month
        group by 1
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'month', to_char(m.month_start, 'YYYY-MM'),
        'sales_count', coalesce(a.sales_count, 0),
        'gross_pence', coalesce(a.gross_pence, 0),
        'publisher_share_pence', coalesce(a.publisher_share_pence, 0)
    ) order by m.month_start), '[]'::jsonb)
    into v_charts
    from months m
    left join agg a on a.month = to_char(m.month_start, 'YYYY-MM');

    return jsonb_build_object(
        'month', v_month,
        'publisher', v_profile,
        'publishers', v_publishers,
        'books', v_books,
        'totals', v_totals,
        'pending_count', v_pending_count,
        'pending_queue', v_pending,
        'statements', v_statements,
        'purchases', v_purchases,
        'charts', v_charts,
        'is_admin', caller_admin,
        'scope', case when target is null then 'all' else target end
    );
end
$$;
