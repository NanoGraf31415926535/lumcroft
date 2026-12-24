-- Replace the old app name in rows that were written before the rename.
-- Table and column names stay as they are. Only display text changes.

update pagefold_notifications
set title = 'Welcome to Lumcroft'
where kind = 'welcome' and title = 'Welcome to Pagefold';

update pagefold_purchases
set publisher_name = 'Lumcroft publisher'
where publisher_name = 'Pagefold publisher';

update pagefold_reserved_emails
set reason = 'lumcroft owner'
where email = 'artemsakhnyuk33@gmail.com' and reason = 'pagefold owner';
