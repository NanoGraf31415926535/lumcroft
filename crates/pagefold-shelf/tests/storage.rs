//! The database shelf, against a real Postgres.
//!
//! Set `DATABASE_URL` to an address that may be written to, such as a fresh
//! Neon database. The three migration files in `db/migrations` run first, so a
//! clean database is enough and no table has to be made by hand.
//!
//! Without `DATABASE_URL` every test here passes at once and prints that it was
//! skipped, so CI needs no database.
//!
//! The tests change `DATABASE_URL` and `PAGEFOLD_USER_ID`, so they take turns
//! and each one cleans up after itself.

use std::sync::Mutex;

use pagefold_shelf::{Book, Settings, Shelf};

/// The tests change the environment, so they take turns. The guard also puts
/// the two names back when the test ends, so one test cannot change the address
/// another test sees.
static ENV: Mutex<()> = Mutex::new(());

struct Env {
    _turn: std::sync::MutexGuard<'static, ()>,
}

impl Drop for Env {
    fn drop(&mut self) {
        std::env::remove_var("DATABASE_URL");
        std::env::remove_var("PAGEFOLD_USER_ID");
    }
}

fn env_guard() -> Env {
    Env {
        _turn: ENV.lock().unwrap_or_else(|error| error.into_inner()),
    }
}

/// A database address, when one is named.
fn database() -> Option<String> {
    let url = std::env::var("DATABASE_URL").ok()?;
    let url = url.trim().to_string();
    if url.is_empty() {
        None
    } else {
        Some(url)
    }
}

/// A Clerk user id that is fresh for this run of the test.
fn owner(name: &str) -> String {
    format!("user_test_{}_{name}", std::process::id())
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime for the test database")
}

/// Apply the migrations. Every statement can run again without harm.
fn prepare(url: &str) {
    runtime().block_on(async {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(2)
            .connect(url)
            .await
            .expect("the test database answers");
        for sql in [
            include_str!("../../../db/migrations/0001_schema.sql"),
            include_str!("../../../db/migrations/0002_rls.sql"),
            include_str!("../../../db/migrations/0003_shelf.sql"),
        ] {
            sqlx::raw_sql(sql)
                .execute(&pool)
                .await
                .expect("the migration runs");
        }
        // PGlite keeps prepared statements for the whole server, so one left
        // behind by this pool would collide with the next one. Neon does not
        // need this line; the test does, to stand in for a fresh database.
        sqlx::raw_sql("deallocate all").execute(&pool).await.ok();
        pool.close().await;
    });
}

/// Sign in as `account` for the rest of this test.
fn sign_in(url: &str, account: &str) {
    std::env::set_var("DATABASE_URL", url);
    std::env::set_var("PAGEFOLD_USER_ID", account);
}

/// Clear the prepared statements of the server.
///
/// PGlite keeps them for the whole server, so a name from one connection can
/// meet the same name on the next one. Neon keeps them for one session, so this
/// is a test helper and never a part of the app. Call it after every shelf is
/// dropped.
fn clear_statements(url: &str) {
    runtime().block_on(async {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(url)
            .await
            .expect("the test database answers");
        sqlx::raw_sql("deallocate all").execute(&pool).await.ok();
        pool.close().await;
    });
}

/// Remove the rows of one test account, so a real database stays clean.
fn forget(url: &str, account: &str) {
    runtime().block_on(async {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(url)
            .await
            .expect("the test database answers");
        let mut tx = pool.begin().await.expect("a transaction");
        sqlx::query("select set_config('request.jwt.claims', $1::text, true)")
            .bind(serde_json::json!({ "sub": account }).to_string())
            .execute(&mut *tx)
            .await
            .expect("the claims of the test account");
        sqlx::query("delete from pagefold_users where id = $1")
            .bind(account)
            .execute(&mut *tx)
            .await
            .expect("the test rows are removed");
        tx.commit().await.expect("the cleanup is kept");
        pool.close().await;
    });
}

/// Try to write a book for another account, and return the refusal.
fn insert_for_another_account(url: &str, signed_in: &str, other: &str) -> sqlx::Error {
    runtime().block_on(async {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(url)
            .await
            .expect("the test database answers");
        let mut tx = pool.begin().await.expect("a transaction");
        sqlx::query("select set_config('request.jwt.claims', $1::text, true)")
            .bind(serde_json::json!({ "sub": signed_in }).to_string())
            .execute(&mut *tx)
            .await
            .expect("the claims of the signed in account");
        let answer = sqlx::query(
            "insert into pagefold_books (user_id, id, title) values ($1, 'stolen', 'x')",
        )
        .bind(other)
        .execute(&mut *tx)
        .await;
        let error = answer.expect_err("the row policy should refuse a row for another account");
        tx.rollback().await.ok();
        pool.close().await;
        error
    })
}

