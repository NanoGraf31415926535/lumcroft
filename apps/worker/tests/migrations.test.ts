// Migration hygiene: unique numbered files, one definition per SQL function,
// a tracked first run, a no-op second run, idempotent re-apply, RLS on every
// pagefold table and a read-only schema report.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { runMigrations } from "../tools/migrate.mjs";
import { verifySchema } from "../tools/verify-schema.mjs";
import { migrationFiles, migrationsFolder } from "./schema.ts";

function clientFor(pg: PGlite) {
  return {
    async query(sql: string, params?: unknown[]) {
      if (params && params.length > 0) {
        const answer = await pg.query(sql, params);
        return { rows: answer.rows as Record<string, unknown>[] };
      }
      if (/^\s*(select|show)\b/i.test(sql)) {
        const answer = await pg.query(sql);
        return { rows: answer.rows as Record<string, unknown>[] };
      }
      await pg.exec(sql);
      return { rows: [] as Record<string, unknown>[] };
    },
  };
}

test("migration files have unique numbers and one definition per SQL function", async () => {
  const files = await migrationFiles();
  const numbers = files.map((name) => name.slice(0, 4));
  assert.equal(new Set(numbers).size, numbers.length, "each migration number is used once");
  assert.deepEqual(numbers, [...numbers].sort(), "files are ordered by number");
  assert.equal(files.filter((name) => name.startsWith("0017")).length, 1);
  assert.equal(files.filter((name) => name.startsWith("0022")).length, 1);

  const definitions = new Map<string, string[]>();
  for (const name of files) {
    const sql = await readFile(join(migrationsFolder, name), "utf8");
    for (const line of sql.split("\n")) {
      const match = /^create (?:or replace )?function ([a-z0-9_]+)\s*\(/i.exec(line);
      if (match?.[1]) {
        const list = definitions.get(match[1]) ?? [];
        list.push(name);
        definitions.set(match[1], list);
      }
    }
  }
  const duplicates = [...definitions.entries()].filter(([, owners]) => owners.length > 1);
  assert.deepEqual(
    duplicates.map(([name, owners]) => `${name}: ${owners.join(", ")}`),
    [],
    "each SQL function has one definition in one file",
  );
  assert.ok(definitions.has("pagefold_author_me"));
  assert.ok(definitions.has("pagefold_ledger_post_sale"));
  assert.ok(definitions.has("pagefold_publisher_access"));
});

test("the runner records files once, skips a second run, and the schema has RLS everywhere", async () => {
  const pg = await PGlite.create();
  try {
    const client = clientFor(pg);
    const files = await migrationFiles();
    const first = await runMigrations(client, migrationsFolder, () => {});
    assert.equal(first.ran, files.length);
    assert.equal(first.skipped, 0);

    const recorded = await pg.query<{ name: string }>("select name from schema_migrations order by name");
    assert.deepEqual(recorded.rows.map((row) => row.name), files);

    const second = await runMigrations(client, migrationsFolder, () => {});
    assert.equal(second.ran, 0);
    assert.equal(second.skipped, files.length);

    // A legacy database without a tracking row is safe to re-apply: all old
    // files are idempotent.
    for (const name of files) {
      await pg.exec(await readFile(join(migrationsFolder, name), "utf8"));
    }

    const report = await verifySchema(client, migrationsFolder);
    assert.deepEqual(report.missingTablesGuarded, []);
    assert.deepEqual(report.missingFunctions, []);
    assert.deepEqual(report.unrecorded, []);
    assert.ok(report.tables.length > 30);
    const weak = report.tables.filter((row: { rowsecurity: boolean }) => !row.rowsecurity);
    assert.deepEqual(weak, [], "every pagefold table has row level security");
    const p0 = new Set([
      "pagefold_author_profiles",
      "pagefold_pen_names",
      "pagefold_consent_records",
      "pagefold_works",
      "pagefold_editions",
      "pagefold_ledger_txs",
      "pagefold_ledger_entries",
      "pagefold_entitlements",
      "pagefold_book_files",
    ]);
    const p0Weak = report.tables.filter(
      (row: { tablename: string; rowsecurity: boolean; forced: boolean }) =>
        p0.has(row.tablename) && (!row.rowsecurity || !row.forced),
    );
    assert.deepEqual(p0Weak, [], "every P0 table has forced row level security");
  } finally {
    await pg.close();
  }
});
