//! The local file: one JSON document, a lock file and a rename per write.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::backend::{Backend, Guard};
use crate::mode::StorageStatus;
use crate::store::migrate;
use crate::{Database, Result, ShelfError, LOCK_STEP, LOCK_WAIT, STALE_LOCK};

impl Guard for Lock {}

#[derive(Debug)]
pub(crate) struct LocalBackend {
    path: PathBuf,
    status: StorageStatus,
}

impl LocalBackend {
    /// Use the file at `path`, and create its folder when it is missing.
    pub(crate) fn open(path: PathBuf) -> Result<Self> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder).map_err(|source| ShelfError::Io {
                path: folder.display().to_string(),
                source,
            })?;
        }
        let backend = Self {
            status: StorageStatus::local(&path),
            path,
        };
        // Read once, so an older file is brought up to the current schema now.
        let _guard = backend.begin()?;
        backend.load()?;
        Ok(backend)
    }

    fn lock(&self) -> Result<Lock> {
        let path = self.path.with_extension("lock");
        let start = SystemTime::now();
        loop {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    let _ = writeln!(file, "{}", std::process::id());
                    return Ok(Lock { path });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    if is_stale(&path) {
                        let _ = fs::remove_file(&path);
                        continue;
                    }
                    let waited = start.elapsed().unwrap_or_default();
                    if waited >= LOCK_WAIT {
                        return Err(ShelfError::Busy);
                    }
                    std::thread::sleep(LOCK_STEP);
                }
                Err(source) => {
                    return Err(ShelfError::Io {
                        path: path.display().to_string(),
                        source,
                    });
                }
            }
        }
    }
}

impl Backend for LocalBackend {
    fn status(&self) -> StorageStatus {
        self.status.clone()
    }

    fn load(&self) -> Result<Database> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let database = Database::default();
                self.save(&database)?;
                return Ok(database);
            }
            Err(source) => {
                return Err(ShelfError::Io {
                    path: self.path.display().to_string(),
                    source,
                });
            }
        };
        let value: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|error| ShelfError::Json {
                path: self.path.display().to_string(),
                message: error.to_string(),
            })?;
        let (value, changed) = migrate(value)?;
        let database: Database =
            serde_json::from_value(value).map_err(|error| ShelfError::Json {
                path: self.path.display().to_string(),
                message: error.to_string(),
            })?;
        if changed {
            self.save(&database)?;
        }
        Ok(database)
    }

    fn save(&self, database: &Database) -> Result<()> {
        let json = serde_json::to_vec_pretty(database).map_err(|error| ShelfError::Json {
            path: self.path.display().to_string(),
            message: error.to_string(),
        })?;
        let temporary = self.path.with_extension("json.tmp");
        {
            let mut file = fs::File::create(&temporary).map_err(|source| ShelfError::Io {
                path: temporary.display().to_string(),
                source,
            })?;
            file.write_all(&json)
                .and_then(|()| file.write_all(b"\n"))
                .and_then(|()| file.sync_all())
                .map_err(|source| ShelfError::Io {
                    path: temporary.display().to_string(),
                    source,
                })?;
        }
        fs::rename(&temporary, &self.path).map_err(|source| ShelfError::Io {
            path: self.path.display().to_string(),
            source,
        })
    }

    fn begin(&self) -> Result<Box<dyn Guard>> {
        Ok(Box::new(self.lock()?))
    }
}

/// A lock older than this was left behind by a crash, so it is ignored.
fn is_stale(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = metadata.modified() else {
        return false;
    };
    modified
        .elapsed()
        .map(|age| age > STALE_LOCK)
        .unwrap_or(false)
}

/// The lock file, removed when it goes out of scope.
pub(crate) struct Lock {
    path: PathBuf,
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

impl std::fmt::Debug for Lock {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Lock")
            .field("path", &self.path)
            .finish()
    }
}