#[test]
fn a_database_keeps_the_same_shelf_as_the_file() {
    let _guard = env_guard();
    let Some(url) = database() else {
        eprintln!("no DATABASE_URL, so the database test is skipped");
        return;
    };
    prepare(&url);
    let account = owner("one");
    sign_in(&url, &account);

    let folder = std::env::temp_dir().join(format!("pagefold-db-keep-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let shelf = Shelf::auto(folder.join("shelf.json")).expect("open the database shelf");
    assert!(
        shelf.is_database(),
        "the shelf should be in the database: {}",
        shelf.storage().sentence()
    );
    assert!(shelf.storage().reason.is_none());

    let book = shelf
        .add_book(Book::new("Database test", "txt", "/db-test.txt"))
        .expect("add a book");
    let read = shelf.book(&book.id).expect("read the book");
    assert_eq!(
        read.map(|book| book.title),
        Some("Database test".to_string())
    );

    shelf
        .set_settings(Settings {
            size: 21.0,
            ..Settings::default()
        })
        .expect("keep the settings");
    assert_eq!(shelf.settings().expect("read the settings").size, 21.0);

    // A second open, as the app does at every start, reads the same rows.
    drop(shelf);
    clear_statements(&url);
    let again = Shelf::auto(folder.join("shelf.json")).expect("open the shelf again");
    assert!(
        again.is_database(),
        "the second open should use the database: {}",
        again.storage().sentence()
    );
    assert_eq!(again.settings().expect("read the settings").size, 21.0);
    assert_eq!(
        again
            .book(&book.id)
            .expect("read the book")
            .map(|b| b.title),
        Some("Database test".to_string())
    );

    // The file is never made: the database is the shelf.
    assert!(
        !folder.join("shelf.json").exists(),
        "the local shelf file should not be written"
    );

    again.remove_book(&book.id).expect("remove the book");
    assert!(again.book(&book.id).expect("read again").is_none());

    drop(again);
    clear_statements(&url);
    forget(&url, &account);
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn one_account_cannot_read_or_write_the_book_of_another() {
    let _guard = env_guard();
    let Some(url) = database() else {
        eprintln!("no DATABASE_URL, so the database test is skipped");
        return;
    };
    prepare(&url);
    let first = owner("first");
    let second = owner("second");
    let folder = std::env::temp_dir().join(format!("pagefold-db-owner-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);

    sign_in(&url, &first);
    let mine = Shelf::auto(folder.join("shelf.json")).expect("open the first shelf");
    let book = mine
        .add_book(Book::new("A book", "epub", "/a.epub"))
        .expect("add a book");
    let id = book.id.clone();
    assert!(mine.is_database());

    sign_in(&url, &second);
    let other = Shelf::auto(folder.join("shelf.json")).expect("open the second shelf");
    assert!(other.is_database());
    assert_eq!(
        other.book(&id).expect("read the book"),
        None,
        "the second account must not read the first account's book"
    );
    assert!(other.books().expect("read the shelf").is_empty());
    assert!(
        !other.remove_book(&id).expect("remove the book"),
        "the second account must not remove the first account's book"
    );

    // The second account may use the same id for its own book. That is a
    // different row, for a different owner.
    let mut own = Book::new("B book", "epub", "/b.epub");
    own.id = id.clone();
    other.add_book(own).expect("add a book with the same id");
    assert_eq!(
        other
            .book(&id)
            .expect("read the book")
            .map(|book| book.title),
        Some("B book".to_string())
    );

    sign_in(&url, &first);
    let again = Shelf::auto(folder.join("shelf.json")).expect("open the first shelf again");
    assert_eq!(
        again
            .book(&id)
            .expect("read the book")
            .map(|book| book.title),
        Some("A book".to_string()),
        "the second account must not change the first account's book"
    );

    // The database refuses the write even when the statement names the owner
    // by hand. This is the row level security policy, not the app.
    let refusal = insert_for_another_account(&url, &first, &second);
    let code = refusal
        .as_database_error()
        .and_then(|error| error.code())
        .map(|code| code.to_string());
    assert_eq!(
        code.as_deref(),
        Some("42501"),
        "the policy should refuse the row: {refusal}"
    );
    assert!(
        refusal
            .to_string()
            .to_lowercase()
            .contains("row-level security"),
        "the refusal should name the policy: {refusal}"
    );

    forget(&url, &first);
    forget(&url, &second);
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_database_that_does_not_answer_keeps_the_file() {
    let _guard = env_guard();
    std::env::set_var("PAGEFOLD_USER_ID", owner("dead"));
    std::env::set_var(
        "DATABASE_URL",
        "postgres://pagefold:wrong@127.0.0.1:1/pagefold?sslmode=disable",
    );
    let folder = std::env::temp_dir().join(format!("pagefold-db-fallback-{}", std::process::id()));
    let shelf = Shelf::auto(folder.join("shelf.json")).expect("open the local shelf");
    assert!(!shelf.is_database());
    let reason = shelf.storage().reason.clone().expect("a reason");
    assert!(!reason.is_empty());
    let book = shelf
        .add_book(Book::new("Fallback test", "txt", "/fallback.txt"))
        .expect("add a book");
    assert!(shelf.book(&book.id).expect("read the book").is_some());
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_database_without_a_signed_in_account_keeps_the_file() {
    let _guard = env_guard();
    let Some(url) = database() else {
        eprintln!("no DATABASE_URL, so the database test is skipped");
        return;
    };
    std::env::set_var("DATABASE_URL", &url);
    std::env::remove_var("PAGEFOLD_USER_ID");
    let folder = std::env::temp_dir().join(format!("pagefold-db-no-owner-{}", std::process::id()));
    let shelf = Shelf::auto(folder.join("shelf.json")).expect("open the local shelf");
    assert!(!shelf.is_database());
    let reason = shelf.storage().reason.clone().expect("a reason");
    assert!(
        reason.contains("signed in"),
        "the reason should name the missing account: {reason}"
    );
    let _ = std::fs::remove_dir_all(&folder);
}
