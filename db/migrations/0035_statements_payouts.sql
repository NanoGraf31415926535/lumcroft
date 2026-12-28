-- P2 revenue ledger: refund and dispute reversals, payouts, closed statements,
-- earnings and the admin ledger view.
--
-- History is never edited. A refund, a partial refund and a dispute each add
-- a new transaction with its own entries. The author share that is reversed is
-- a share of the author share stored on the sale at sale time, rounded down
-- cumulatively so a run of partial refunds always ends at the exact sale
-- share and never overshoots it. The platform share of a refund is the rest
-- of the refunded amount.
--
-- Real payouts stay manual and live only. They can never exceed the payable
-- balance (live author share minus live payouts already recorded), and they
-- are written to the ledger. Automatic Stripe Connect payouts are not built:
-- they wait for Stripe Connect platform approval and author KYC.

create table if not exists pagefold_statements (
    id text primary key,
    publisher_id text not null references pagefold_users (id) on delete restrict,
    environment pagefold_money_env not null default 'live',
    month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    currency pagefold_currency not null default 'gbp',
    sales_count integer not null default 0,
    gross_pence integer not null default 0,
    processing_pence integer not null default 0,
    refunds_pence integer not null default 0,
    net_pence integer not null default 0,
    author_share_pence integer not null default 0,
    platform_share_pence integer not null default 0,
    closed_at timestamptz not null default now(),
    closed_by text
);

create unique index if not exists pagefold_statements_once
    on pagefold_statements (publisher_id, month, environment);

alter table pagefold_statements enable row level security;
alter table pagefold_statements force row level security;
drop policy if exists pagefold_statements_owner on pagefold_statements;
create policy pagefold_statements_owner on pagefold_statements
    for all using (publisher_id = auth.user_id() or pagefold_is_admin())
    with check (pagefold_is_admin());

drop trigger if exists pagefold_statements_append_only on pagefold_statements;
create trigger pagefold_statements_append_only
before update or delete on pagefold_statements
for each row execute function pagefold_ledger_append_only();

-- ---------------------------------------------------------------------------
-- Ledger: refund / dispute reversal and payout lines
-- ---------------------------------------------------------------------------

