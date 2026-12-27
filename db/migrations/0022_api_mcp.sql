-- Public API keys, MCP access, usage counters and publish reviews.
--
-- A key belongs to one account. Only its SHA-256 hash is kept: the key itself
-- is shown once, in the creation answer, and never stored or written to logs.
-- Every key has an expiry; there is no key that lives forever.
--
-- Key authentication runs before a session exists, so api_key_authenticate()
-- is a security definer function. All key management and shelf queries still
-- scope every row to auth.user_id(), and the row level security policies below
-- keep one account away from another account's rows.

-- Account level switch. Blocking an account stops every key and MCP at once.
alter table pagefold_users
    add column if not exists api_blocked_at timestamptz;
alter table pagefold_users
    add column if not exists api_blocked_reason text;
alter table pagefold_users
    add column if not exists api_blocked_by text;

-- One API key of one account. The secret is never stored.
create table if not exists api_keys (
    id text primary key,
    account_id text not null references pagefold_users (id) on delete cascade,
    name text not null,
    key_prefix text not null,
    key_hash text not null unique,
    scopes text[] not null default '{shelf:read}'
        check (
            cardinality(scopes) > 0
            and scopes <@ array['shelf:read', 'shelf:write', 'books:publish']::text[]
        ),
    created_at timestamptz not null default now(),
    created_by text not null,
    expires_at timestamptz not null,
    last_used_at timestamptz,
    last_used_ip text,
    revoked_at timestamptz,
    revoked_reason text,
    -- Rotation links: the new key names the key it replaces, and the old key
    -- gets 24 hours to finish in flight calls.
    rotated_from text,
    rotated_at timestamptz,
    replaced_by text
);

create index if not exists api_keys_account on api_keys (account_id);
create index if not exists api_keys_last_used on api_keys (last_used_at);

-- One row per key, route group, day and status class.
create table if not exists api_usage_daily (
    account_id text not null references pagefold_users (id) on delete cascade,
    key_id text not null references api_keys (id) on delete cascade,
    day date not null,
    route_group text not null,
    status_class text not null,
    count bigint not null default 0,
    primary key (account_id, key_id, day, route_group, status_class)
);

create index if not exists api_usage_daily_day on api_usage_daily (day);

-- Append-only audit records. The trigger below refuses every update and delete.
create table if not exists audit_log (
    id bigserial primary key,
    actor_id text,
    account_id text,
    action text not null,
    target text not null default '',
    detail jsonb not null default '{}'::jsonb,
    request_id text,
    created_at timestamptz not null default now()
);

create index if not exists audit_log_created on audit_log (created_at);
create index if not exists audit_log_account on audit_log (account_id, created_at);

-- One stored answer for one Idempotency-Key of one key.
create table if not exists api_idempotency (
    account_id text not null references pagefold_users (id) on delete cascade,
    key_id text not null references api_keys (id) on delete cascade,
    idem_key text not null,
    method text not null,
    path text not null,
    body_hash text not null,
    response_status integer,
    response_body jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    expires_at timestamptz not null,
    primary key (key_id, idem_key)
);

create index if not exists api_idempotency_expires on api_idempotency (expires_at);

-- A paid book publish always creates a review row. Free books go live after
-- the checks in pagefold_api_publish().
create table if not exists publish_reviews (
    id bigserial primary key,
    book_id text not null references pagefold_publisher_books (id) on delete cascade,
    account_id text not null references pagefold_users (id) on delete cascade,
    key_id text references api_keys (id) on delete set null,
    access text not null check (access in ('free', 'paid')),
    price_minor integer not null default 0,
    status text not null default 'pending'
        check (status in ('pending', 'approved', 'rejected', 'cancelled')),
    created_at timestamptz not null default now(),
    reviewed_at timestamptz,
    reviewed_by text
);

create index if not exists publish_reviews_book on publish_reviews (book_id, status);
create index if not exists publish_reviews_status on publish_reviews (status, created_at);

-- Row level security on every new table.
alter table api_keys enable row level security;
alter table api_keys force row level security;
drop policy if exists api_keys_owner on api_keys;
create policy api_keys_owner on api_keys
    for all using (account_id = auth.user_id() or pagefold_is_admin())
    with check (account_id = auth.user_id() or pagefold_is_admin());

alter table api_usage_daily enable row level security;
alter table api_usage_daily force row level security;
drop policy if exists api_usage_daily_owner on api_usage_daily;
create policy api_usage_daily_owner on api_usage_daily
    for all using (account_id = auth.user_id() or pagefold_is_admin())
    with check (account_id = auth.user_id() or pagefold_is_admin());

