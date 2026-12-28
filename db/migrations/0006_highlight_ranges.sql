-- Reader highlights keep their character range in the chapter.
--
-- A highlight or a note names the chapter and the characters that were marked,
-- so the reader can find the place again after a font size or a theme changes.
-- The older `block` column stays for the terminal reader.
--
-- The shelf document functions are replaced, not changed in place, so a
-- database that already ran the first migration gets the new fields too.

alter table pagefold_highlights add column if not exists start_char integer not null default 0;
alter table pagefold_highlights add column if not exists end_char integer not null default 0;
alter table pagefold_notes add column if not exists start_char integer not null default 0;
alter table pagefold_notes add column if not exists end_char integer not null default 0;

-- The shelf document functions now live in 0010_chosen_copy.sql.
