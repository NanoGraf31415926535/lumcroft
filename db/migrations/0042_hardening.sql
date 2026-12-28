-- Hardening: a late or replayed Stripe checkout webhook must never turn a
-- refunded or disputed purchase back into a paid one. The purchase keeps its
-- refund status and refund columns, and it is not counted as a first payment.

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
            status = case
                when pagefold_purchases.status in ('refunded', 'disputed')
                    then pagefold_purchases.status
                else 'paid'
            end,
            paid_at = coalesce(pagefold_purchases.paid_at, now()),
            stripe_checkout_session_id = coalesce(excluded.stripe_checkout_session_id, pagefold_purchases.stripe_checkout_session_id),
            stripe_payment_intent_id = coalesce(excluded.stripe_payment_intent_id, pagefold_purchases.stripe_payment_intent_id),
            stripe_fee_pence = greatest(pagefold_purchases.stripe_fee_pence, excluded.stripe_fee_pence),
            stripe_event_id = excluded.stripe_event_id,
            amount_pence = excluded.amount_pence,
            currency = excluded.currency,
            refunded_at = case
                when pagefold_purchases.status in ('refunded', 'disputed')
                    then pagefold_purchases.refunded_at
                else null
            end,
            refunded_by = case
                when pagefold_purchases.status in ('refunded', 'disputed')
                    then pagefold_purchases.refunded_by
                else null
            end
        returning * into saved;
        first_payment := saved.status = 'paid' and (old_status is null or old_status <> 'paid');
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
