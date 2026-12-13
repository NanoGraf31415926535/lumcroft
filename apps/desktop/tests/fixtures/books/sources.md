# The books that the reader tests open

The four EPUBs are real books from Project Gutenberg, in the United States
public domain. They are the files that the store downloads. The JSON and the
text file are the same book as Pagefold reads it, so a test needs no zip.

The empty wrapper book and the serial JSON are made for the tests. They are
not real books. They copy the shapes that real exports leave in a book: nested
wrappers with no words, a chapter with no text of its own, and chapter names
that are numbers.

| File | Book | Source | Downloaded |
| --- | --- | --- | --- |
| `alice.epub`, `alice.json`, `alice.txt`, `alice-text.json` | Alice's Adventures in Wonderland, Lewis Carroll | https://www.gutenberg.org/ebooks/11 (EPUB without images) and https://www.gutenberg.org/cache/epub/11/pg11.txt | 13 December 2026 |
| `the-time-machine.epub`, `the-time-machine.json` | The Time Machine, H. G. Wells | https://www.gutenberg.org/ebooks/35 (EPUB without images) | 13 December 2026 |
| `pride-and-prejudice.epub`, `pride-and-prejudice.json` | Pride and Prejudice, Jane Austen | https://www.gutenberg.org/ebooks/1342 (EPUB without images) | 13 December 2026 |
| `frankenstein.epub`, `frankenstein.json` | Frankenstein; or, The modern Prometheus, Mary Wollstonecraft Shelley | https://www.gutenberg.org/ebooks/84 (EPUB without images) | 13 December 2026 |
| `empty-wrapper.epub`, `empty-wrapper.json` | Empty Wrapper | Made for the reader tests: the nested empty wrappers of a Novel Phoenix export around a short chapter | 13 December 2026 |
| `serial-empty.json` | Serial with empty parts | Made for the reader tests: chapter names that are numbers, two chapters with no text, three short chapters in a row | 13 December 2026 |

`alice.epub` holds 18 parts, `the-time-machine.epub` 22,
`pride-and-prejudice.epub` 79 and `frankenstein.epub` 35. `alice-text.json` is
`alice.txt` as Pagefold reads it: a plain text file has no chapter names and no
headings, so its parts are named by their page range.
