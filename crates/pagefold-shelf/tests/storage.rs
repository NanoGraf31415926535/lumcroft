//! The database shelf, against a real Postgres.
//!
//! Set `DATABASE_URL` to an address that may be written to, such as a fresh
//! Neon database. The three migration files in `db/migrations` run first, so a
//! clean database is enough and no table has to be made by hand.
//!
//! The tests about a missing account, a missing address and an old shelf file
//! run with or without a database. The database tests skip and print that they
//! were skipped, so CI needs no database.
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
fn a_database_that_does_not_answer_says_so() {
    let _guard = env_guard();
    std::env::set_var("PAGEFOLD_USER_ID", owner("dead"));
    std::env::set_var(
        "DATABASE_URL",
        "postgres://pagefold:wrong@127.0.0.1:1/pagefold?sslmode=disable",
    );
    let folder = std::env::temp_dir().join(format!("pagefold-db-no-answer-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let error = Shelf::auto(folder.join("shelf.json"))
        .expect_err("a database that does not answer has no shelf");
    assert!(
        matches!(error, pagefold_shelf::ShelfError::Database { .. }),
        "the error should be about the database: {error}"
    );
    assert!(
        !folder.join("shelf.json").exists(),
        "the local shelf file must not be made when the database is down"
    );
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn no_account_means_no_shelf() {
    let _guard = env_guard();
    std::env::set_var("DATABASE_URL", "postgres://user:pass@example.neon.tech/x");
    std::env::remove_var("PAGEFOLD_USER_ID");
    if pagefold_shelf::owner_id().is_some() {
        // A .env file in this checkout names an account, and that wins over
        // the environment. Nothing to prove here.
        eprintln!("a .env file names an account, so the test is skipped");
        return;
    }
    let folder = std::env::temp_dir().join(format!("pagefold-db-no-owner-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let error = Shelf::auto(folder.join("shelf.json")).expect_err("no account means no shelf");
    assert!(
        matches!(error, pagefold_shelf::ShelfError::NotSignedIn),
        "the error should ask for a sign in: {error}"
    );
    assert!(error.to_string().contains("sign in"), "{error}");
    assert!(
        !folder.join("shelf.json").exists(),
        "the local shelf file must not be made without an account"
    );
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn no_database_address_means_no_shelf() {
    let _guard = env_guard();
    std::env::set_var("PAGEFOLD_USER_ID", owner("no-url"));
    std::env::remove_var("DATABASE_URL");
    if pagefold_shelf::database_url().is_some() {
        // A .env file in this checkout names a database address.
        eprintln!("a .env file names a database address, so the test is skipped");
        return;
    }
    let folder = std::env::temp_dir().join(format!("pagefold-db-no-url-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let error = Shelf::auto(folder.join("shelf.json")).expect_err("no address means no shelf");
    assert!(
        matches!(error, pagefold_shelf::ShelfError::NoDatabase),
        "the error should name the missing address: {error}"
    );
    assert!(error.to_string().contains("DATABASE_URL"), "{error}");
    assert!(
        !folder.join("shelf.json").exists(),
        "the local shelf file must not be made without an address"
    );
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn an_old_shelf_file_can_be_counted_and_read() {
    let _guard = env_guard();
    let folder = std::env::temp_dir().join(format!("pagefold-import-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).expect("a folder");
    let path = folder.join("shelf.json");
    let before = r#"{"schema_version":3,"books":[
        {"id":"b1","title":"One","format":"txt","location":"/one.txt"},
        {"id":"b2","title":"Two","format":"epub","location":"/two.epub"},
        {"id":"b3","title":"Three","format":"md","location":"/three.md"}
    ],"settings":{"size":20}}"#;
    std::fs::write(&path, before).expect("an old shelf file");

    assert_eq!(pagefold_shelf::local_book_count(&path).expect("a count"), 3);
    let text = pagefold_shelf::read_local_document(&path)
        .expect("the old shelf")
        .expect("some JSON");
    let value: serde_json::Value = serde_json::from_str(&text).expect("JSON");
    assert_eq!(value["books"].as_array().map(Vec::len), Some(3));
    // The file is the backup, so reading it changes nothing.
    assert_eq!(
        std::fs::read_to_string(&path).expect("the file"),
        before,
        "the old file must stay as it was"
    );
    let _ = std::fs::remove_dir_all(&folder);
}
