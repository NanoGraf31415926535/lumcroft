// Read-only schema check against a live database (Neon).
//
//     DATABASE_URL="postgres://..." npm run verify-schema
//
// Only SELECT statements run here: no INSERT, UPDATE, DELETE, DDL or
// transaction that writes. It reports pagefold tables and RLS flags, whether
// every SQL function defined in db/migrations exists, and which migration
// files are recorded in schema_migrations. A missing table or function is
// reported; nothing is changed.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { defaultFolder } from "./migrate.mjs";

function definedFunctions(sql) {
  const names = [];
  for (const line of sql.split("\n")) {
    const match = /^create (?:or replace )?function ([a-z0-9_]+)\s*\(/i.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
}

export async function verifySchema(client, folder = defaultFolder) {
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  const expected = new Map();
  for (const name of files) {
    for (const fn of definedFunctions(await readFile(join(folder, name), "utf8"))) {
      expected.set(fn, name);
    }
  }
  const tables = await client.query(
    `select t.tablename, t.rowsecurity, c.relforcerowsecurity as forced
       from pg_tables t
       join pg_class c on c.relname = t.tablename
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = t.schemaname
      where t.schemaname = 'public' and t.tablename like 'pagefold_%'
      order by t.tablename`,
  );
  const functions = await client.query(
    `select distinct p.proname
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'`,
  );
  const present = new Set(functions.rows.map((row) => row.proname));
  const tracked = await client.query(
    `select exists(
       select 1 from information_schema.tables
       where table_schema = 'public' and table_name = 'schema_migrations'
     ) as present`,
  );
  const applied = tracked.rows[0]?.present
    ? (await client.query("select name from schema_migrations order by name")).rows.map((row) => row.name)
    : [];
  return {
    files,
    tables: tables.rows,
    missingTablesGuarded: tables.rows.filter((row) => !row.rowsecurity).map((row) => row.tablename),
    missingFunctions: [...expected.keys()].filter((name) => !present.has(name)),
    applied,
    unrecorded: files.filter((name) => !applied.includes(name)),
  };
}

async function main() {
  const address = (process.env.DATABASE_URL ?? "").trim();
  if (!address) {
    console.error("Set DATABASE_URL to the database address. It is not printed.");
    process.exit(1);
  }
  const client = new pg.Client({
    connectionString: address,
    ssl: address.includes("sslmode=") ? undefined : { rejectUnauthorized: false },
  });
  try {
    await client.connect();
    const report = await verifySchema(client);
    console.log(`${report.tables.length} pagefold tables; ${report.tables.filter((t) => t.rowsecurity).length} with RLS.`);
    for (const name of report.missingTablesGuarded) console.log(`NO RLS: ${name}`);
    for (const name of report.missingFunctions) console.log(`MISSING FUNCTION: ${name}`);
    for (const name of report.unrecorded) console.log(`NOT RECORDED in schema_migrations: ${name}`);
    const ok =
      report.missingTablesGuarded.length === 0 &&
      report.missingFunctions.length === 0 &&
      report.unrecorded.length === 0;
    console.log(ok ? "Schema matches db/migrations." : "Schema differs from db/migrations (read-only report).");
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.error(`Schema check stopped: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  await main();
}
