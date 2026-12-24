//! The account shelf over the Lumcroft service.
//!
//! The desktop window already holds the session token from sign in. It sends
//! that token as a Bearer header to `/v1/shelf`, so the desktop and the browser
//! read and write the same Neon rows under the account. No database password
//! lives on the computer.

use std::time::Duration;

use serde_json::Value;

use crate::backend::{Backend, Guard};
use crate::store::migrate;
use crate::{Database, Result, ShelfError, StorageStatus};

struct RemoteGuard;

impl Guard for RemoteGuard {}

pub(crate) struct RemoteBackend {
    api: String,
    token: String,
    http: reqwest::blocking::Client,
    status: StorageStatus,
}

impl RemoteBackend {
    pub(crate) fn connect(api: &str, token: &str) -> Result<Self> {
        let api = api.trim().trim_end_matches('/').to_string();
        let token = token.trim().to_string();
        if api.is_empty() || token.is_empty() {
            return Err(ShelfError::NotSignedIn);
        }
        let http = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|error| ShelfError::Database {
                message: format!("the shelf service could not be reached: {error}"),
            })?;
        let status = StorageStatus::remote(&api);
        Ok(Self {
            api,
            token,
            http,
            status,
        })
    }

    fn url(&self) -> String {
        format!("{}/v1/shelf", self.api)
    }

    fn unreachable(&self) -> ShelfError {
        ShelfError::Database {
            message: "Lumcroft cannot be reached. Check your connection and try again.".to_string(),
        }
    }

    fn refused(&self, response: reqwest::blocking::Response, fallback: &str) -> ShelfError {
        let status = response.status();
        if status.as_u16() == 401 {
            return ShelfError::Database {
                message: "your sign in has ended; sign in again".to_string(),
            };
        }
        let text = response.text().unwrap_or_default();
        let sentence = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|value| {
                value
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| {
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    fallback.to_string()
                } else {
                    trimmed.chars().take(240).collect()
                }
            });
        ShelfError::Database {
            message: format!("the shelf service answered {}: {sentence}", status.as_u16()),
        }
    }
}

impl Backend for RemoteBackend {
    fn status(&self) -> StorageStatus {
        self.status.clone()
    }

    fn load(&self) -> Result<Database> {
        let response = self
            .http
            .get(self.url())
            .bearer_auth(&self.token)
            .send()
            .map_err(|error| {
                if error.is_timeout() {
                    ShelfError::Database {
                        message: "the shelf service took too long to answer".to_string(),
                    }
                } else {
                    self.unreachable()
                }
            })?;
        if !response.status().is_success() {
            return Err(self.refused(response, "The shelf could not be read."));
        }
        let text = response.text().map_err(|_| self.unreachable())?;
        let value: Value = serde_json::from_str(&text).map_err(|error| ShelfError::Json {
            path: "the shelf service".to_string(),
            message: error.to_string(),
        })?;
        let (value, changed) = migrate(value)?;
        let database: Database =
            serde_json::from_value(value).map_err(|error| ShelfError::Json {
                path: "the shelf service".to_string(),
                message: error.to_string(),
            })?;
        if changed {
            self.save(&database)?;
        }
        Ok(database)
    }

    fn save(&self, database: &Database) -> Result<()> {
        let body = serde_json::to_string(database).map_err(|error| ShelfError::Json {
            path: "the shelf service".to_string(),
            message: error.to_string(),
        })?;
        let response = self
            .http
            .put(self.url())
            .bearer_auth(&self.token)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .map_err(|error| {
                if error.is_timeout() {
                    ShelfError::Database {
                        message: "the shelf service took too long to answer".to_string(),
                    }
                } else {
                    self.unreachable()
                }
            })?;
        if !response.status().is_success() {
            return Err(self.refused(response, "The shelf could not be saved."));
        }
        Ok(())
    }

    fn begin(&self) -> Result<Box<dyn Guard>> {
        Ok(Box::new(RemoteGuard))
    }
}
