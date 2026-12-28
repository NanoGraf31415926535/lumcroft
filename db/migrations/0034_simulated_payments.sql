-- P2 simulated money environment.
--
-- Every purchase carries its environment (live or simulated). A simulated
-- purchase never grants live access, never counts in live sums and never
-- touches Stripe. The same buyer may own one live and one simulated copy of a
-- book. The simulated routes are off unless PAYMENTS_MODE=simulated.
--
-- The ledger transaction row also gets a plain status label so every money
-- line says what state it is in (posted, partly_refunded, refunded, held,
-- released, paid).

alter table pagefold_purchases
    add column if not exists environment pagefold_money_env not null default 'live';

alter table pagefold_purchases
    add column if not exists refunded_pence integer not null default 0
        check (refunded_pence >= 0);

-- True when an admin refund was made in the database while Stripe was not
-- configured. No real money moved for such a refund; the ledger line is
-- written in the simulated environment and the row says so here.
alter table pagefold_purchases
    add column if not exists refund_simulated boolean not null default false;

drop index if exists pagefold_purchases_one_paid;
create unique index if not exists pagefold_purchases_one_paid_env
    on pagefold_purchases (book_id, buyer_id, environment)
    where status = 'paid';

create index if not exists pagefold_purchases_environment
    on pagefold_purchases (environment, status);

alter table pagefold_publisher_payouts
    add column if not exists environment pagefold_money_env not null default 'live';

alter table pagefold_publisher_payouts
    add column if not exists amount_pence integer not null default 0;

-- One payout row per publisher, month and environment.
alter table pagefold_publisher_payouts drop constraint if exists pagefold_publisher_payouts_pkey;
alter table pagefold_publisher_payouts
    add primary key (publisher_id, month, environment);

alter table pagefold_ledger_txs
    add column if not exists status text not null default 'posted';

-- ---------------------------------------------------------------------------
-- Simulated checkout, complete, refund and summary.
--
-- These functions only ever write rows with environment = 'simulated'. They
-- never call Stripe and never touch a live purchase, live entitlement or live
-- ledger sum. The Worker routes that call them answer 404 unless
-- PAYMENTS_MODE=simulated.
-- ---------------------------------------------------------------------------

