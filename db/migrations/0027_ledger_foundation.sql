-- P0.5 Ledger foundation and money types.
--
-- Money is stored as integer pence in a pagefold_money domain (>= 0 for
-- non-negative amounts); signed ledger lines use plain integer pence. The
-- currency domain is a three letter lower case code, default gbp. The ledger
-- is append-only: triggers refuse every update and delete on transactions and
-- entries. Live and simulated postings share the tables but are separated by
-- the environment column in every idempotency key.
--
-- The webhook wiring that posts real sales arrives in P2. P0 provides the
-- schema, the split rule and an idempotent posting function with tests.

do $$
begin
    if not exists (select 1 from pg_type where typname = 'pagefold_money') then
        create domain pagefold_money as integer check (value >= 0);
    end if;
    if not exists (select 1 from pg_type where typname = 'pagefold_money_env') then
        create domain pagefold_money_env as text check (value in ('live', 'simulated'));
    end if;
    if not exists (select 1 from pg_type where typname = 'pagefold_currency') then
        create domain pagefold_currency as text check (value ~ '^[a-z]{3}$');
    end if;
end
$$;

create table if not exists pagefold_ledger_txs (
    id text primary key,
    environment pagefold_money_env not null default 'live',
    kind text not null check (kind in ('sale', 'refund', 'dispute_open', 'dispute_close', 'fee_adjustment', 'payout', 'opening')),
    external_id text,
    purchase_id text,
    book_id text,
    author_id text,
    currency pagefold_currency not null default 'gbp',
    gross_pence pagefold_money not null default 0,
    processing_pence pagefold_money not null default 0,
    refund_pence pagefold_money not null default 0,
    net_pence integer not null default 0,
    author_share_pence integer not null default 0,
    platform_share_pence integer not null default 0,
    memo text not null default '',
    created_at timestamptz not null default now()
);

create unique index if not exists pagefold_ledger_txs_external
    on pagefold_ledger_txs (environment, kind, external_id)
    where external_id is not null;

create index if not exists pagefold_ledger_txs_author
    on pagefold_ledger_txs (author_id, environment, created_at desc);

create index if not exists pagefold_ledger_txs_purchase
    on pagefold_ledger_txs (purchase_id) where purchase_id is not null;

create table if not exists pagefold_ledger_entries (
    id bigserial primary key,
    tx_id text not null references pagefold_ledger_txs (id) on delete restrict,
    environment pagefold_money_env not null,
    account text not null check (account in ('author', 'platform', 'processing', 'buyer_refund')),
    owner_id text,
    currency pagefold_currency not null default 'gbp',
    amount_pence integer not null,
    line_kind text not null check (line_kind in (
        'sale', 'processing_fee', 'author_share', 'platform_share',
        'refund', 'dispute_hold', 'payout', 'reversal', 'opening'
    )),
    created_at timestamptz not null default now()
);

create index if not exists pagefold_ledger_entries_tx
    on pagefold_ledger_entries (tx_id);

create index if not exists pagefold_ledger_entries_owner
    on pagefold_ledger_entries (owner_id, environment, created_at desc);

alter table pagefold_ledger_txs enable row level security;
alter table pagefold_ledger_txs force row level security;
drop policy if exists pagefold_ledger_txs_owner on pagefold_ledger_txs;
create policy pagefold_ledger_txs_owner on pagefold_ledger_txs
    for all using (pagefold_is_admin() or author_id = auth.user_id())
    with check (pagefold_is_admin());

alter table pagefold_ledger_entries enable row level security;
alter table pagefold_ledger_entries force row level security;
drop policy if exists pagefold_ledger_entries_owner on pagefold_ledger_entries;
create policy pagefold_ledger_entries_owner on pagefold_ledger_entries
    for all using (pagefold_is_admin() or owner_id = auth.user_id())
    with check (pagefold_is_admin());

-- ---------------------------------------------------------------------------
-- Money helpers
-- ---------------------------------------------------------------------------

create or replace function pagefold_money_format(p_pence integer, p_currency text default 'gbp') returns text
language sql
immutable
as $$
    select coalesce(nullif(p_currency, ''), 'gbp') || ' ' ||
           to_char(coalesce(p_pence, 0)::numeric / 100, 'FM999999990.00')
$$;

-- Round a positive numeric pence value to the nearest integer (half up).
create or replace function pagefold_money_round(p_pence numeric) returns integer
language sql
immutable
as $$
    select floor(coalesce(p_pence, 0) + 0.5)::integer
$$;

-- Net revenue split: author = floor(net / 2), platform = remainder.
-- 960 -> 480 / 480; 961 -> 480 / 481. A negative net is refused.
create or replace function pagefold_split_net(p_net integer) returns jsonb
language plpgsql
immutable
as $$
declare
    clean integer := greatest(coalesce(p_net, 0), 0);
    author_share integer;
begin
    if p_net is null or p_net < 0 then
        raise exception 'net revenue cannot be negative' using errcode = '22023';
    end if;
    author_share := floor(clean::numeric / 2)::integer;
    return jsonb_build_object(
        'author', author_share,
        'platform', clean - author_share,
        'net', clean
    );
