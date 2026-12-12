//! The Neon Postgres backend: the same shelf as the file, in one row.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use crate::backend::{Backend, Guard};
use crate::mode::StorageStatus;
use crate::store::migrate;
use crate::{Database, Result, ShelfError};

/// A write that needs no lock, because the database row is written in one go.
struct NoGuard;

impl Guard for NoGuard {}

/// A Neon Postgres database: one row holds the same shelf as the file.
pub(crate) struct PostgresBackend {
    pool: sqlx::PgPool,
    runtime: tokio::runtime::Runtime,
    status: StorageStatus,
}

/// The tables of the database. They are made on the first connect.
const TABLES: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS pagefold_schema (
        id integer PRIMARY KEY,
        version integer NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
     )",
    "CREATE TABLE IF NOT EXISTS pagefold_shelf (
        id text PRIMARY KEY,
        data jsonb NOT NULL,
        version integer NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
     )",
];

impl PostgresBackend {
    /// Connect to `url`, make the tables, and read the shelf once.
    pub(crate) fn connect(url: &str) -> std::result::Result<Arc<dyn Backend>, String> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .map_err(|error| format!("cannot start the database runtime: {error}"))?;
        let pool = runtime
            .block_on(async {
                sqlx::postgres::PgPoolOptions::new()
                    .max_connections(4)
                    .acquire_timeout(Duration::from_secs(4))
                    .connect(url)
                    .await
            })
            .map_err(|error| format!("the database did not answer ({error})"))?;
        let backend = Self {
            pool,
            runtime,
            status: StorageStatus::database(url),
        };
        backend.make_tables()?;
        let backend: Arc<dyn Backend> = Arc::new(backend);
        backend
            .load()
            .map_err(|error| format!("the database shelf cannot be read: {error}"))?;
        Ok(backend)
    }

    fn make_tables(&self) -> std::result::Result<(), String> {
        let pool = self.pool.clone();
        self.block_on(async move {
            for statement in TABLES {
                sqlx::query(statement).execute(&pool).await?;
            }
            sqlx::query(
                "INSERT INTO pagefold_schema (id, version) VALUES (1, $1)
                 ON CONFLICT (id) DO NOTHING",
            )
            .bind(crate::SCHEMA_VERSION as i32)
            .execute(&pool)
            .await?;
            Ok::<(), sqlx::Error>(())
        })?
        .map_err(|error| error.to_string())
    }

    /// Say which schema version the database holds.
    fn keep_version(&self) -> std::result::Result<(), String> {
        let pool = self.pool.clone();
        self.block_on(async move {
            sqlx::query(
                "INSERT INTO pagefold_schema (id, version) VALUES (1, $1)
                 ON CONFLICT (id) DO UPDATE SET version = GREATEST(pagefold_schema.version, $1),
                 updated_at = now()",
            )
            .bind(crate::SCHEMA_VERSION as i32)
            .execute(&pool)
            .await
        })?
        .map_err(|error| error.to_string())?;
        Ok(())
    }

    /// Run one database job. A job that starts inside another runtime, as in
    /// the window, gets its own thread.
    fn block_on<T: Send + 'static>(
        &self,
        work: impl Future<Output = T> + Send + 'static,
    ) -> std::result::Result<T, String> {
        if tokio::runtime::Handle::try_current().is_ok() {
            let handle = self.runtime.handle().clone();
            std::thread::spawn(move || handle.block_on(work))
                .join()
                .map_err(|_| "the database job stopped before it ended".to_string())
        } else {
            Ok(self.runtime.block_on(work))
        }
    }
}

impl Backend for PostgresBackend {
    fn status(&self) -> StorageStatus {
        self.status.clone()
    }

    fn load(&self) -> Result<Database> {
        let pool = self.pool.clone();
        let row = self
            .block_on(async move {
                sqlx::query_as::<_, (serde_json::Value, i32)>(
                    "SELECT data, version FROM pagefold_shelf WHERE id = 'shelf'",
                )
                .fetch_optional(&pool)
                .await
            })
            .map_err(|message| ShelfError::Database { message })?
            .map_err(|error| ShelfError::Database {
                message: error.to_string(),
            })?;
        let Some((value, held)) = row else {
            let database = Database::default();
            self.save(&database)?;
            self.keep_version()
                .map_err(|message| ShelfError::Database { message })?;
            return Ok(database);
        };
        if held as u32 > crate::SCHEMA_VERSION {
            return Err(ShelfError::TooNew { found: held as u32 });
        }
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
        let data = serde_json::to_value(database).map_err(|error| ShelfError::Json {
            path: "the database".to_string(),
            message: error.to_string(),
        })?;
        let version = database.schema_version as i32;
        let pool = self.pool.clone();
        self.block_on(async move {
            sqlx::query(
                "INSERT INTO pagefold_shelf (id, data, version) VALUES ('shelf', $1, $2)
                 ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data,
                 version = EXCLUDED.version, updated_at = now()",
            )
            .bind(&data)
            .bind(version)
            .execute(&pool)
            .await
        })
        .map_err(|message| ShelfError::Database { message })?
        .map_err(|error| ShelfError::Database {
            message: error.to_string(),
        })?;
        Ok(())
    }

    fn begin(&self) -> Result<Box<dyn Guard>> {
        Ok(Box::new(NoGuard))
    }
}
