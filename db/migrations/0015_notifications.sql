-- In-app notifications for signed in accounts.
--
-- One row belongs to one account. Every query is scoped to auth.user_id(), so
-- a reader, a publisher and an admin each see only their own notifications.
-- The rows are written by real app events: a new account, a book approved or
-- rejected, a paid sale, a refund or a dispute, and a recorded payout.
--
-- Read notifications older than 90 days are cleaned up when a list is read.
-- The table is small and simple on purpose.

create table if not exists pagefold_notifications (
    id bigserial primary key,
    user_id text not null references pagefold_users (id) on delete cascade,
    kind text not null,
    tone text not null check (tone in ('positive', 'negative')),
    title text not null,
    body text not null default '',
    link text,
    read_at timestamptz,
    created_at timestamptz not null default now()
);

create index if not exists pagefold_notifications_user_created
    on pagefold_notifications (user_id, created_at desc, id desc);
create index if not exists pagefold_notifications_user_unread
    on pagefold_notifications (user_id) where read_at is null;

alter table pagefold_notifications enable row level security;
alter table pagefold_notifications force row level security;
drop policy if exists pagefold_notifications_owner on pagefold_notifications;
create policy pagefold_notifications_owner on pagefold_notifications
    for all using (user_id = auth.user_id()) with check (user_id = auth.user_id());

-- ---------------------------------------------------------------------------
-- Writing and reading
-- ---------------------------------------------------------------------------

-- Add one notification for one account. Internal only: the user facing
-- functions below never accept a user id from the caller.

-- The welcome notification of a brand new account. It can only ever write for
-- the signed in account that calls it.
create or replace function pagefold_notifications_welcome() returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if auth.user_id() is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    perform pagefold_notification_add(
        auth.user_id(),
        'welcome',
        'positive',
        'Welcome to Lumcroft',
        'Your account is ready. Your shelf follows you to every device.',
        null
    );
end
$$;

-- The notifications of the signed in account, newest first, with the unread
-- count. Read rows older than 90 days are removed first.
create or replace function pagefold_notifications_list() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    unread_count int;
    items jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    delete from pagefold_notifications
    where user_id = caller
      and read_at is not null
      and read_at < now() - interval '90 days';
    select count(*)::int into unread_count
    from pagefold_notifications
    where user_id = caller and read_at is null;
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', n.id::text,
        'kind', n.kind,
        'tone', n.tone,
        'title', n.title,
        'body', n.body,
        'link', n.link,
        'read', n.read_at is not null,
        'read_at', n.read_at,
        'created_at', n.created_at
    ) order by n.created_at desc, n.id desc), '[]'::jsonb)
    into items
    from (
        select id, kind, tone, title, body, link, read_at, created_at
        from pagefold_notifications
        where user_id = caller
        order by created_at desc, id desc
        limit 100
    ) n;
    return jsonb_build_object('unread', unread_count, 'notifications', items);
end
$$;