alter table audit_log enable row level security;
alter table audit_log force row level security;
drop policy if exists audit_log_read on audit_log;
create policy audit_log_read on audit_log
    for select using (account_id = auth.user_id() or pagefold_is_admin());

alter table api_idempotency enable row level security;
alter table api_idempotency force row level security;
drop policy if exists api_idempotency_owner on api_idempotency;
create policy api_idempotency_owner on api_idempotency
    for all using (account_id = auth.user_id())
    with check (account_id = auth.user_id());

alter table publish_reviews enable row level security;
alter table publish_reviews force row level security;
drop policy if exists publish_reviews_owner on publish_reviews;
create policy publish_reviews_owner on publish_reviews
    for all using (account_id = auth.user_id() or pagefold_is_admin())
    with check (account_id = auth.user_id() or pagefold_is_admin());

-- Audit records can never be changed or removed.
create or replace function audit_log_append_only() returns trigger
language plpgsql
as $$
begin
    raise exception 'audit_log is append-only' using errcode = '42501';
end
$$;

drop trigger if exists audit_log_append_only on audit_log;
create trigger audit_log_append_only
before update or delete on audit_log
for each row execute function audit_log_append_only();

-- Write one audit record. This is the only path for a normal database role.
create or replace function audit_log_write(
    p_actor text,
    p_account_id text,
    p_action text,
    p_target text,
    p_detail jsonb default '{}'::jsonb,
    p_request_id text default null
) returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    made bigint;
begin
    insert into audit_log (actor_id, account_id, action, target, detail, request_id)
    values (
        left(p_actor, 120),
        left(p_account_id, 120),
        left(coalesce(p_action, ''), 80),
        left(coalesce(p_target, ''), 200),
        coalesce(p_detail, '{}'::jsonb),
        left(p_request_id, 120)
    )
    returning id into made;
    return made;
end
$$;

