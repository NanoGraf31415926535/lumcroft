-- Two pages side by side are the default on a wide window.
--
-- The older default was one page, so a new shelf carried 'single' in its
-- settings. Replace the default document for a shelf that has no settings row
-- yet. Existing rows are migrated once by the reader settings version.

create or replace function pagefold_settings_default() returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'theme', 'paper',
        'font', 'serif',
        'size', 18,
        'line_height', 1.5,
        'margin', 1,
        'layout', 'spread',
        'extra', '{}'::jsonb
    )
$$;
