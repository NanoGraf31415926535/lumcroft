// Shared test schema loader: every .sql file in db/migrations, in name order.

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { PGlite } from "@electric-sql/pglite";

export const migrationsFolder = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
);

export async function migrationFiles(): Promise<string[]> {
  return (await readdir(migrationsFolder)).filter((name) => name.endsWith(".sql")).sort();
}

export async function applyMigrations(pg: PGlite): Promise<void> {
  for (const name of await migrationFiles()) {
    await pg.exec(await readFile(join(migrationsFolder, name), "utf8"));
  }
}