end
$$;

-- ---------------------------------------------------------------------------
-- Append-only ledger
-- ---------------------------------------------------------------------------

create or replace function pagefold_ledger_append_only() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    raise exception 'the ledger is append-only' using errcode = '42501';
end
$$;

drop trigger if exists pagefold_ledger_txs_append_only on pagefold_ledger_txs;
create trigger pagefold_ledger_txs_append_only
before update or delete on pagefold_ledger_txs
for each row execute function pagefold_ledger_append_only();

drop trigger if exists pagefold_ledger_entries_append_only on pagefold_ledger_entries;
create trigger pagefold_ledger_entries_append_only
before update or delete on pagefold_ledger_entries
for each row execute function pagefold_ledger_append_only();

-- Post one paid sale. Repeating the same environment, kind and external_id
-- returns the existing transaction and writes nothing. The entries record the
-- gross sale on the platform account, the processing fee, and the author
-- share moved from the platform account to the author. The platform account
-- keeps the platform share as its remaining balance, and the tx row stores
-- all three shares.
create or replace function pagefold_ledger_post_sale(
    p_environment text,
    p_external_id text,
    p_purchase_id text,
    p_book_id text,
    p_author_id text,
    p_currency text,
    p_gross_pence integer,
    p_processing_pence integer,
    p_memo text default '',
    p_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    env pagefold_money_env;
    cur pagefold_currency;
    ext text := nullif(trim(coalesce(p_external_id, '')), '');
    existing text;
    tx_id text;
    net integer;
    shares jsonb;
    author_share integer;
    platform_share integer;
begin
    if p_environment is null or p_environment not in ('live', 'simulated') then
        raise exception 'unknown ledger environment' using errcode = '22023';
    end if;
    if p_currency is null or p_currency !~ '^[a-z]{3}$' then
        raise exception 'currency must be a three letter lower case code' using errcode = '22023';
    end if;
    if p_gross_pence is null or p_gross_pence < 0 then
        raise exception 'gross amount cannot be negative' using errcode = '22023';
    end if;
    if p_processing_pence is null or p_processing_pence < 0 then
        raise exception 'processing amount cannot be negative' using errcode = '22023';
    end if;
    if p_processing_pence > p_gross_pence then
        raise exception 'processing fee cannot be larger than the gross amount' using errcode = '22023';
    end if;

    if ext is not null then
        select id into existing
        from pagefold_ledger_txs
        where environment = p_environment and kind = 'sale' and external_id = ext;
        if existing is not null then
            return jsonb_build_object('posted', false, 'tx_id', existing);
        end if;
    end if;

    env := p_environment;
    cur := p_currency;
    net := p_gross_pence - p_processing_pence;
    shares := pagefold_split_net(net);
    author_share := (shares ->> 'author')::integer;
    platform_share := (shares ->> 'platform')::integer;
    tx_id := coalesce(
        nullif(trim(coalesce(p_id, '')), ''),
        'lt_' || left(md5(coalesce(p_environment, '') || ':' || coalesce(ext, '') || ':' ||
                         coalesce(p_purchase_id, '') || ':' || clock_timestamp()::text || random()::text), 20)
    );

    insert into pagefold_ledger_txs (
        id, environment, kind, external_id, purchase_id, book_id, author_id,
        currency, gross_pence, processing_pence, refund_pence, net_pence,
        author_share_pence, platform_share_pence, memo
    ) values (
        tx_id, env, 'sale', ext, nullif(trim(coalesce(p_purchase_id, '')), ''),
        nullif(trim(coalesce(p_book_id, '')), ''), nullif(trim(coalesce(p_author_id, '')), ''),
        cur, p_gross_pence, p_processing_pence, 0, net,
        author_share, platform_share, left(coalesce(p_memo, ''), 500)
    );

    insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
    values (tx_id, env, 'platform', null, cur, p_gross_pence, 'sale');

    if p_processing_pence > 0 then
        insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
        values
            (tx_id, env, 'platform', null, cur, -p_processing_pence, 'processing_fee'),
            (tx_id, env, 'processing', null, cur, p_processing_pence, 'processing_fee');
    end if;

    if author_share > 0 then
        insert into pagefold_ledger_entries (tx_id, environment, account, owner_id, currency, amount_pence, line_kind)
        values
            (tx_id, env, 'platform', null, cur, -author_share, 'author_share'),
            (tx_id, env, 'author', nullif(trim(coalesce(p_author_id, '')), ''), cur, author_share, 'author_share');
    end if;

    return jsonb_build_object(
        'posted', true,
        'tx_id', tx_id,
        'environment', env,
        'external_id', ext,
        'gross_pence', p_gross_pence,
        'processing_pence', p_processing_pence,
        'net_pence', net,
        'author_share_pence', author_share,
        'platform_share_pence', platform_share,
        'currency', cur
    );
end
$$;
