// Run the Pagefold migrations against one Postgres database.
//
//     DATABASE_URL="postgres://..." npm run migrate
//
// The address is read from the environment and never printed. Every file in
// db/migrations runs in name order, once per run. The SQL is written so that a
// second run changes nothing.

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const here = dirname(fileURLToPath(import.meta.url));
const folder = join(here, "..", "..", "..", "db", "migrations");
const address = (process.env.DATABASE_URL ?? "").trim();

if (!address) {
  console.error("Set DATABASE_URL to the database address. It is not printed.");
  process.exit(1);
}

const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
if (files.length === 0) {
  console.error(`No .sql files in ${folder}`);
  process.exit(1);
}

const client = new pg.Client({
  connectionString: address,
  ssl: address.includes("sslmode=") ? undefined : { rejectUnauthorized: false },
});

let ran = 0;
try {
  await client.connect();
  const version = await client.query("select current_setting('server_version') as version");
  console.log(`Connected to Postgres ${version.rows[0].version}.`);
  for (const name of files) {
    const sql = await readFile(join(folder, name), "utf8");
    await client.query(sql);
    ran += 1;
    console.log(`Ran ${name}.`);
  }
  const tables = await client.query(
    `select count(*)::int as count from information_schema.tables
     where table_schema = 'public' and table_name like 'pagefold_%'`,
  );
  const guarded = await client.query(
    `select count(*)::int as count from pg_tables
     where schemaname = 'public' and tablename like 'pagefold_%' and rowsecurity`,
  );
  console.log(`${tables.rows[0].count} Pagefold tables, ${guarded.rows[0].count} with row level security.`);
} catch (error) {
  console.error(`Migration stopped: ${error.message}`);
  if (error.code) {
    console.error(`Postgres code ${error.code}.`);
  }
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
  console.log(`${ran} of ${files.length} migration files ran.`);
}
