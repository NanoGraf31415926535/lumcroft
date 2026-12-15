// The one place the shelf service reaches Postgres.
//
// A request becomes one transaction. The first statement puts the user id
// in the transaction as the JWT claims, so the row level security policies of
// db/migrations/0002_rls.sql decide what the statements may read and write.
// Nothing else in this service ever names a user id.
//
// Two drivers use this interface: the Neon HTTP driver, which is what the
// deployed Worker uses, and PGlite, which is a real Postgres in WebAssembly and
// lets the tests run the same SQL without a live database.

/// One statement and its values.
export interface Query {
  text: string;
  values?: unknown[];
}

/// The answer of one statement: its rows.
export type Rows = Record<string, unknown>[];

/// A database that runs one transaction with the claims of one user.
export interface Db {
  run(owner: string | null, queries: Query[]): Promise<Rows[]>;
}

/// A database that answers Postgres errors with their code.
export class DbError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/// The claims of a request, as the policies read them.
export function claimsFor(owner: string): string {
  return JSON.stringify({ sub: owner });
}

/// The Neon driver. One HTTP request per transaction, so the wait is network
/// time and almost no CPU is used in the Worker.
export async function neonDb(address: string): Promise<Db> {
  const { neon } = await import("@neondatabase/serverless");
  // A short connect wait: a request that cannot reach the database should say
  // so, not hold the Worker.
  const sql = neon(address, { fetchOptions: { timeout: 10_000 } });
  return {
    async run(owner, queries) {
      const statements = [];
      if (owner !== null) {
        statements.push(
          sql`select set_config('request.jwt.claims', ${claimsFor(owner)}::text, true)`,
        );
      }
      for (const query of queries) {
        statements.push(sql.query(query.text, (query.values ?? []) as never[]));
      }
      try {
        const answers = await sql.transaction(statements);
        // The claims statement is ours, not the caller's: keep its answer out
        // of the list, so both drivers answer one entry per caller statement.
        return (owner !== null ? answers.slice(1) : answers) as unknown as Rows[];
      } catch (error) {
        throw asDbError(error);
      }
    },
  };
}

/// Read a driver error as a DbError, keeping the Postgres code.
export function asDbError(error: unknown): DbError {
  if (error instanceof DbError) {
    return error;
  }
  const shape = error as { message?: string; code?: string; cause?: { code?: string } };
  const code = shape?.code ?? shape?.cause?.code ?? "";
  const message = shape?.message ?? "the database did not answer";
  return new DbError(message, code);
}
