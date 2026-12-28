// Run the Lumcroft migrations against one Postgres database.
//
//     DATABASE_URL="postgres://..." npm run migrate
//
// The address is read from the environment and never printed. Every file in
// db/migrations has a unique number and is recorded once in schema_migrations.
// A recorded file is skipped. Each new file runs in one transaction and is
// recorded in the same transaction, so a failed file leaves no partial schema
// and no record. A database that was migrated before this table existed runs
// every file once, which is safe because all old files are idempotent.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const defaultFolder = join(here, "..", "..", "..", "db", "migrations");

export function checksumOf(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

/// Apply every migration file in `folder` that is not yet recorded in
/// `schema_migrations`. `client` only needs `query(sql, params?)`, which is
/// true for a pg Client and for the PGlite adapter used in tests.
export async function runMigrations(client, folder = defaultFolder, log = console.log) {
  await client.query(
    `create table if not exists schema_migrations (
       name text primary key,
       checksum text not null,
       applied_at timestamptz not null default now()
     )`,
  );
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  if (files.length === 0) {
    throw new Error(`No .sql files in ${folder}`);
  }
  const recorded = new Map(
    (await client.query("select name, checksum from schema_migrations")).rows.map((row) => [
      row.name,
      row.checksum,
    ]),
  );
  let ran = 0;
  let skipped = 0;
  for (const name of files) {
    const sql = await readFile(join(folder, name), "utf8");
    const checksum = checksumOf(sql);
    if (recorded.has(name)) {
      skipped += 1;
      if (recorded.get(name) !== checksum) {
        log(`Skipped ${name} (already applied; the file changed since it was recorded).`);
      }
      continue;
    }
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query(
        "insert into schema_migrations (name, checksum) values ($1, $2)",
        [name, checksum],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw new Error(`${name}: ${error.message}`, { cause: error });
    }
    ran += 1;
    log(`Ran ${name}.`);
  }
  return { ran, skipped, total: files.length };
}

async function main() {
  const pg = (await import("pg")).default;
  const address = (process.env.DATABASE_URL ?? "").trim();
  if (!address) {
    console.error("Set DATABASE_URL to the database address. It is not printed.");
    process.exit(1);
  }
  const client = new pg.Client({
    connectionString: address,
    ssl: address.includes("sslmode=") ? undefined : { rejectUnauthorized: false },
  });
  let counts = { ran: 0, total: 0 };
  try {
    await client.connect();
    const version = await client.query("select current_setting('server_version') as version");
    console.log(`Connected to Postgres ${version.rows[0].version}.`);
    counts = await runMigrations(client, defaultFolder);
    const tables = await client.query(
      `select count(*)::int as count from information_schema.tables
       where table_schema = 'public' and table_name like 'pagefold_%'`,
    );
    const guarded = await client.query(
      `select count(*)::int as count from pg_tables
       where schemaname = 'public' and tablename like 'pagefold_%' and rowsecurity`,
    );
    console.log(`${tables.rows[0].count} Lumcroft tables, ${guarded.rows[0].count} with row level security.`);
  } catch (error) {
    console.error(`Migration stopped: ${error.message}`);
    if (error.cause?.code ?? error.code) {
      console.error(`Postgres code ${error.cause?.code ?? error.code}.`);
    }
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
    console.log(`${counts.ran} of ${counts.total} migration files ran.`);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  await main();
}
