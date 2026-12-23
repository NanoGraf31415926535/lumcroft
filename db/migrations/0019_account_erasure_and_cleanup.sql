-- Privacy cleanup from the legal and privacy audit.
--
-- Publisher preview events counted reads for the dashboard. The account id of
-- the visitor was written into the event row but never read back, so stop
-- storing it. Delete the old values too.

alter table pagefold_publisher_events drop column if exists user_id;

create or replace function pagefold_publisher_events_track(p_book_id text, p_kind text) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    b_status text;
begin
    if p_kind not in ('preview', 'view') then
        raise exception 'unknown event' using errcode = '22023';
    end if;
    select status into b_status from pagefold_publisher_books where id = p_book_id;
    if not found or b_status <> 'approved' then
        return jsonb_build_object('tracked', false);
    end if;
    insert into pagefold_publisher_events (book_id, kind)
    values (p_book_id, p_kind);
    return jsonb_build_object('tracked', true);
end
$$;

-- A publisher cannot update purchase rows under the owner policy, so account
-- erasure replaces the publisher name snapshot through this narrow function.
create or replace function pagefold_erase_publisher_purchases(target text) returns void
language sql
security definer
set search_path = public, pg_temp
as $$
    update pagefold_purchases
    set publisher_name = 'Pagefold publisher'
    where publisher_id = target;
$$;