create or replace function pagefold_ledger_post_refund(
    p_environment text,
    p_kind text,
    p_external_id text,
    p_purchase_id text,
    p_currency text,
    p_refund_pence integer,
    p_memo text default '',
    p_fallback_gross integer default null,
    p_fallback_author integer default null,
    p_fallback_book text default null,
    p_fallback_author_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    env pagefold_money_env;
    cur pagefold_currency;
    ext text;
    sale pagefold_ledger_txs;
    gross integer;
    author_share integer;
    book text;
    author text;
    prior_ref integer := 0;
    prior_a integer := 0;
    cum integer;
    target_a integer;
    a_rev integer := 0;
    p_rev integer := 0;
    held integer;
    existing text;
    tx_id text;
    status_text text;
begin
    if p_environment is null or p_environment not in ('live', 'simulated') then
        raise exception 'unknown ledger environment' using errcode = '22023';
    end if;
    if p_kind not in ('refund', 'dispute_open') then
        raise exception 'unknown reversal kind' using errcode = '22023';
    end if;
    if coalesce(trim(p_purchase_id), '') = '' then
        raise exception 'a purchase is needed' using errcode = '22023';
    end if;
    if p_refund_pence is null or p_refund_pence <= 0 then
        raise exception 'a refund amount must be positive' using errcode = '22023';
    end if;

    select * into sale
    from pagefold_ledger_txs
    where environment = p_environment and kind = 'sale' and purchase_id = p_purchase_id
    order by created_at asc
    limit 1;
    if found then
        gross := sale.gross_pence;
        author_share := sale.author_share_pence;
        cur := sale.currency;
        book := sale.book_id;
        author := sale.author_id;
    else
        gross := coalesce(p_fallback_gross, 0);
        author_share := coalesce(p_fallback_author, floor(gross::numeric / 2)::int);
        if gross <= 0 then
            raise exception 'no sale in the ledger for this purchase' using errcode = 'P0002';
        end if;
        if p_currency is null or p_currency !~ '^[a-z]{3}$' then
            raise exception 'currency must be a three letter lower case code' using errcode = '22023';
        end if;
        cur := p_currency;
        book := p_fallback_book;
        author := p_fallback_author_id;
    end if;

    env := p_environment;
    ext := nullif(trim(coalesce(p_external_id, '')), '');
    if ext is null then
        ext := p_kind || ':' || p_purchase_id || ':' || p_refund_pence::text;
    end if;

    select id into existing
    from pagefold_ledger_txs
    where environment = env and kind = p_kind and external_id = ext;
    if existing is not null then
        return jsonb_build_object('posted', false, 'tx_id', existing, 'environment', env, 'kind', p_kind);
    end if;

    tx_id := 'lt_' || left(md5(env || ':' || p_kind || ':' || ext), 20);

    if p_kind = 'refund' then
        select coalesce(sum(refund_pence), 0),
               coalesce(sum(-author_share_pence), 0)
        into prior_ref, prior_a
        from pagefold_ledger_txs
        where environment = env and kind = 'refund' and purchase_id = p_purchase_id;
        if prior_ref + p_refund_pence > gross then
            raise exception 'refund is larger than the sale' using errcode = '22023';
        end if;
        cum := prior_ref + p_refund_pence;
        target_a := floor(author_share::numeric * cum / gross)::int;
        a_rev := greatest(0, target_a - prior_a);
        p_rev := p_refund_pence - a_rev;
        status_text := case when cum >= gross then 'refunded' else 'partly_refunded' end;

        insert into pagefold_ledger_txs (
            id, environment, kind, external_id, purchase_id, book_id, author_id,
            currency, gross_pence, processing_pence, refund_pence, net_pence,
            author_share_pence, platform_share_pence, memo, status
        ) values (
            tx_id, env, 'refund', ext, p_purchase_id, book, author,
            cur, 0, 0, p_refund_pence, -p_refund_pence,
            -a_rev, -p_rev, left(coalesce(p_memo, ''), 500), status_text
        );
        insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
        values
            (tx_id, env, 'buyer_refund', null, cur, p_refund_pence, 'refund'),
            (tx_id, env, 'platform', null, cur, -p_refund_pence, 'refund');
        if a_rev > 0 then
            insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
            values
                (tx_id, env, 'platform', null, cur, a_rev, 'reversal'),
                (tx_id, env, 'author', author, cur, -a_rev, 'reversal');
        end if;
        return jsonb_build_object(
            'posted', true, 'tx_id', tx_id, 'environment', env, 'kind', 'refund',
            'refund_pence', p_refund_pence, 'author_share_pence', -a_rev,
            'platform_share_pence', -p_rev, 'net_pence', -p_refund_pence,
            'status', status_text, 'currency', cur, 'author_reversed_pence', a_rev
        );
    end if;

    -- Dispute hold: reverse the shares for the whole amount not already refunded.
    select coalesce(sum(refund_pence), 0),
           coalesce(sum(-author_share_pence), 0)
    into prior_ref, prior_a
    from pagefold_ledger_txs
    where environment = env and kind = 'refund' and purchase_id = p_purchase_id;
    held := gross - prior_ref;
    if held <= 0 then
        return jsonb_build_object('posted', false, 'outcome', 'nothing to hold', 'environment', env);
    end if;
    a_rev := greatest(0, author_share - prior_a);
    p_rev := held - a_rev;

    insert into pagefold_ledger_txs (
        id, environment, kind, external_id, purchase_id, book_id, author_id,
        currency, gross_pence, processing_pence, refund_pence, net_pence,
        author_share_pence, platform_share_pence, memo, status
    ) values (
        tx_id, env, 'dispute_open', ext, p_purchase_id, book, author,
        cur, 0, 0, held, -held,
        -a_rev, -p_rev, left(coalesce(p_memo, ''), 500), 'held'
    );
    insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
    values
        (tx_id, env, 'buyer_refund', null, cur, held, 'dispute_hold'),
        (tx_id, env, 'platform', null, cur, -held, 'dispute_hold');
    if a_rev > 0 then
        insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
        values
            (tx_id, env, 'platform', null, cur, a_rev, 'reversal'),
            (tx_id, env, 'author', author, cur, -a_rev, 'reversal');
    end if;
    return jsonb_build_object(
        'posted', true, 'tx_id', tx_id, 'environment', env, 'kind', 'dispute_open',
        'refund_pence', held, 'author_share_pence', -a_rev,
        'platform_share_pence', -p_rev, 'net_pence', -held,
        'status', 'held', 'currency', cur, 'author_reversed_pence', a_rev
    );
end
$$;

create or replace function pagefold_ledger_post_dispute_close(
    p_environment text,
    p_external_id text,
    p_purchase_id text,
    p_outcome text,
    p_memo text default ''
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    env pagefold_money_env;
    ext text;
    held_tx pagefold_ledger_txs;
    held integer;
    a_rev integer;
    p_rev integer;
    existing text;
    tx_id text;
begin
    if p_environment is null or p_environment not in ('live', 'simulated') then
        raise exception 'unknown ledger environment' using errcode = '22023';
    end if;
    if p_outcome not in ('won', 'lost') then
        raise exception 'a dispute outcome is won or lost' using errcode = '22023';
    end if;
    select * into held_tx
    from pagefold_ledger_txs
    where environment = p_environment and kind = 'dispute_open' and purchase_id = p_purchase_id
    order by created_at desc
    limit 1;
    if not found then
        return jsonb_build_object('posted', false, 'outcome', p_outcome, 'reason', 'no open hold');
    end if;
    if p_outcome = 'lost' then
        return jsonb_build_object(
            'posted', false, 'outcome', 'lost', 'purchase_id', p_purchase_id,
            'held_tx_id', held_tx.id, 'status', 'lost',
            'message', 'The dispute was lost. The hold stays and no money is returned to the author.'
        );
    end if;

    env := p_environment;
    ext := nullif(trim(coalesce(p_external_id, '')), '');
    if ext is null then
        ext := 'dispute-close:' || p_purchase_id;
    end if;
    select id into existing
    from pagefold_ledger_txs
    where environment = env and kind = 'dispute_close' and external_id = ext;
    if existing is not null then
        return jsonb_build_object('posted', false, 'tx_id', existing, 'outcome', 'won', 'environment', env);
    end if;

    held := held_tx.refund_pence;
    a_rev := -held_tx.author_share_pence;
    p_rev := held - a_rev;
    tx_id := 'lt_' || left(md5(env || ':dispute_close:' || ext), 20);
    insert into pagefold_ledger_txs (
        id, environment, kind, external_id, purchase_id, book_id, author_id,
        currency, gross_pence, processing_pence, refund_pence, net_pence,
        author_share_pence, platform_share_pence, memo, status
    ) values (
        tx_id, env, 'dispute_close', ext, p_purchase_id, held_tx.book_id, held_tx.author_id,
        held_tx.currency, held, 0, 0, held,
        a_rev, p_rev, left(coalesce(p_memo, ''), 500), 'released'
    );
    insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
    values
        (tx_id, env, 'buyer_refund', null, held_tx.currency, -held, 'dispute_hold'),
        (tx_id, env, 'platform', null, held_tx.currency, held, 'dispute_hold');
    if a_rev > 0 then
        insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
        values
            (tx_id, env, 'platform', null, held_tx.currency, -a_rev, 'reversal'),
            (tx_id, env, 'author', held_tx.author_id, held_tx.currency, a_rev, 'reversal');
    end if;
    return jsonb_build_object(
        'posted', true, 'tx_id', tx_id, 'environment', env, 'kind', 'dispute_close',
        'outcome', 'won', 'gross_pence', held, 'net_pence', held,
        'author_share_pence', a_rev, 'platform_share_pence', p_rev,
        'status', 'released', 'currency', held_tx.currency
    );
end
$$;

create or replace function pagefold_purchase_dispute_close_from_stripe(
    p_payment_intent text,
    p_outcome text,
    p_dispute_id text,
    p_event_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    p pagefold_purchases;
    ledger jsonb;
    saved pagefold_purchases;
begin
    select * into p
    from pagefold_purchases
    where stripe_payment_intent_id = p_payment_intent
    limit 1
    for update;
    if not found then
        return jsonb_build_object('updated', false);
    end if;
    ledger := pagefold_ledger_post_dispute_close(
        p.environment::text,
        coalesce(nullif(trim(coalesce(p_dispute_id, '')), ''), nullif(trim(coalesce(p_event_id, '')), ''), 'dispute:' || p.id),
        p.id,
        p_outcome,
        'Stripe dispute closed: ' || p_outcome
    );
    if p_outcome = 'won' and p.status = 'disputed' then
        update pagefold_purchases
        set status = 'paid',
            refunded_at = null
        where id = p.id
        returning * into saved;
    else
        saved := p;
    end if;
    return jsonb_build_object(
        'updated', true, 'purchase_id', saved.id, 'status', saved.status,
        'outcome', p_outcome, 'ledger', ledger
    );
end
$$;

create or replace function pagefold_ledger_post_payout(
    p_environment text,
    p_external_id text,
    p_publisher_id text,
    p_amount integer,
    p_currency text,
    p_memo text default ''
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    env pagefold_money_env;
    cur pagefold_currency;
    ext text;
    existing text;
    tx_id text;
begin
    if p_environment is null or p_environment not in ('live', 'simulated') then
        raise exception 'unknown ledger environment' using errcode = '22023';
    end if;
    if coalesce(trim(p_publisher_id), '') = '' then
        raise exception 'a publisher is needed' using errcode = '22023';
    end if;
    if p_amount is null or p_amount <= 0 then
        raise exception 'a payout amount must be positive' using errcode = '22023';
    end if;
    if p_currency is null or p_currency !~ '^[a-z]{3}$' then
        raise exception 'currency must be a three letter lower case code' using errcode = '22023';
    end if;
    env := p_environment;
    cur := p_currency;
    ext := nullif(trim(coalesce(p_external_id, '')), '');
    if ext is null then
        ext := 'payout:' || p_publisher_id || ':' || clock_timestamp()::text;
    end if;
    select id into existing
    from pagefold_ledger_txs
    where environment = env and kind = 'payout' and external_id = ext;
    if existing is not null then
        return jsonb_build_object('posted', false, 'tx_id', existing, 'environment', env);
    end if;
    tx_id := 'lt_' || left(md5(env || ':payout:' || ext), 20);
    insert into pagefold_ledger_txs (
        id, environment, kind, external_id, purchase_id, book_id, author_id,
        currency, gross_pence, processing_pence, refund_pence, net_pence,
        author_share_pence, platform_share_pence, memo, status
    ) values (
        tx_id, env, 'payout', ext, null, null, p_publisher_id,
        cur, 0, 0, 0, 0,
        -p_amount, p_amount, left(coalesce(p_memo, ''), 500), 'paid'
    );
    insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
    values
        (tx_id, env, 'author', p_publisher_id, cur, -p_amount, 'payout'),
        (tx_id, env, 'platform', null, cur, p_amount, 'payout');
    return jsonb_build_object(
        'posted', true, 'tx_id', tx_id, 'environment', env, 'kind', 'payout',
        'amount_pence', p_amount, 'status', 'paid', 'currency', cur
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Manual payout: live only, manual, capped by the payable balance.
-- ---------------------------------------------------------------------------

create or replace function pagefold_payout_post(
    p_publisher_id text,
    p_month text,
    p_reference text,
    p_paid_on date,
    p_amount integer default null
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
    earned integer;
    paid integer;
    payable integer;
    month_earned integer;
    amount integer;
    ledger jsonb;
    day date;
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

    select coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then author_share_pence else 0 end), 0)::int,
           coalesce(sum(case when kind = 'payout' then -author_share_pence else 0 end), 0)::int
    into earned, paid
    from pagefold_ledger_txs
    where author_id = p_publisher_id and environment = 'live';
    payable := earned - paid;

    select coalesce(sum(author_share_pence), 0)::int
    into month_earned
    from pagefold_ledger_txs
    where author_id = p_publisher_id and environment = 'live'
      and kind in ('sale', 'refund', 'dispute_open', 'dispute_close')
      and to_char(created_at at time zone 'UTC', 'YYYY-MM') = p_month;

    amount := coalesce(p_amount, month_earned);
    if amount <= 0 then
        raise exception 'there is no payable balance for this month' using errcode = '22023';
    end if;
    if amount > payable then
        raise exception 'the payout is above the payable balance' using errcode = '22023';
    end if;
    if amount > month_earned then
        raise exception 'the payout is above the earnings for this month' using errcode = '22023';
    end if;

    day := coalesce(p_paid_on, (now() at time zone 'UTC')::date);
    payout_at := day::timestamp at time zone 'UTC';
    select * into prior
    from pagefold_publisher_payouts
    where publisher_id = p_publisher_id and month = p_month and environment = 'live'
    for update;

    insert into pagefold_publisher_payouts (
        publisher_id, month, environment, status, reference, paid_at, paid_by, updated_at, amount_pence
    ) values (
        p_publisher_id, p_month, 'live', 'paid', clean_ref, payout_at, caller, now(), amount
    )
    on conflict (publisher_id, month, environment) do update set
        status = 'paid',
        reference = excluded.reference,
        paid_at = excluded.paid_at,
        paid_by = caller,
        updated_at = now(),
        amount_pence = excluded.amount_pence
    returning * into saved;

    ledger := pagefold_ledger_post_payout(
        'live',
        'payout:' || p_publisher_id || ':' || p_month || ':' || md5(clean_ref || '|' || day::text || '|' || amount::text),
        p_publisher_id,
        amount,
        'gbp',
        'Manual payout for ' || p_month || ' · ' || clean_ref
    );

    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (caller, 'mark_payout_paid', p_publisher_id || ':' || p_month, jsonb_build_object(
        'publisher_id', p_publisher_id, 'month', p_month, 'reference', clean_ref,
        'paid_on', day::text, 'amount_pence', amount, 'environment', 'live'
    ));

    if prior.publisher_id is null
       or prior.status <> 'paid'
       or prior.reference is distinct from clean_ref
       or prior.paid_at is distinct from payout_at
       or prior.amount_pence is distinct from amount then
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
        'environment', saved.environment, 'status', saved.status,
        'reference', saved.reference, 'amount_pence', saved.amount_pence,
        'paid_at', saved.paid_at, 'paid_by', saved.paid_by, 'ledger', ledger
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Admin refund: one ledger line per real or simulated refund.
-- ---------------------------------------------------------------------------

create or replace function pagefold_admin_refund_purchase_ledger(
    p_id text,
    p_note text,
    p_stripe_refund_id text,
    p_amount integer default null,
    p_simulated boolean default false,
    p_event_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    p pagefold_purchases;
    saved pagefold_purchases;
    book_title text;
    remaining integer;
    amount integer;
    new_refunded integer;
    is_full boolean;
    env text;
    ledger jsonb;
    live_sale pagefold_ledger_txs;
    ext text;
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
    remaining := p.amount_pence - p.refunded_pence;
    if remaining <= 0 then
        raise exception 'purchase is already fully refunded' using errcode = 'P0001';
    end if;
    amount := coalesce(p_amount, remaining);
    if amount <= 0 or amount > remaining then
        raise exception 'refund amount must be between 1 and the amount left' using errcode = '22023';
    end if;
    new_refunded := p.refunded_pence + amount;
    is_full := new_refunded >= p.amount_pence;
    env := case when p_simulated then 'simulated' else p.environment::text end;

    update pagefold_purchases
    set refunded_pence = new_refunded,
        status = case when is_full then 'refunded' else 'paid' end,
        refunded_at = case when is_full then now() else refunded_at end,
        refunded_by = caller,
        refund_note = left(coalesce(p_note, ''), 500),
        refund_simulated = refund_simulated or p_simulated,
        stripe_refund_id = coalesce(nullif(trim(coalesce(p_stripe_refund_id, '')), ''), stripe_refund_id)
    where id = p_id
    returning * into p;

    if p_simulated then
        -- A database-only refund has no sale in the simulated ledger. Copy the
        -- sale's booked gross and author share so the simulated reversal uses
        -- the same split as the real sale and is kept out of live sums.
        select * into live_sale
        from pagefold_ledger_txs
        where environment = 'live' and kind = 'sale' and purchase_id = p.id
        order by created_at asc limit 1;
        ext := 'sim-admin:' || p.id || ':' || new_refunded::text;
        ledger := pagefold_ledger_post_refund(
            'simulated', 'refund', ext, p.id, p.currency, amount,
            'Simulated refund (Stripe not configured) — no real money',
            live_sale.gross_pence, live_sale.author_share_pence, live_sale.book_id, live_sale.author_id
        );
    else
        ext := coalesce(nullif(trim(coalesce(p_stripe_refund_id, '')), ''), nullif(trim(coalesce(p_event_id, '')), ''), 'admin:' || p.id || ':' || new_refunded::text);
        ledger := pagefold_ledger_post_refund(
            p.environment::text, 'refund', ext, p.id, p.currency, amount,
            'Admin refund'
        );
    end if;

    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (caller, 'refund_purchase', p.id, jsonb_build_object(
        'book_id', p.book_id, 'buyer_id', p.buyer_id, 'amount_pence', p.amount_pence,
        'refund_pence', amount, 'simulated', p_simulated,
        'note', left(coalesce(p_note, ''), 500)
    ));

    select title into book_title from pagefold_publisher_books where id = p.book_id;
    if p.refunded_pence - amount = 0 then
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
    end if;

    return jsonb_build_object(
        'purchase', to_jsonb(p),
        'simulated', p_simulated,
        'environment', env,
        'ledger', ledger
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Closed month statements (immutable snapshots of the live ledger)
-- ---------------------------------------------------------------------------

create or replace function pagefold_statement_close(
    p_publisher_id text,
    p_month text,
    p_environment text default 'live'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    env pagefold_money_env;
    existing pagefold_statements;
    agg record;
    made pagefold_statements;
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    if p_month is null or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
        raise exception 'bad month' using errcode = '22007';
    end if;
    if p_environment is null or p_environment not in ('live', 'simulated') then
        raise exception 'unknown ledger environment' using errcode = '22023';
    end if;
    if not exists (select 1 from pagefold_users where id = p_publisher_id) then
        raise exception 'no such publisher' using errcode = 'P0002';
    end if;
    env := p_environment;

    select * into existing
    from pagefold_statements
    where publisher_id = p_publisher_id and month = p_month and environment = env;
    if found then
        return jsonb_build_object('statement', to_jsonb(existing), 'already_closed', true);
    end if;

    select
        count(*) filter (where kind = 'sale')::int as sales_count,
        coalesce(sum(case when kind = 'sale' then gross_pence else 0 end), 0)::int as gross_pence,
        coalesce(sum(case when kind = 'sale' then processing_pence else 0 end), 0)::int as processing_pence,
        coalesce(sum(case when kind in ('refund', 'dispute_open') then refund_pence
                          when kind = 'dispute_close' then -gross_pence else 0 end), 0)::int as refunds_pence,
        coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then net_pence else 0 end), 0)::int as net_pence,
        coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then author_share_pence else 0 end), 0)::int as author_share_pence,
        coalesce(sum(case when kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then platform_share_pence else 0 end), 0)::int as platform_share_pence
    into agg
    from pagefold_ledger_txs
    where author_id = p_publisher_id and environment = env
      and to_char(created_at at time zone 'UTC', 'YYYY-MM') = p_month;

    insert into pagefold_statements (
        id, publisher_id, environment, month, currency, sales_count,
        gross_pence, processing_pence, refunds_pence, net_pence,
        author_share_pence, platform_share_pence, closed_by
    ) values (
        'st_' || left(md5(p_publisher_id || ':' || p_month || ':' || env), 20),
        p_publisher_id, env, p_month, 'gbp', agg.sales_count,
        agg.gross_pence, agg.processing_pence, agg.refunds_pence, agg.net_pence,
        agg.author_share_pence, agg.platform_share_pence, caller
    )
    on conflict (publisher_id, month, environment) do nothing
    returning * into made;

    if made.id is null then
        select * into existing
        from pagefold_statements
        where publisher_id = p_publisher_id and month = p_month and environment = env;
        return jsonb_build_object('statement', to_jsonb(existing), 'already_closed', true);
    end if;
    insert into pagefold_admin_audit (actor_id, action, target, detail)
    values (caller, 'close_statement', p_publisher_id || ':' || p_month, jsonb_build_object(
        'publisher_id', p_publisher_id, 'month', p_month, 'environment', env,
        'author_share_pence', made.author_share_pence
    ));
    return jsonb_build_object('statement', to_jsonb(made), 'already_closed', false);
end
$$;

create or replace function pagefold_statement_list(p_publisher_id text default null) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target text;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    target := nullif(trim(coalesce(p_publisher_id, '')), '');
    if target is null then
        target := caller;
    elsif target <> caller and not pagefold_is_admin() then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    if not pagefold_is_admin() and not pagefold_is_publisher() then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', s.id, 'publisher_id', s.publisher_id, 'environment', s.environment,
            'simulated', s.environment = 'simulated', 'month', s.month, 'currency', s.currency,
            'sales_count', s.sales_count, 'gross_pence', s.gross_pence,
            'processing_pence', s.processing_pence, 'refunds_pence', s.refunds_pence,
            'net_pence', s.net_pence, 'author_share_pence', s.author_share_pence,
            'platform_share_pence', s.platform_share_pence,
            'closed_at', s.closed_at, 'closed_by', s.closed_by
        ) order by s.month desc, s.environment)
        from pagefold_statements s
        where s.publisher_id = target
    ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------
-- Earnings dashboard read from the immutable ledger (live rows only)
-- ---------------------------------------------------------------------------

create or replace function pagefold_publisher_earnings(p_publisher_id text default null) returns jsonb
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
    months jsonb;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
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
    if not pagefold_is_admin() and not pagefold_is_publisher() then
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
    where environment = 'live'
      and (target is null or author_id = target);

    totals := totals || jsonb_build_object(
        'pending_pence', (totals ->> 'author_share_pence')::int - (totals ->> 'paid_pence')::int
    );

    select coalesce(jsonb_agg(jsonb_build_object(
        'book_id', t.book_id,
        'title', t.title,
        'sales_count', t.sales_count,
        'gross_pence', t.gross_pence,
        'processing_pence', t.processing_pence,
        'refunds_pence', t.refunds_pence,
        'net_pence', t.net_pence,
        'author_share_pence', t.author_share_pence,
        'platform_share_pence', t.platform_share_pence
    ) order by t.title), '[]'::jsonb) into books
    from (
        select tx.book_id,
               coalesce(min(b.title), '(removed book)') as title,
               count(*) filter (where tx.kind = 'sale')::int as sales_count,
               coalesce(sum(case when tx.kind = 'sale' then tx.gross_pence else 0 end), 0)::int as gross_pence,
               coalesce(sum(case when tx.kind = 'sale' then tx.processing_pence else 0 end), 0)::int as processing_pence,
               coalesce(sum(case when tx.kind in ('refund', 'dispute_open') then tx.refund_pence
                                 when tx.kind = 'dispute_close' then -tx.gross_pence else 0 end), 0)::int as refunds_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.net_pence else 0 end), 0)::int as net_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.author_share_pence else 0 end), 0)::int as author_share_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.platform_share_pence else 0 end), 0)::int as platform_share_pence
        from pagefold_ledger_txs tx
        left join pagefold_publisher_books b on b.id = tx.book_id
        where tx.environment = 'live'
          and tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close')
          and (target is null or tx.author_id = target)
        group by tx.book_id
    ) t;

    select coalesce(jsonb_agg(jsonb_build_object(
        'month', m.month,
        'sales_count', m.sales_count,
        'gross_pence', m.gross_pence,
        'processing_pence', m.processing_pence,
        'refunds_pence', m.refunds_pence,
        'net_pence', m.net_pence,
        'author_share_pence', m.author_share_pence,
        'paid_pence', m.paid_pence
    ) order by m.month), '[]'::jsonb) into months
    from (
        select to_char(tx.created_at at time zone 'UTC', 'YYYY-MM') as month,
               count(*) filter (where tx.kind = 'sale')::int as sales_count,
               coalesce(sum(case when tx.kind = 'sale' then tx.gross_pence else 0 end), 0)::int as gross_pence,
               coalesce(sum(case when tx.kind = 'sale' then tx.processing_pence else 0 end), 0)::int as processing_pence,
               coalesce(sum(case when tx.kind in ('refund', 'dispute_open') then tx.refund_pence
                                 when tx.kind = 'dispute_close' then -tx.gross_pence else 0 end), 0)::int as refunds_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.net_pence else 0 end), 0)::int as net_pence,
               coalesce(sum(case when tx.kind in ('sale', 'refund', 'dispute_open', 'dispute_close') then tx.author_share_pence else 0 end), 0)::int as author_share_pence,
               coalesce(sum(case when tx.kind = 'payout' then -tx.author_share_pence else 0 end), 0)::int as paid_pence
        from pagefold_ledger_txs tx
        where tx.environment = 'live'
          and (target is null or tx.author_id = target)
        group by 1
    ) m;

    return jsonb_build_object(
        'environment', 'live',
        'simulated', false,
        'currency', 'gbp',
        'totals', totals,
        'books', books,
        'months', months,
        'payout_note', 'Real payouts are not open yet. Lumcroft needs Stripe Connect approval and author identity checks (KYC) before it can send money. Until then, an admin records any payout by hand against the ledger.'
    );