-- Mark one notification of the signed in account as read.
create or replace function pagefold_notification_read(p_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    changed int := 0;
    unread_count int;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    if p_id is null or p_id !~ '^[0-9]{1,18}$' then
        select count(*)::int into unread_count
        from pagefold_notifications
        where user_id = caller and read_at is null;
        return jsonb_build_object('updated', 0, 'unread', unread_count);
    end if;
    update pagefold_notifications
    set read_at = coalesce(read_at, now())
    where id = p_id::bigint and user_id = caller;
    get diagnostics changed = row_count;
    select count(*)::int into unread_count
    from pagefold_notifications
    where user_id = caller and read_at is null;
    return jsonb_build_object('updated', changed, 'unread', unread_count);
end
$$;

-- Mark every notification of the signed in account as read.
create or replace function pagefold_notifications_read_all() returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    changed int := 0;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    update pagefold_notifications
    set read_at = now()
    where user_id = caller and read_at is null;
    get diagnostics changed = row_count;
    return jsonb_build_object('updated', changed, 'unread', 0);
end
$$;

-- ---------------------------------------------------------------------------
-- Event hooks: moderation approvals and rejections
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- Event hooks: paid sales, refunds, disputes
-- ---------------------------------------------------------------------------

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
    old_status text;
    first_payment boolean := false;
begin
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found then
        raise exception 'no such book' using errcode = 'P0002';
    end if;

    select status into old_status
    from pagefold_purchases
    where id = p_purchase_id
    for update;

    select id into existing
    from pagefold_purchases
    where book_id = p_book_id and buyer_id = p_buyer_id and status = 'paid'
      and environment = 'live'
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
        first_payment := old_status is null or old_status <> 'paid';
    exception when unique_violation then
        select * into saved from pagefold_purchases
        where book_id = p_book_id and buyer_id = p_buyer_id and status = 'paid'
        limit 1;
        return jsonb_build_object('purchase_id', saved.id, 'duplicate', true);
    end;

    if first_payment then
        -- Every live sale writes one locked ledger transaction with the split
        -- stored at sale time. The provider reference makes a repeated Stripe
        -- event a no-op.
        perform pagefold_ledger_post_sale(
            saved.environment::text,
            case
                when coalesce(saved.stripe_payment_intent_id, '') <> ''
                    then 'pi:' || saved.stripe_payment_intent_id
                when coalesce(saved.stripe_checkout_session_id, '') <> ''
                    then 'cs:' || saved.stripe_checkout_session_id
                else 'purchase:' || saved.id
            end,
            saved.id,
            saved.book_id,
            saved.publisher_id,
            saved.currency,
            saved.amount_pence,
            saved.stripe_fee_pence,
            'Stripe sale ' || coalesce(p_event_id, ''),
            'lt_' || left(md5('sale:' || saved.id), 20)
        );
        perform pagefold_notification_add(
            saved.publisher_id,
            'new_sale',
            'positive',
            'New sale',
            format(
                'Your book "%s" sold for %s.',
                b.title,
                case
                    when lower(saved.currency) = 'gbp'
                        then '£' || to_char(saved.amount_pence / 100.0, 'FM999990.00')
                    else upper(saved.currency) || ' ' || to_char(saved.amount_pence / 100.0, 'FM999990.00')
                end
            ),
            '/publisher.html'
        );
    end if;

    return jsonb_build_object('purchase_id', saved.id, 'duplicate', false);
end
$$;

create or replace function pagefold_purchase_refund_from_stripe(
    p_payment_intent text,
    p_status text,
    p_refund_id text,
    p_refunded boolean,
    p_amount integer default null,
    p_event_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    saved pagefold_purchases;
    before_row pagefold_purchases;
    book_title text;
    v_amount integer;
    v_total integer;
    v_delta integer;
    v_full boolean := false;
    v_ledger jsonb := null;
    v_ext text;
begin
    if p_status not in ('refunded', 'disputed', 'paid') then
        raise exception 'unknown purchase status' using errcode = '22023';
    end if;
    if p_status = 'paid' and not p_refunded then
        return jsonb_build_object('updated', false);
    end if;
    select * into before_row
    from pagefold_purchases
    where stripe_payment_intent_id = p_payment_intent
    limit 1
    for update;
    if not found then
        return jsonb_build_object('updated', false);
    end if;

    if p_status = 'disputed' then
        update pagefold_purchases
        set status = 'disputed',
            refunded_at = coalesce(refunded_at, now()),
            stripe_refund_id = coalesce(nullif(trim(coalesce(p_refund_id, '')), ''), stripe_refund_id)
        where id = before_row.id
        returning * into saved;
        if before_row.status <> 'disputed' then
            v_ledger := pagefold_ledger_post_refund(
                saved.environment::text, 'dispute_open',
                coalesce(nullif(trim(coalesce(p_refund_id, '')), ''), nullif(trim(coalesce(p_event_id, '')), ''), 'dispute:' || saved.id),
                saved.id, saved.currency,
                greatest(1, saved.amount_pence - saved.refunded_pence),
                'Stripe dispute opened'
            );
        end if;
    elsif p_status = 'refunded' then
        v_amount := least(before_row.amount_pence, greatest(before_row.refunded_pence, coalesce(p_amount, before_row.amount_pence)));
        v_total := v_amount;
        v_delta := v_total - before_row.refunded_pence;
        v_full := v_total >= before_row.amount_pence;
        update pagefold_purchases
        set refunded_pence = v_total,
            status = case when v_full then 'refunded' else 'paid' end,
            refunded_at = case when v_full then coalesce(refunded_at, now()) else refunded_at end,
            stripe_refund_id = coalesce(nullif(trim(coalesce(p_refund_id, '')), ''), stripe_refund_id)
        where id = before_row.id
        returning * into saved;
        if v_delta > 0 and before_row.status in ('paid', 'refunded') then
            v_ext := coalesce(nullif(trim(coalesce(p_refund_id, '')), ''), nullif(trim(coalesce(p_event_id, '')), ''), 'refund:' || saved.id || ':' || v_total::text);
            v_ledger := pagefold_ledger_post_refund(
                saved.environment::text, 'refund', v_ext, saved.id, saved.currency,
                v_delta, 'Stripe refund'
            );
        end if;
    else
        update pagefold_purchases
        set status = 'paid',
            refunded_at = null,
            stripe_refund_id = coalesce(p_refund_id, stripe_refund_id)
        where id = before_row.id
        returning * into saved;
    end if;

    if saved.id is not null and before_row.status = 'paid' and p_status in ('refunded', 'disputed')
       and (p_status = 'disputed' or v_full) then
        select title into book_title from pagefold_publisher_books where id = saved.book_id;
        perform pagefold_notification_add(
            saved.publisher_id,
            case when p_status = 'disputed' then 'sale_disputed' else 'sale_refunded' end,
            'negative',
            case when p_status = 'disputed' then 'Sale disputed' else 'Sale refunded' end,
            case
                when p_status = 'disputed'
                    then format('A buyer disputed the charge for "%s". The sale is removed from your statement while the dispute is open.', coalesce(book_title, 'your book'))
                else format('The sale of "%s" was refunded and removed from your statement.', coalesce(book_title, 'your book'))
            end,
            '/publisher.html'
        );
        if p_status = 'refunded' then
            perform pagefold_notification_add(
                saved.buyer_id,
                'purchase_refunded',
                'negative',
                'Purchase refunded',
                format('Your purchase of "%s" was refunded.', coalesce(book_title, 'a book')),
                '/?page=store'
            );
        end if;
    end if;

    return jsonb_build_object(
        'updated', true, 'purchase_id', saved.id, 'status', saved.status,
        'refunded_pence', saved.refunded_pence, 'ledger', v_ledger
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
    book_title text;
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

    select title into book_title from pagefold_publisher_books where id = p.book_id;
    perform pagefold_notification_add(
        p.buyer_id,
        'purchase_refunded',
        'negative',
        'Purchase refunded',
        format('Your purchase of "%s" was refunded.', coalesce(book_title, 'a book')),
        '/?page=store'
    );
    perform pagefold_notification_add(
        p.publisher_id,
        'sale_refunded',
        'negative',
        'Sale refunded',
        format('The sale of "%s" was refunded and removed from your statement.', coalesce(book_title, 'your book')),
        '/publisher.html'
    );
    return to_jsonb(p);
end
$$;

-- ---------------------------------------------------------------------------
-- Event hook: a recorded payout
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
    prior pagefold_publisher_payouts;
    payout_at timestamptz;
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

    payout_at := coalesce(p_paid_on, (now() at time zone 'UTC')::date)::timestamp at time zone 'UTC';
    select * into prior
    from pagefold_publisher_payouts
    where publisher_id = p_publisher_id and month = p_month
    for update;

    insert into pagefold_publisher_payouts (
        publisher_id, month, status, reference, paid_at, paid_by, updated_at
    ) values (
        p_publisher_id, p_month, 'paid', clean_ref, payout_at, caller, now()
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

    if prior.publisher_id is null
       or prior.status <> 'paid'
       or prior.reference is distinct from clean_ref
       or prior.paid_at is distinct from payout_at then
        perform pagefold_notification_add(
            p_publisher_id,
            'payout_recorded',
            'positive',
            'Payout recorded',
            format('Your payout for %s is paid. Reference: %s.', p_month, clean_ref),
            '/publisher.html'
        );
    end if;

    return jsonb_build_object(
        'publisher_id', saved.publisher_id, 'month', saved.month,
        'status', saved.status, 'reference', saved.reference,
        'paid_at', saved.paid_at, 'paid_by', saved.paid_by
    );
end
$$;
