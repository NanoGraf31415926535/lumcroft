-- Migration tracking table.
--
-- apps/worker/tools/migrate.mjs creates this table before it runs any file.
-- The same statement is repeated here so a database that applies migration
-- files directly, such as the PGlite test databases, has the table too.

create table if not exists schema_migrations (
    name text primary key,
    checksum text not null,
    applied_at timestamptz not null default now()
);
