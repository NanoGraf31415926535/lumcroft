# The books that the reader tests open

Every file here is a real book from Project Gutenberg, in the United States
public domain. The EPUBs are the files that the store downloads; the JSON and
the text file are the same book as Pagefold reads it, so a test needs no zip.

| File | Book | Source | Downloaded |
| --- | --- | --- | --- |
| `alice.epub`, `alice.json`, `alice.txt`, `alice-text.json` | Alice's Adventures in Wonderland, Lewis Carroll | https://www.gutenberg.org/ebooks/11 (EPUB without images) and https://www.gutenberg.org/cache/epub/11/pg11.txt | 13 December 2026 |
| `the-time-machine.epub`, `the-time-machine.json` | The Time Machine, H. G. Wells | https://www.gutenberg.org/ebooks/35 (EPUB without images) | 13 December 2026 |
| `pride-and-prejudice.epub`, `pride-and-prejudice.json` | Pride and Prejudice, Jane Austen | https://www.gutenberg.org/ebooks/1342 (EPUB without images) | 13 December 2026 |

`alice.epub` holds 18 parts, `the-time-machine.epub` 22 and
`pride-and-prejudice.epub` 79. `alice-text.json` is `alice.txt` as Pagefold
reads it: a plain text file has no chapter names and no headings, so its parts
are named by their page range.
