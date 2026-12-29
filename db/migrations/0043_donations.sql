-- Donations to Lumcroft, kept apart from book sales.
--
-- One row is written for each paid donation Checkout Session by the signed
-- Stripe webhook. A donation is a gift: it writes nothing to pagefold_purchases,
-- pagefold_ledger_txs, pagefold_ledger_entries or any publisher payout, and no
-- book revenue ever counts it.
--
-- The table has forced row level security and no policy for the app role, so
-- only the security definer function below reads or writes it.

create table if not exists lumcroft_donations (
    id text primary key,
    stripe_checkout_session_id text not null unique,
    stripe_payment_intent_id text,
    stripe_subscription_id text,
    interval text not null default 'one_time' check (interval in ('one_time', 'monthly')),
    amount_pence integer not null check (amount_pence > 0),
    currency text not null default 'gbp',
    status text not null default 'paid' check (status in ('paid')),
    stripe_event_id text,
    paid_at timestamptz not null default now(),
    created_at timestamptz not null default now()
);

create index if not exists lumcroft_donations_paid_at on lumcroft_donations (paid_at desc);

alter table lumcroft_donations enable row level security;
alter table lumcroft_donations force row level security;

-- Record one paid donation session. A repeated Stripe event for the same
-- session changes nothing and reports `duplicate: true`.
create or replace function pagefold_donation_record(
    p_session_id text,
    p_payment_intent_id text,
    p_subscription_id text,
    p_interval text,
    p_amount_pence integer,
    p_currency text,
    p_event_id text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    clean_session text := trim(coalesce(p_session_id, ''));
    clean_interval text := case when lower(trim(coalesce(p_interval, ''))) = 'monthly' then 'monthly' else 'one_time' end;
    inserted boolean := false;
    saved lumcroft_donations%rowtype;
begin
    if clean_session = '' then
        raise exception 'A donation needs its checkout session.' using errcode = '22023';
    end if;
    if p_amount_pence is null or p_amount_pence <= 0 then
        raise exception 'A donation needs a positive amount.' using errcode = '22023';
    end if;

    insert into lumcroft_donations (
        id,
        stripe_checkout_session_id,
        stripe_payment_intent_id,
        stripe_subscription_id,
        interval,
        amount_pence,
        currency,
        status,
        stripe_event_id
    ) values (
        'don_' || left(md5(clean_session), 20),
        clean_session,
        nullif(trim(coalesce(p_payment_intent_id, '')), ''),
        nullif(trim(coalesce(p_subscription_id, '')), ''),
        clean_interval,
        p_amount_pence,
        lower(trim(coalesce(nullif(p_currency, ''), 'gbp'))),
        'paid',
        nullif(trim(coalesce(p_event_id, '')), '')
    )
    on conflict (stripe_checkout_session_id) do nothing;
    inserted := found;

    select * into saved from lumcroft_donations where stripe_checkout_session_id = clean_session;
    return jsonb_build_object('donation_id', saved.id, 'duplicate', not inserted);
end
$$;
