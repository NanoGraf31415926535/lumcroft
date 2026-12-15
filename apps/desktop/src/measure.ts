// The page count of a whole book, away from the reader.
//
// The count is the E1 count: it needs the fonts and a laid out page area, so it
// is measured by a reader that is out of sight, at the size of this window. The
// answer is kept by book and by the type and window it belongs to, so the
// details screen and the reader show the same number.

import { api } from "./api";
import { BookView } from "./reader";
import type { Settings } from "./types";

/// What a count depends on, besides the book.
export function countKey(settings: Settings, width: number, height: number): string {
  return [
    settings.font,
    settings.font_size,
    settings.font_weight,
    settings.line_height,
    settings.text_width,
    settings.page_margin,
    settings.alignment,
    settings.hyphenation ? "hy" : "no-hy",
    settings.indent,
    settings.paragraph_spacing,
    settings.spread ? "spread" : "single",
    width,
    height,
  ].join(":");
}

const counts = new Map<string, number>();

/// The count of this book at this type and window, when it is known.
export function knownPages(path: string, key: string): number | null {
  return counts.get(`${path}\n${key}`) ?? null;
}

/// Keep a count for the details screen and for the next visit.
export function rememberPages(path: string, key: string, pages: number): void {
  if (pages > 0) {
    counts.set(`${path}\n${key}`, pages);
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/// Measure a whole book with a reader that no one sees.
///
/// The answer is `null` when the book cannot be opened or the measure does not
/// settle. The hidden reader is removed in every case.
export async function measurePages(
  path: string,
  key: string,
  settings: Settings,
  compact: boolean,
): Promise<number | null> {
  const known = knownPages(path, key);
  if (known) {
    return known;
  }
  let view: BookView | null = null;
  const host = document.createElement("div");
  host.className = "measure-host";
  host.setAttribute("aria-hidden", "true");
  try {
    const book = await api.openBook(path);
    view = new BookView(
      settings,
      {
        onSettings: () => undefined,
        onLibrary: () => undefined,
        onOpenUrl: () => undefined,
        onRefresh: () => undefined,
        onNext: () => undefined,
        onPaste: async () => "",
        onDetails: () => undefined,
      },
      { compact },
    );
    host.append(view.element);
    document.body.append(host);
    view.open(
      {
        id: path,
        path,
        title: book.document.metadata.title ?? path,
        author: book.document.metadata.author,
        cover: null,
        position: book.position,
        added_at: 0,
        last_opened: 0,
        rating: null,
        collections: [],
        from_folder: false,
        missing: false,
      },
      book.document,
    );
    for (let step = 0; step < 250; step += 1) {
      const count = view.pageCount();
      if (count.final && count.pages > 0) {
        rememberPages(path, key, count.pages);
        return count.pages;
      }
      await pause(60);
    }
    return null;
  } catch {
    return null;
  } finally {
    view?.destroy();
    host.remove();
  }
}