-- Look up one key by its hash and say whether it may be used now.
-- The answer is one JSON object so the Worker reads a single value.
create or replace function api_key_authenticate(p_hash text, p_ip text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    k api_keys;
    u pagefold_users;
    account_email text;
    role_text text;
    touched_at timestamptz;
    touched_ip text;
begin
    if p_hash is null or length(p_hash) <> 64 then
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    select * into k from api_keys where key_hash = p_hash;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    select * into u from pagefold_users where id = k.account_id;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    select c.email into account_email from auth_credentials c where c.user_id = u.id;
    role_text := case when u.is_admin then 'admin' else coalesce(u.role, 'reader') end;

    if k.revoked_at is not null then
        return jsonb_build_object(
            'ok', false,
            'code', 'key_revoked',
            'key_id', k.id,
            'account_id', k.account_id,
            'key', jsonb_build_object(
                'id', k.id, 'name', k.name, 'key_prefix', k.key_prefix,
                'scopes', to_jsonb(k.scopes), 'expires_at', k.expires_at,
                'revoked_at', k.revoked_at, 'revoked_reason', k.revoked_reason
            ),
            'account', jsonb_build_object(
                'id', u.id, 'email', account_email, 'display_name', u.display_name,
                'role', role_text, 'is_admin', u.is_admin
            )
        );
    end if;

    if k.expires_at <= now() then
        return jsonb_build_object(
            'ok', false,
            'code', 'key_expired',
            'key_id', k.id,
            'account_id', k.account_id,
            'key', jsonb_build_object(
                'id', k.id, 'name', k.name, 'key_prefix', k.key_prefix,
                'scopes', to_jsonb(k.scopes), 'expires_at', k.expires_at
            ),
            'account', jsonb_build_object(
                'id', u.id, 'email', account_email, 'display_name', u.display_name,
                'role', role_text, 'is_admin', u.is_admin
            )
        );
    end if;

    if u.api_blocked_at is not null then
        return jsonb_build_object(
            'ok', false,
            'code', 'account_blocked',
            'key_id', k.id,
            'account_id', k.account_id,
            'key', jsonb_build_object(
                'id', k.id, 'name', k.name, 'key_prefix', k.key_prefix,
                'scopes', to_jsonb(k.scopes), 'expires_at', k.expires_at
            ),
            'account', jsonb_build_object(
                'id', u.id, 'email', account_email, 'display_name', u.display_name,
                'role', role_text, 'is_admin', u.is_admin
            )
        );
    end if;

    -- Last use is written at most once every five minutes.
    update api_keys
    set last_used_at = now(),
        last_used_ip = left(coalesce(p_ip, ''), 64)
    where id = k.id
      and (last_used_at is null or last_used_at < now() - interval '5 minutes')
    returning last_used_at, last_used_ip into touched_at, touched_ip;

    return jsonb_build_object(
        'ok', true,
        'code', null,
        'key_id', k.id,
        'account_id', k.account_id,
        'key', jsonb_build_object(
            'id', k.id, 'name', k.name, 'key_prefix', k.key_prefix,
            'scopes', to_jsonb(k.scopes), 'created_at', k.created_at,
            'created_by', k.created_by, 'expires_at', k.expires_at,
            'last_used_at', coalesce(touched_at, k.last_used_at),
            'last_used_ip', coalesce(touched_ip, k.last_used_ip),
            'rotated_at', k.rotated_at, 'replaced_by', k.replaced_by
        ),
        'account', jsonb_build_object(
            'id', u.id, 'email', account_email, 'display_name', u.display_name,
            'role', role_text, 'is_admin', u.is_admin
        )
    );
end
$$;

-- Add one approved store book to the caller's shelf.
-- The access check is the same paid-book rule as the store: a paid book is
-- copied only when the account has a paid purchase.
create or replace function pagefold_api_shelf_add(p_book_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    access text;
    path text;
    epoch bigint := floor(extract(epoch from now()))::bigint;
    chapters jsonb;
    row_book pagefold_books;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found or b.status <> 'approved' then
        return jsonb_build_object('ok', false, 'code', 'book_not_found');
    end if;
    access := pagefold_publisher_access(b.id);
    if access <> 'full' then
        return jsonb_build_object('ok', false, 'code', 'purchase_required');
    end if;

    path := 'store:pub-' || b.id || '.' || b.format;
    insert into pagefold_users (id) values (caller) on conflict (id) do nothing;

    insert into pagefold_books (
        user_id, id, title, author, format, location, source, added_at,
        last_read, cover_path, collections, from_store, language, work_id
    ) values (
        caller, path, b.title, b.author, b.format, path, 'store', epoch,
        null, null, '{}'::text[],
        jsonb_build_object(
            'id', 'pub-' || b.id,
            'publisher_book_id', b.id,
            'title', b.title,
            'author', b.author,
            'format', b.format,
            'price_pence', b.price_pence,
            'is_free', b.price_pence = 0,
            'cover_url', case when b.cover_data is not null
                then '/api/v1/store/books/' || b.id || '/cover' else null end,
            'share_code', b.share_code
        ),
        b.language, 'pub-' || b.id
    )
    on conflict (user_id, id) do update set
        title = excluded.title,
        author = excluded.author,
        format = excluded.format,
        location = excluded.location,
        source = excluded.source,
        cover_path = excluded.cover_path,
        from_store = excluded.from_store,
        language = excluded.language,
        work_id = excluded.work_id,
        updated_at = now()
    returning * into row_book;

    chapters := coalesce(b.document_json -> 'chapters', '[]'::jsonb);
    if jsonb_typeof(chapters) = 'array' and jsonb_array_length(chapters) > 0 then
        insert into pagefold_saved_pages (
            user_id, id, url, title, blocks, chapters, saved_at, next_url
        ) values (
            caller,
            'page-' || path,
            path,
            b.title,
            coalesce(chapters -> 0 -> 'blocks', '[]'::jsonb),
            chapters,
            epoch,
            null
        )
        on conflict (user_id, id) do update set
            url = excluded.url,
            title = excluded.title,
            blocks = excluded.blocks,
            chapters = excluded.chapters,
            saved_at = excluded.saved_at,
            next_url = excluded.next_url;
    end if;

    return jsonb_build_object('ok', true, 'book', pagefold_book_json(row_book));
end
$$;

-- Publish one publisher book as free (live at once after checks) or paid
-- (pending review, with one review row). Only the owner account may publish
-- its own book, and only a publisher or admin account may publish at all.
create or replace function pagefold_api_publish(
    p_book_id text,
    p_access text,
    p_price_minor integer,
    p_key_id text,
    p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    caller_role text;
    b pagefold_publisher_books;
    review_id bigint;
    new_price integer;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select case when u.is_admin then 'admin' else coalesce(u.role, 'reader') end
    into caller_role
    from pagefold_users u where u.id = caller;
    if caller_role not in ('publisher', 'admin') then
        return jsonb_build_object('ok', false, 'code', 'publisher_role_required');
    end if;
    if p_access not in ('free', 'paid') then
        return jsonb_build_object('ok', false, 'code', 'invalid_access');
    end if;
    if p_access = 'paid' and (
        p_price_minor is null or p_price_minor < 99 or p_price_minor > 9999
    ) then
        return jsonb_build_object('ok', false, 'code', 'invalid_price');
    end if;

    select * into b
    from pagefold_publisher_books
    where id = p_book_id and publisher_id = caller
    for update;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'book_not_found');
    end if;
    if b.status not in ('draft', 'rejected', 'unpublished') then
        return jsonb_build_object('ok', false, 'code', 'invalid_book_state');
    end if;
    if trim(coalesce(b.title, '')) = ''
       or trim(coalesce(b.author, '')) = ''
       or coalesce(length(b.file_data), 0) = 0
       or b.format not in ('epub', 'pdf') then
        return jsonb_build_object('ok', false, 'code', 'book_incomplete');
    end if;

    if p_access = 'free' then
        new_price := 0;
        update pagefold_publisher_books
        set price_pence = 0,
            stripe_price_id = case when price_pence = 0 then stripe_price_id else null end,
            status = 'approved',
            reject_reason = null,
            submitted_at = coalesce(submitted_at, now()),
            reviewed_at = now(),
            reviewed_by = caller,
            published_at = coalesce(published_at, now()),
            unpublished_at = null,
            updated_at = now()
        where id = b.id;
        perform audit_log_write(
            caller, caller, 'book_publish', b.id,
            jsonb_build_object(
                'access', 'free', 'price_minor', 0, 'status', 'live', 'key_id', p_key_id
            ),
            p_request_id
        );
        return jsonb_build_object(
            'ok', true, 'book_id', b.id, 'status', 'live',
            'access', 'free', 'price_minor', 0
        );
    end if;

    new_price := p_price_minor;
    update pagefold_publisher_books
    set price_pence = new_price,
        stripe_price_id = case when price_pence = new_price then stripe_price_id else null end,
        status = 'pending',
        reject_reason = null,
        submitted_at = now(),
        updated_at = now()
    where id = b.id;

    insert into publish_reviews (book_id, account_id, key_id, access, price_minor, status)
    values (b.id, caller, p_key_id, 'paid', new_price, 'pending')
    returning id into review_id;

    perform audit_log_write(
        caller, caller, 'book_publish', b.id,
        jsonb_build_object(
            'access', 'paid', 'price_minor', new_price,
            'status', 'pending_review', 'key_id', p_key_id, 'review_id', review_id
        ),
        p_request_id
    );
    return jsonb_build_object(
        'ok', true, 'book_id', b.id, 'status', 'pending_review',
        'access', 'paid', 'price_minor', new_price, 'review_id', review_id
    );
end
$$;

-- Remove one published or pending book from the public store at once.
create or replace function pagefold_api_unpublish(
    p_book_id text,
    p_key_id text,
    p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    caller_role text;
    b pagefold_publisher_books;
    previous text;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    select case when u.is_admin then 'admin' else coalesce(u.role, 'reader') end
    into caller_role
    from pagefold_users u where u.id = caller;
    if caller_role not in ('publisher', 'admin') then
        return jsonb_build_object('ok', false, 'code', 'publisher_role_required');
    end if;

    select * into b
    from pagefold_publisher_books
    where id = p_book_id and publisher_id = caller
    for update;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'book_not_found');
    end if;
    if b.status not in ('approved', 'pending') then
        return jsonb_build_object('ok', false, 'code', 'invalid_book_state');
    end if;
    previous := b.status;

    update pagefold_publisher_books
    set status = 'unpublished',
        unpublished_at = now(),
        updated_at = now()
    where id = b.id;

    update publish_reviews
    set status = 'cancelled', reviewed_at = now(), reviewed_by = caller
    where book_id = b.id and status = 'pending';

    perform audit_log_write(
        caller, caller, 'book_unpublish', b.id,
        jsonb_build_object(
            'previous_status', previous, 'status', 'unpublished', 'key_id', p_key_id
        ),
        p_request_id
    );
    return jsonb_build_object('ok', true, 'book_id', b.id, 'status', 'unpublished');
end
$$;

-- Keep publish review rows in step when an admin approves or rejects the book
-- through the existing publisher review endpoints.
create or replace function publish_reviews_sync() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if old.status = 'pending' and new.status <> 'pending' then
        update publish_reviews
        set status = case
                when new.status = 'approved' then 'approved'
                when new.status = 'rejected' then 'rejected'
                else 'cancelled'
            end,
            reviewed_at = coalesce(new.reviewed_at, now()),
            reviewed_by = coalesce(new.reviewed_by, auth.user_id())
        where book_id = new.id and status = 'pending';
    end if;
    return new;
end
$$;

drop trigger if exists publish_reviews_sync on pagefold_publisher_books;
create trigger publish_reviews_sync
after update of status on pagefold_publisher_books
for each row execute function publish_reviews_sync();

-- Admin view of accounts, their keys and 30-day usage. The existing admin flag
-- is checked inside Postgres on every call.
create or replace function api_admin_keys_overview() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    listed jsonb;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id,
        'email', a.email,
        'display_name', a.display_name,
        'role', a.role,
        'is_admin', a.is_admin,
        'api_blocked_at', a.api_blocked_at,
        'api_blocked_reason', a.api_blocked_reason,
        'api_blocked_by', a.api_blocked_by,
        'keys', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', k.id,
                'name', k.name,
                'key_prefix', k.key_prefix,
                'scopes', to_jsonb(k.scopes),
                'created_at', k.created_at,
                'created_by', k.created_by,
                'expires_at', k.expires_at,
                'last_used_at', k.last_used_at,
                'last_used_ip', k.last_used_ip,
                'revoked_at', k.revoked_at,
                'revoked_reason', k.revoked_reason,
                'rotated_at', k.rotated_at,
                'replaced_by', k.replaced_by,
                'status', case
                    when k.revoked_at is not null then 'revoked'
                    when k.expires_at <= now() then 'expired'
                    else 'active'
                end,
                'usage_30d', coalesce((
                    select sum(d.count)::bigint
                    from api_usage_daily d
                    where d.account_id = k.account_id
                      and d.key_id = k.id
                      and d.day >= (now() at time zone 'UTC')::date - 29
                ), 0)
            ) order by k.created_at desc)
            from api_keys k where k.account_id = a.id
        ), '[]'::jsonb)
    ) order by a.created_at desc), '[]'::jsonb)
    into listed
    from (
        select u.id,
               coalesce(nullif(u.email, ''), c.email, '') as email,
               u.display_name,
               case when u.is_admin then 'admin' else coalesce(u.role, 'reader') end as role,
               u.is_admin,
               u.api_blocked_at,
               u.api_blocked_reason,
               u.api_blocked_by,
               u.created_at
        from pagefold_users u
        left join auth_credentials c on c.user_id = u.id
    ) a;
    return jsonb_build_object('accounts', listed);