create or replace function pagefold_sim_checkout_start(p_book_id text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    b pagefold_publisher_books;
    price integer;
    existing pagefold_purchases;
    new_id text;
    session_id text;
    made pagefold_purchases;
begin
    if caller is null then
        raise exception 'sign in to use the simulator' using errcode = '28000';
    end if;
    select * into b from pagefold_publisher_books where id = p_book_id;
    if not found or b.status <> 'approved' then
        raise exception 'no such approved book' using errcode = 'P0002';
    end if;
    price := coalesce((pagefold_book_price_current(p_book_id) ->> 'current_price_pence')::int, b.price_pence);
    if price <= 0 then
        raise exception 'this book is free and needs no checkout' using errcode = '22023';
    end if;
    select * into existing
    from pagefold_purchases
    where book_id = p_book_id and buyer_id = caller
      and environment = 'simulated' and status = 'paid'
    limit 1;
    if found then
        return jsonb_build_object(
            'simulated', true, 'existing', true, 'purchase', to_jsonb(existing),
            'label', 'Simulated — no real money'
        );
    end if;
    new_id := 'pur_sim_' || left(md5('sim:' || caller || ':' || p_book_id || ':' || clock_timestamp()::text || random()::text), 20);
    session_id := 'sim_cs_' || left(md5('simcs:' || new_id), 20);
    insert into pagefold_purchases (
        id, book_id, buyer_id, publisher_id, amount_pence, currency,
        stripe_checkout_session_id, stripe_price_id, environment, status
    ) values (
        new_id, p_book_id, caller, b.publisher_id, price, 'gbp',
        session_id, 'sim_price', 'simulated', 'pending'
    ) returning * into made;
    return jsonb_build_object(
        'simulated', true, 'existing', false, 'purchase', to_jsonb(made),
        'label', 'Simulated — no real money'
    );
end
$$;

create or replace function pagefold_sim_checkout_complete(p_checkout text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    p pagefold_purchases;
    ledger jsonb;
    granted jsonb;
    saved pagefold_purchases;
begin
    if caller is null then
        raise exception 'sign in to use the simulator' using errcode = '28000';
    end if;
    select * into p
    from pagefold_purchases
    where environment = 'simulated'
      and (id = p_checkout or stripe_checkout_session_id = p_checkout)
    limit 1
    for update;
    if not found then
        raise exception 'no such simulated checkout' using errcode = 'P0002';
    end if;
    if p.buyer_id <> caller and not pagefold_is_admin() then
        raise exception 'buyer only' using errcode = '42501';
    end if;
    if p.status = 'paid' then
        return jsonb_build_object(
            'simulated', true, 'already', true, 'purchase', to_jsonb(p),
            'label', 'Simulated — no real money'
        );
    end if;
    if p.status <> 'pending' then
        raise exception 'this simulated checkout cannot be completed' using errcode = 'P0001';
    end if;
    update pagefold_purchases
    set status = 'paid',
        paid_at = now(),
        stripe_payment_intent_id = coalesce(stripe_payment_intent_id, 'sim_pi_' || left(md5('simpi:' || p.id), 20))
    where id = p.id
    returning * into saved;

    ledger := pagefold_ledger_post_sale(
        'simulated',
        'sim:' || saved.id,
        saved.id,
        saved.book_id,
        saved.publisher_id,
        saved.currency,
        saved.amount_pence,
        0,
        'Simulated sale — no real money',
        'lt_' || left(md5('simsale:' || saved.id), 20)
    );
    granted := pagefold_entitlement_grant(saved.buyer_id, saved.book_id, 'simulated', saved.id, 'simulated');
    return jsonb_build_object(
        'simulated', true, 'already', false, 'purchase', to_jsonb(saved),
        'ledger', ledger, 'entitlement', granted,
        'label', 'Simulated — no real money'
    );
end
$$;

create or replace function pagefold_sim_refund(p_checkout text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    p pagefold_purchases;
    ledger jsonb;
    saved pagefold_purchases;
    existing text;
begin
    if caller is null then
        raise exception 'sign in to use the simulator' using errcode = '28000';
    end if;
    select * into p
    from pagefold_purchases
    where environment = 'simulated'
      and (id = p_checkout or stripe_checkout_session_id = p_checkout)
    limit 1
    for update;
    if not found then
        raise exception 'no such simulated checkout' using errcode = 'P0002';
    end if;
    if p.buyer_id <> caller and not pagefold_is_admin() then
        raise exception 'buyer or admin only' using errcode = '42501';
    end if;
    if p.status = 'refunded' then
        select id into existing
        from pagefold_ledger_txs
        where environment = 'simulated' and kind = 'refund' and purchase_id = p.id
        limit 1;
        return jsonb_build_object(
            'simulated', true, 'already', true, 'purchase', to_jsonb(p),
            'tx_id', existing, 'label', 'Simulated — no real money'
        );
    end if;
    if p.status <> 'paid' then
        raise exception 'only a paid simulated purchase can be refunded' using errcode = 'P0001';
    end if;
    ledger := pagefold_ledger_post_refund(
        'simulated', 'refund', 'sim-refund:' || p.id, p.id, p.currency,
        p.amount_pence - p.refunded_pence, 'Simulated refund — no real money'
    );
    update pagefold_purchases
    set status = 'refunded',
        refunded_pence = amount_pence,
        refunded_at = now()
    where id = p.id
    returning * into saved;
    update pagefold_entitlements
    set revoked_at = now(), revoked_reason = 'simulated refund'
    where purchase_id = p.id and environment = 'simulated' and revoked_at is null;
    return jsonb_build_object(
        'simulated', true, 'already', false, 'purchase', to_jsonb(saved),
        'ledger', ledger, 'label', 'Simulated — no real money'
    );
end
$$;

create or replace function pagefold_sim_summary(p_publisher_id text default null) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target text;
    totals jsonb;
    books jsonb;
begin
    if caller is null then
        raise exception 'sign in to use the simulator' using errcode = '28000';
    end if;
    target := nullif(trim(coalesce(p_publisher_id, '')), '');
    if target is null then
        if pagefold_is_admin() then
            target := null;
        else
            target := caller;
        end if;
    elsif target <> caller and not pagefold_is_admin() then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    if not pagefold_is_publisher() then
        raise exception 'publisher only' using errcode = '42501';
    end if;

    select jsonb_build_object(
        'sales_count', count(*) filter (where kind = 'sale'),
        'gross_pence', coalesce(sum(case when kind = 'sale' then gross_pence else 0 end), 0),
        'processing_pence', coalesce(sum(case when kind = 'sale' then processing_pence else 0 end), 0),
        'refunds_pence', coalesce(sum(case when kind in ('refund', 'dispute_open') then refund_pence
                                             when kind = 'dispute_close' then -gross_pence else 0 end), 0),
        'net_pence', coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then net_pence else 0 end), 0),
        'author_share_pence', coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then author_share_pence else 0 end), 0),
        'platform_share_pence', coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then platform_share_pence else 0 end), 0),
        'paid_pence', coalesce(sum(case when kind = 'payout' then -author_share_pence else 0 end), 0)
    ) into totals
    from pagefold_ledger_txs
    where environment = 'simulated'
      and (target is null or author_id = target);

    totals := totals || jsonb_build_object(
        'pending_pence', (totals ->> 'author_share_pence')::int - (totals ->> 'paid_pence')::int
    );

    select coalesce(jsonb_agg(jsonb_build_object(
        'book_id', t.book_id,
        'title', coalesce(b.title, '(removed book)'),
        'sales_count', t.sales_count,
        'gross_pence', t.gross_pence,
        'refunds_pence', t.refunds_pence,
        'net_pence', t.net_pence,
        'author_share_pence', t.author_share_pence
    ) order by coalesce(b.title, '(removed book)')), '[]'::jsonb) into books
    from (
        select tx.book_id,
               min(coalesce(tx.memo, '')) as memo,
               count(*) filter (where tx.kind = 'sale')::int as sales_count,
               coalesce(sum(case when tx.kind = 'sale' then tx.gross_pence else 0 end), 0)::int as gross_pence,
               coalesce(sum(case when tx.kind in ('refund', 'dispute_open') then tx.refund_pence
                                 when tx.kind = 'dispute_close' then -tx.gross_pence else 0 end), 0)::int as refunds_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.net_pence else 0 end), 0)::int as net_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.author_share_pence else 0 end), 0)::int as author_share_pence
        from pagefold_ledger_txs tx
        where tx.environment = 'simulated'
          and tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close')
          and (target is null or tx.author_id = target)
        group by tx.book_id
    ) t
    left join pagefold_publisher_books b on b.id = t.book_id;

    return jsonb_build_object(
        'environment', 'simulated',
        'simulated', true,
        'label', 'Simulated — no real money',
        'currency', 'gbp',
        'totals', totals,
        'books', books,
        'note', 'These are simulated sales and simulated payouts. No real money moved and no real buyer was charged.'
    );
end
$$;
