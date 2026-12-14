//! The Neon Postgres backend: one shelf for one signed in account.
//!
//! The rows are the tables of `db/migrations`. Every row names its owner, and
//! the row level security policies decide what this connection may read and
//! write. The shelf is built by `pagefold_shelf_document()` and replaced by
//! `pagefold_shelf_replace()`, both inside Postgres, so this side keeps one
//! document in memory and one round trip on the way in and out.
//!
//! The owner is the Clerk user id. The sign in screens come in the next piece;
//! until then `PAGEFOLD_USER_ID` names the account.

use std::future::Future;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use sqlx::postgres::{PgPool, PgPoolOptions, Postgres};
use sqlx::Transaction;

use crate::backend::{Backend, Guard};
use crate::mode::StorageStatus;
use crate::store::migrate;
use crate::{Database, Result, ShelfError};

/// A write that needs no lock, because Postgres writes the shelf in one
/// transaction of its own.
struct NoGuard;

impl Guard for NoGuard {}

/// A Neon Postgres database: the rows of one account.
pub(crate) struct PostgresBackend {
    pool: PgPool,
    runtime: tokio::runtime::Runtime,
    status: StorageStatus,
    owner: String,
}

impl PostgresBackend {
    /// Connect to `url` as the signed in account, and read the shelf once.
    ///
    /// The migrations are not run here: they belong to the deployment, and a
    /// database without them gets a sentence that says so.
    pub(crate) fn connect(url: &str) -> std::result::Result<Arc<dyn Backend>, String> {
        let owner = crate::mode::owner_id().ok_or_else(|| {
            "no account is signed in on this computer, so the shelf file is used".to_string()
        })?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .map_err(|error| format!("cannot start the database runtime: {error}"))?;
        // A Neon address with `-pooler` in the host is a connection pooler, and
        // a pooler cannot keep a named prepared statement for the next request
        // that uses it. Such an address gets unnamed statements only. The
        // direct address keeps the cache.
        let mut options = sqlx::postgres::PgConnectOptions::from_str(url)
            .map_err(|error| format!("the database address cannot be read ({error})"))?;
        if url.contains("-pooler") {
            options = options.statement_cache_capacity(0);
        }
        let pool = runtime
            .block_on(async {
                // One connection. The shelf is one document and every write
                // replaces all of it, so a second connection would only wait
                // its turn. It also keeps the free database plan quiet.
                PgPoolOptions::new()
                    .max_connections(1)
                    .acquire_timeout(Duration::from_secs(8))
                    .connect_with(options)
                    .await
            })
            .map_err(|error| format!("the database did not answer ({error})"))?;
        let backend = Self {
            pool,
            runtime,
            status: StorageStatus::database(url),
            owner,
        };
        // One read at the start, so a missing schema or a refused account shows
        // before the first page is turned.
        backend
            .load()
            .map_err(|error| format!("the database shelf cannot be read: {error}"))?;
        Ok(Arc::new(backend))
    }

    /// Run one database job. A job that starts inside another runtime, as in
    /// the window, gets its own thread.
    fn block_on<T, F>(&self, work: F) -> Result<T>
    where
        T: Send + 'static,
        F: Future<Output = sqlx::Result<T>> + Send + 'static,
    {
        let answer = if tokio::runtime::Handle::try_current().is_ok() {
            let handle = self.runtime.handle().clone();
            std::thread::spawn(move || handle.block_on(work))
                .join()
                .map_err(|_| ShelfError::Database {
                    message: "the database job stopped before it ended".to_string(),
                })
        } else {
            Ok(self.runtime.block_on(work))
        };
        match answer {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(error)) => Err(database_error(error)),
            Err(error) => Err(error),
        }
    }
}

/// Put the signed in account in the transaction, where the policies read it.
///
/// The value is local to the transaction, so a later request cannot inherit it.
async fn claim(tx: &mut Transaction<'_, Postgres>, owner: &str) -> sqlx::Result<()> {
    sqlx::query("select set_config('request.jwt.claims', $1::text, true)")
        .bind(serde_json::json!({ "sub": owner }).to_string())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

impl Backend for PostgresBackend {
    fn status(&self) -> StorageStatus {
        self.status.clone()
    }

    fn load(&self) -> Result<Database> {
        let pool = self.pool.clone();
        let owner = self.owner.clone();
        let document = self.block_on(async move {
            let mut tx = pool.begin().await?;
            claim(&mut tx, &owner).await?;
            let row: (String,) = sqlx::query_as("select pagefold_shelf_document()::text")
                .fetch_one(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(row.0)
        })?;
        let value: serde_json::Value =
            serde_json::from_str(&document).map_err(|error| ShelfError::Json {
                path: "the database".to_string(),
                message: error.to_string(),
            })?;
        let (value, changed) = migrate(value)?;
        let database: Database =
            serde_json::from_value(value).map_err(|error| ShelfError::Json {
                path: "the database".to_string(),
                message: error.to_string(),
            })?;
        if changed {
            self.save(&database)?;
        }
        Ok(database)
    }

    fn save(&self, database: &Database) -> Result<()> {
        let document = serde_json::to_string(database).map_err(|error| ShelfError::Json {
            path: "the database".to_string(),
            message: error.to_string(),
        })?;
        let pool = self.pool.clone();
        let owner = self.owner.clone();
        self.block_on(async move {
            let mut tx = pool.begin().await?;
            claim(&mut tx, &owner).await?;
            sqlx::query("select pagefold_shelf_replace($1::text::jsonb)")
                .bind(&document)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(())
        })
    }

    fn begin(&self) -> Result<Box<dyn Guard>> {
        Ok(Box::new(NoGuard))
    }
}

/// A database refusal, in words a person can read.
fn database_error(error: sqlx::Error) -> ShelfError {
    if let sqlx::Error::Database(ref database) = error {
        match database.code().as_deref() {
            Some("42P01") => return ShelfError::Database {
                message:
                    "the database has no Pagefold tables yet; run the migrations in db/migrations"
                        .to_string(),
            },
            Some("28000") => {
                return ShelfError::Database {
                    message: "no account is signed in".to_string(),
                }
            }
            Some("42501") => {
                return ShelfError::Database {
                    message: "the database refused a row that belongs to another account"
                        .to_string(),
                }
            }
            _ => {}
        }
    }
    ShelfError::Database {
        message: error.to_string(),
    }
}