end
$$;

create or replace function api_admin_block_account(
    p_account_id text,
    p_reason text,
    p_request_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target pagefold_users;
    clean_reason text;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    select * into target from pagefold_users where id = p_account_id for update;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'account_not_found');
    end if;
    if target.is_admin then
        return jsonb_build_object('ok', false, 'code', 'cannot_block_admin');
    end if;
    clean_reason := left(trim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g')), 500);
    if clean_reason = '' then
        return jsonb_build_object('ok', false, 'code', 'invalid_reason');
    end if;
    update pagefold_users
    set api_blocked_at = now(),
        api_blocked_reason = clean_reason,
        api_blocked_by = caller
    where id = p_account_id
    returning * into target;
    perform audit_log_write(
        caller, p_account_id, 'account_api_block', p_account_id,
        jsonb_build_object('reason', clean_reason), p_request_id
    );
    return jsonb_build_object(
        'ok', true, 'account_id', target.id,
        'api_blocked_at', target.api_blocked_at,
        'api_blocked_reason', target.api_blocked_reason,
        'api_blocked_by', target.api_blocked_by
    );
end
$$;

create or replace function api_admin_unblock_account(
    p_account_id text,
    p_reason text,
    p_request_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target pagefold_users;
    clean_reason text;
    previous text;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    select * into target from pagefold_users where id = p_account_id for update;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'account_not_found');
    end if;
    clean_reason := left(trim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]', ' ', 'g')), 500);
    if clean_reason = '' then
        return jsonb_build_object('ok', false, 'code', 'invalid_reason');
    end if;
    previous := target.api_blocked_reason;
    update pagefold_users
    set api_blocked_at = null,
        api_blocked_reason = null,
        api_blocked_by = null
    where id = p_account_id
    returning * into target;
    perform audit_log_write(
        caller, p_account_id, 'account_api_unblock', p_account_id,
        jsonb_build_object('reason', clean_reason, 'previous_reason', previous), p_request_id
    );
    return jsonb_build_object('ok', true, 'account_id', target.id);
end
$$;