end
$$;

create or replace function pagefold_publisher_earnings_transactions(
    p_limit integer default 100,
    p_publisher_id text default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    caller text := auth.user_id();
    target text;
    lim integer;
begin
    if caller is null then
        raise exception 'no signed in user' using errcode = '28000';
    end if;
    target := nullif(trim(coalesce(p_publisher_id, '')), '');
    if target is null then
        target := caller;
    elsif target <> caller and not pagefold_is_admin() then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    if not pagefold_is_admin() and not pagefold_is_publisher() then
        raise exception 'publisher only' using errcode = '42501';
    end if;
    lim := greatest(1, least(coalesce(p_limit, 100), 500));
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', t.id, 'kind', t.kind, 'status', t.status,
            'environment', t.environment, 'simulated', t.environment = 'simulated',
            'provider_reference', t.external_id,
            'purchase_id', t.purchase_id, 'book_id', t.book_id,
            'book_title', coalesce(b.title, '(removed book)'),
            'currency', t.currency,
            'gross_pence', t.gross_pence, 'processing_pence', t.processing_pence,
            'refund_pence', t.refund_pence, 'net_pence', t.net_pence,
            'author_share_pence', t.author_share_pence,
            'platform_share_pence', t.platform_share_pence,
            'memo', t.memo, 'created_at', t.created_at
        ) order by t.created_at desc, t.id desc)
        from (
            select * from pagefold_ledger_txs
            where environment = 'live' and author_id = target
            order by created_at desc, id desc
            limit lim
        ) t
        left join pagefold_publisher_books b on b.id = t.book_id
    ), '[]'::jsonb);
