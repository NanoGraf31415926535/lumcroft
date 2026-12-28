// Store helpers of the web shell: copies of one work and edition counts.

import type { CatalogBook } from "../types";
import { normalizeWorkText, workIdOf } from "./web-shelf";

/// Copies of the same work in the store index: same normalized title and an
/// author in common.
export function sameStoreWork(
  first: { title: string; authors?: string[] | null },
  second: { title: string; authors?: string[] | null },
): boolean {
  const titleA = normalizeWorkText(first.title);
  const titleB = normalizeWorkText(second.title);
  if (!titleA || titleA !== titleB) {
    return false;
  }
  const authorsA = (first.authors ?? []).map(normalizeWorkText).filter(Boolean);
  const authorsB = (second.authors ?? []).map(normalizeWorkText).filter(Boolean);
  if (authorsA.length === 0 || authorsB.length === 0) {
    return true;
  }
  return authorsA.some((author) =>
    authorsB.some(
      (other) =>
        author === other ||
        author.split(" ").some((part) => part.length > 2 && other.split(" ").includes(part)),
    ),
  );
}

export function storeCopiesOf(
  books: CatalogBook[],
  book: { title: string; authors?: string[] | null },
): number {
  return Math.max(1, books.filter((item) => sameStoreWork(item, book)).length);
}

const editionCache = new Map<string, { languages: number; editions: number }>();

export async function editionsFor(
  title: string,
  author: string | null,
): Promise<{ languages: number; editions: number }> {
  const key = workIdOf(title, author);
  const held = editionCache.get(key);
  if (held) {
    return held;
  }
  try {
    const response = await fetch(
      `/api/v1/editions?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}`,
      { credentials: "include", headers: { accept: "application/json" } },
    );
    if (!response.ok) {
      throw new Error(`The edition service answered ${response.status}.`);
    }
    const body = (await response.json()) as { languages?: unknown; editions?: unknown };
    const answer = {
      languages: typeof body.languages === "number" && body.languages > 0 ? Math.floor(body.languages) : 1,
      editions: typeof body.editions === "number" && body.editions > 0 ? Math.floor(body.editions) : 0,
    };
    editionCache.set(key, answer);
    return answer;
  } catch {
    return { languages: 1, editions: 0 };
  }
}
