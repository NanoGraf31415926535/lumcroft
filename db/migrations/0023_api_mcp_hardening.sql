-- Hardening for the public API and MCP findings F1, F4, F5, F7 and audit
-- retention.
--
-- F1: an erased account is a tombstone. api_key_authenticate() rejects an
-- erased account and an account with no auth_credentials row, and account
-- erasure revokes every key.
-- F4: api_idempotency_maintenance() removes expired idempotency rows for every
-- account and trims one key to a cap. audit_log_prune() is the only delete path
-- for audit records and requires a cutoff at least 30 days old. Suggested
-- retention: prune rows older than 400 days with a scheduled operator task;
-- audit_log stays append-only for every normal role.
-- F5: failed key authentication is limited per IP in ai_use before the key
-- lookup, and the 21st attempt in a minute answers rate_limited.
-- F7: publish and unpublish treat a missing account or NULL role as not a
-- publisher.

alter table pagefold_users
    add column if not exists account_erased_at timestamptz;

-- Count one failed key authentication for an IP in the current minute.
create or replace function api_auth_note_failure(p_ip text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    now_ms bigint;
    minute_start bigint;
    fail_bucket text;
begin
    now_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
    minute_start := (now_ms / 60000) * 60000;
    fail_bucket := 'api:authfail:' || left(coalesce(nullif(p_ip, ''), 'unknown'), 64) || ':minute';
    insert into ai_use (bucket, window_start, used)
    values (fail_bucket, minute_start, 1)
    on conflict (bucket, window_start) do update set used = ai_use.used + 1;
    delete from ai_use
    where bucket like 'api:authfail:%'
      and window_start < minute_start - 2 * 86400000;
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
    auth_fail_limit constant integer := 20;
    k api_keys;
    u pagefold_users;
    account_email text;
    role_text text;
    touched_at timestamptz;
    touched_ip text;
    now_ms bigint;
    minute_start bigint;
    fail_used integer;
    fail_bucket text;
    retry_after integer;
    reset_epoch bigint;
begin
    now_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
    minute_start := (now_ms / 60000) * 60000;
    fail_bucket := 'api:authfail:' || left(coalesce(nullif(p_ip, ''), 'unknown'), 64) || ':minute';
    select used into fail_used
    from ai_use
    where bucket = fail_bucket and window_start = minute_start;
    if coalesce(fail_used, 0) >= auth_fail_limit then
        retry_after := greatest(
            1,
            ceil((minute_start + 60000 - now_ms) / 1000.0)::integer
        );
        reset_epoch := (minute_start + 60000) / 1000;
        return jsonb_build_object(
            'ok', false,
            'code', 'rate_limited',
            'retry_after', retry_after,
            'reset', reset_epoch
        );
    end if;

    if p_hash is null or length(p_hash) <> 64 then
        perform api_auth_note_failure(p_ip);
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    select * into k from api_keys where key_hash = p_hash;
    if not found then
        perform api_auth_note_failure(p_ip);
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    select * into u from pagefold_users where id = k.account_id;
    if not found then
        perform api_auth_note_failure(p_ip);
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    if u.account_erased_at is not null then
        perform api_auth_note_failure(p_ip);
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    select c.email into account_email from auth_credentials c where c.user_id = u.id;
    if not found then
        perform api_auth_note_failure(p_ip);
        return jsonb_build_object('ok', false, 'code', 'invalid_key');
    end if;
    role_text := case when u.is_admin then 'admin' else coalesce(u.role, 'reader') end;

    if k.revoked_at is not null then
        perform api_auth_note_failure(p_ip);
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
        perform api_auth_note_failure(p_ip);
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
        perform api_auth_note_failure(p_ip);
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

-- Publish one publisher book as free (live at once after checks) or paid
-- (pending review, with one review row). Only the owner account may publish
-- its own book, and only a publisher or admin account may publish at all.
-- A missing account or NULL role fails closed.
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
    if caller_role is null or caller_role not in ('publisher', 'admin') then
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
    if caller_role is null or caller_role not in ('publisher', 'admin') then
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

-- Remove expired idempotency answers for every account, then trim one key to
-- at most p_cap rows, keeping the newest. The Worker calls it with one less
-- than its cap before it stores a new answer, so a key stays within the cap.
create or replace function api_idempotency_maintenance(
    p_key_id text,
    p_cap integer default 200
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    owner_id text := auth.user_id();
begin
    delete from api_idempotency where expires_at <= now();
    if p_key_id is not null and owner_id is not null then
        delete from api_idempotency
        where key_id = p_key_id
          and account_id = owner_id
          and idem_key in (
              select idem_key
              from api_idempotency
              where key_id = p_key_id
                and account_id = owner_id
              order by created_at desc, idem_key desc
              offset greatest(coalesce(p_cap, 1), 1)
          );
    end if;
end
$$;

-- Audit records stay append-only for every normal role. The retention path is
-- the owner-only audit_log_prune() function below, which sets a transaction
-- local flag for its own delete and requires a cutoff at least 30 days old.
create or replace function audit_log_append_only() returns trigger
language plpgsql
as $$
begin
    if tg_op = 'DELETE' and current_setting('lumcroft.audit_prune', true) = 'on' then
        return old;
    end if;
    raise exception 'audit_log is append-only' using errcode = '42501';
end
$$;

drop trigger if exists audit_log_append_only on audit_log;
create trigger audit_log_append_only
before update or delete on audit_log
for each row execute function audit_log_append_only();

create or replace function audit_log_prune(p_before timestamptz)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    removed bigint;
begin
    if p_before is null or p_before > now() - interval '30 days' then
        raise exception 'audit_log_prune needs a cutoff at least 30 days old'
            using errcode = '22023';
    end if;
    perform set_config('lumcroft.audit_prune', 'on', true);
    delete from audit_log where created_at < p_before;
    get diagnostics removed = row_count;
    perform set_config('lumcroft.audit_prune', 'off', true);
    return removed;
end
$$;

revoke all on function audit_log_prune(timestamptz) from public;
