-- Keep accounting records when an account is erased.
--
-- Financial rows (purchases and payouts) outlive the account row: a purchase
-- keeps the book title and publisher name as a snapshot, its links are set to
-- null rather than deleted if a book or account row is ever removed, and a
-- payout cannot be removed by a user delete. The Worker erases an account by
-- anonymising the pagefold_users row, so the purchase and payout links stay
-- in place.

-- ---------------------------------------------------------------------------
-- Purchase snapshots
-- ---------------------------------------------------------------------------

alter table pagefold_purchases
    add column if not exists book_title text not null default '';

alter table pagefold_purchases
    add column if not exists publisher_name text not null default '';

create or replace function pagefold_purchase_snapshot() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    b pagefold_publisher_books;
    name_text text;
begin
    if new.book_id is not null and (new.book_title = '' or new.publisher_name = '') then
        select * into b from pagefold_publisher_books where id = new.book_id;
        if found then
            if new.book_title = '' then
                new.book_title := b.title;
            end if;
            if new.publisher_name = '' then
                select coalesce(
                    nullif(u.display_name, ''),
                    nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
                    'Pagefold publisher'
                ) into name_text
                from pagefold_users u
                left join auth_credentials c on c.user_id = u.id
                where u.id = b.publisher_id;
                new.publisher_name := coalesce(name_text, 'Pagefold publisher');
            end if;
        end if;
    end if;
    return new;
end
$$;

drop trigger if exists pagefold_purchase_snapshot on pagefold_purchases;
create trigger pagefold_purchase_snapshot
before insert or update on pagefold_purchases
for each row execute function pagefold_purchase_snapshot();

update pagefold_purchases p
set book_title = coalesce(nullif(p.book_title, ''), b.title, '')
from pagefold_publisher_books b
where p.book_id = b.id and p.book_title = '';

update pagefold_purchases p
set publisher_name = coalesce(
    nullif(p.publisher_name, ''),
    nullif(u.display_name, ''),
    nullif(split_part(coalesce(nullif(u.email, ''), c.email, ''), '@', 1), ''),
    'Pagefold publisher'
)
from pagefold_users u
left join auth_credentials c on c.user_id = u.id
where p.publisher_id = u.id and p.publisher_name = '';

-- ---------------------------------------------------------------------------
-- Financial foreign keys never cascade a delete
-- ---------------------------------------------------------------------------

alter table pagefold_purchases alter column book_id drop not null;
alter table pagefold_purchases drop constraint if exists pagefold_purchases_book_id_fkey;
alter table pagefold_purchases
    add constraint pagefold_purchases_book_id_fkey
    foreign key (book_id) references pagefold_publisher_books (id) on delete set null;

alter table pagefold_purchases alter column buyer_id drop not null;
alter table pagefold_purchases drop constraint if exists pagefold_purchases_buyer_id_fkey;
alter table pagefold_purchases
    add constraint pagefold_purchases_buyer_id_fkey
    foreign key (buyer_id) references pagefold_users (id) on delete set null;

alter table pagefold_purchases alter column publisher_id drop not null;
alter table pagefold_purchases drop constraint if exists pagefold_purchases_publisher_id_fkey;
alter table pagefold_purchases
    add constraint pagefold_purchases_publisher_id_fkey
    foreign key (publisher_id) references pagefold_users (id) on delete set null;

alter table pagefold_publisher_payouts drop constraint if exists pagefold_publisher_payouts_publisher_id_fkey;
alter table pagefold_publisher_payouts
    add constraint pagefold_publisher_payouts_publisher_id_fkey
    foreign key (publisher_id) references pagefold_users (id) on delete restrict;
