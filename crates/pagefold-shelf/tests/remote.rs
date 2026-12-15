// The desktop shelf over the service routes: it reads and writes `/v1/shelf`
// with the Bearer token and keeps the same document shape as the browser.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;

use pagefold_shelf::{Book, Shelf, StorageMode};

fn read_request(stream: &mut std::net::TcpStream) -> String {
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        let read = stream.read(&mut buffer).expect("read request");
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&buffer[..read]);
        if let Some(at) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&bytes[..at]).to_string();
            let length = head
                .lines()
                .find_map(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse::<usize>().unwrap_or(0))
                })
                .unwrap_or(0);
            while bytes.len() < at + 4 + length {
                let read = stream.read(&mut buffer).expect("read body");
                if read == 0 {
                    break;
                }
                bytes.extend_from_slice(&buffer[..read]);
            }
            break;
        }
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn answer(stream: &mut std::net::TcpStream, body: &str) {
    let reply = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    stream.write_all(reply.as_bytes()).expect("write response");
}

#[test]
fn the_desktop_shelf_reads_and_writes_the_account_route_with_its_token() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind a test server");
    let address = listener.local_addr().expect("test address");
    let (sent, received) = mpsc::channel();

    let server = thread::spawn(move || {
        let empty = r#"{"schema_version":3,"books":[],"collections":[],"positions":[],"highlights":[],"notes":[],"bookmarks":[],"ratings":[],"saved_pages":[],"sessions":[]}"#;

        let (mut stream, _) = listener.accept().expect("GET connection");
        let get = read_request(&mut stream);
        assert!(get.starts_with("GET /v1/shelf HTTP/1.1"), "{get}");
        assert!(
            get.to_ascii_lowercase()
                .contains("authorization: bearer token-abc"),
            "missing bearer token in: {get}"
        );
        answer(&mut stream, empty);

        let (mut stream, _) = listener.accept().expect("PUT connection");
        let put = read_request(&mut stream);
        assert!(put.starts_with("PUT /v1/shelf HTTP/1.1"), "{put}");
        assert!(
            put.to_ascii_lowercase()
                .contains("authorization: bearer token-abc"),
            "missing bearer token in: {put}"
        );
        let (head, body) = put.split_once("\r\n\r\n").expect("PUT body");
        assert!(
            head.to_ascii_lowercase()
                .contains("content-type: application/json"),
            "missing JSON type in: {head}"
        );
        sent.send(body.to_string()).expect("send PUT body");
        answer(&mut stream, r#"{"saved":true}"#);
    });

    let path = std::env::temp_dir().join(format!("pagefold-remote-{}.json", std::process::id()));
    let shelf = Shelf::remote(&format!("http://{address}"), "token-abc", &path)
        .expect("open the remote shelf");
    assert_eq!(shelf.storage().mode, StorageMode::Database);
    assert!(shelf.storage().sentence().contains("Neon database"));

    let book = Book::new("A Book From The Mac", "epub", "/Users/reader/mac.epub");
    shelf
        .add_book(book)
        .expect("save one book through the route");
    let body = received.recv().expect("the PUT body");
    server.join().expect("server thread");
    let value: serde_json::Value = serde_json::from_str(&body).expect("JSON body");
    assert_eq!(value["books"][0]["title"], "A Book From The Mac");
    assert_eq!(value["books"][0]["location"], "/Users/reader/mac.epub");
    let _ = std::fs::remove_file(path);
}
