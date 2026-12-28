-- P1 review rule: every public API and MCP publish goes through review first,
-- free and paid alike. A book never goes live without an admin approval.
-- The function keeps one definition in this file; the earlier copy in 0023
-- was removed.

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
            status = 'pending',
            reject_reason = null,
            submitted_at = now(),
            updated_at = now()
        where id = b.id;
        insert into publish_reviews (book_id, account_id, key_id, access, price_minor, status)
        values (b.id, caller, p_key_id, 'free', 0, 'pending')
        returning id into review_id;
        perform audit_log_write(
            caller, caller, 'book_publish', b.id,
            jsonb_build_object(
                'access', 'free', 'price_minor', 0, 'status', 'pending_review',
                'key_id', p_key_id, 'review_id', review_id
            ),
            p_request_id
        );
        return jsonb_build_object(
            'ok', true, 'book_id', b.id, 'status', 'pending_review',
            'access', 'free', 'price_minor', 0, 'review_id', review_id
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

