#!/bin/sh
# Download the real pages of the extraction corpus again.
#
# The HTML is committed, so the tests never use the network. Run this from
# the repo root when a page must be refreshed or a page is added.
# Each line is a folder under crates/lumcroft-web/tests/corpus and its URL.
# Add one line for a new page and one folder with page.html and expect.json.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
CORPUS="$ROOT/crates/lumcroft-web/tests/corpus"
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

fetch() {
  folder=$1
  url=$2
  mkdir -p "$CORPUS/$folder"
  if curl -sSL --compressed --max-time 60 -A "$UA" -H 'Accept-Language: en-US,en;q=0.9' \
      -o "$CORPUS/$folder/page.html" "$url"; then
    size=$(wc -c < "$CORPUS/$folder/page.html" | tr -d ' ')
    echo "$folder $size bytes $url"
  else
    echo "$folder FAILED $url" >&2
    return 1
  fi
}

fetch 01-news-bbc https://www.bbc.com/news/articles/c6vg2xje8mz2o
fetch 02-news-dw https://www.dw.com/en/ethel-caterham-worlds-oldest-person-dies-at-117/a-80207786
fetch 03-opinion-aljazeera https://www.aljazeera.com/opinions/2026/12/11/us-chip-controls-are-alienating-allies-rather-than-containing-china
fetch 04-analysis-conversation https://theconversation.com/ai-cyberattacks-have-quickly-become-the-norm-how-they-work-and-what-can-be-done-about-them-297585
fetch 05-feature-bbc-future https://www.bbc.com/future/article/20261210-how-lab-made-lightning-is-creating-cleaner-fertiliser-without-fossil-fuels
fetch 06-blog-jvns https://jvns.ca/blog/2024/02/16/popular-git-config-options/
fetch 07-blog-danluu https://danluu.com/cocktail-ideas/
fetch 08-blog-simonwillison https://simonwillison.net/2023/Oct/26/add-a-walrus/
fetch 09-substack-astral https://www.astralcodexten.com/p/among-the-giants
fetch 10-wiki-boilerplate https://en.wikipedia.org/wiki/Boilerplate_text
fetch 11-docs-python https://docs.python.org/3/tutorial/classes.html
fetch 12-docs-mdn https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch
fetch 13-book-rust https://doc.rust-lang.org/book/ch01-01-installation.html
fetch 14-gov-vehicle-tax https://www.gov.uk/vehicle-tax
fetch 15-recipe-recipetineats https://www.recipetineats.com/apple-salad-candied-walnuts-cranberries/
fetch 17-shop-thriftbooks https://www.thriftbooks.com/w/house-of-leaves-by-mark-z-danielewski/251528/
fetch 18-forum-hacker-news https://news.ycombinator.com/item?id=50854703
fetch 19-howto-wikihow https://www.wikihow.com/Make-Banana-Bread
fetch 20-consent-thelocal https://www.thelocal.de/20240702/what-can-get-you-evicted-as-a-tenant-in-germany

# The novel chapter was captured in a real browser, because the site answers a
# plain HTTP client with a challenge page and no text. Open the address in a
# browser, save the page, and copy the HTML into
# crates/lumcroft-web/tests/corpus/21-novel-chapter-novelphoenix/page.html.
# https://novelphoenix.com/novel/shadow-slave/chapter-2081