end
$$;

create or replace function pagefold_admin_ledger_list(
    p_limit integer default 100,
    p_environment text default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    lim integer;
    env text := nullif(trim(coalesce(p_environment, '')), '');
begin
    if not pagefold_is_admin() then
        raise exception 'admin only' using errcode = '42501';
    end if;
    if env is not null and env not in ('live', 'simulated') then
        raise exception 'unknown ledger environment' using errcode = '22023';
    end if;
    lim := greatest(1, least(coalesce(p_limit, 100), 500));
    return coalesce((
        select jsonb_agg(item order by item->>'created_at' desc)
        from (
            select jsonb_build_object(
                'id', t.id, 'kind', t.kind, 'status', t.status,
                'environment', t.environment, 'simulated', t.environment = 'simulated',
                'provider_reference', t.external_id,
                'purchase_id', t.purchase_id, 'book_id', t.book_id,
                'book_title', coalesce(b.title, '(removed book)'),
                'author_id', t.author_id,
                'author_name', coalesce(nullif(u.display_name, ''), nullif(u.email, ''), ''),
                'buyer_id', p.buyer_id, 'buyer_name', coalesce(nullif(bu.display_name, ''), nullif(bu.email, ''), ''),
                'currency', t.currency,
                'gross_pence', t.gross_pence, 'processing_pence', t.processing_pence,
                'refund_pence', t.refund_pence, 'net_pence', t.net_pence,
                'author_share_pence', t.author_share_pence,
                'platform_share_pence', t.platform_share_pence,
                'memo', t.memo, 'created_at', t.created_at,
                'entries', coalesce((
                    select jsonb_agg(jsonb_build_object(
                        'account', e.account, 'owner_id', e.owner_id,
                        'amount_pence', e.amount_pence, 'line_kind', e.line_kind
                    ) order by e.id)
                    from pagefold_ledger_entries e where e.tx_id = t.id
                ), '[]'::jsonb)
            ) as item
            from (
                select * from pagefold_ledger_txs
                where env is null or environment = env::pagefold_money_env
                order by created_at desc, id desc
                limit lim
            ) t
            left join pagefold_publisher_books b on b.id = t.book_id
            left join pagefold_users u on u.id = t.author_id
            left join pagefold_purchases p on p.id = t.purchase_id
            left join pagefold_users bu on bu.id = p.buyer_id
        ) rows
    ), '[]'::jsonb);
end
$$;
