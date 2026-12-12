//! The Add button gets the book file, not the page that offers it.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

/// A small web server that answers one request with each response in turn.
fn serve(responses: Vec<Vec<u8>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    thread::spawn(move || {
        for response in responses {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut buffer = [0u8; 2048];
            let _ = stream.read(&mut buffer);
            let _ = stream.write_all(&response);
            let _ = stream.flush();
        }
    });
    address
}

/// A full answer with the body of a page or a book.
fn answer(kind: &str, body: &[u8]) -> Vec<u8> {
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let mut response = head.into_bytes();
    response.extend_from_slice(body);
    response
}

const START_PAGE: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head>
<meta http-equiv="refresh" content="0; url=/ebooks/jane-austen/persuasion/downloads/jane-austen_persuasion.epub?download-token=1"/>
<title>Your Download Has Started!</title></head>
<body><p>Your download has started.</p></body></html>"#;

#[test]
fn the_page_before_the_book_is_followed_one_time() {
    let book = b"PK\x03\x04an epub in a test";
    let address = serve(vec![
        answer("application/xhtml+xml", START_PAGE.as_bytes()),
        answer("application/epub+zip", book),
    ]);

    let bytes = pagefold_catalog::download(&format!(
        "{address}/ebooks/jane-austen/persuasion/downloads/persuasion.epub"
    ))
    .unwrap();

    assert_eq!(bytes, book.to_vec());
}

#[test]
fn a_page_without_a_book_says_so() {
    let address = serve(vec![answer(
        "text/html",
        b"<html><body><p>Nothing here.</p></body></html>",
    )]);

    let error = pagefold_catalog::download(&format!("{address}/books/missing.epub")).unwrap_err();

    assert!(
        error.contains("not a book file"),
        "the message must say the page is not a book: {error}"
    );
}
