// Every call into the Rust side lives here.

import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import type { Document, LibraryEntry, PhoneFile, ReadingPosition, Settings } from "./types";

export interface OpenedBook {
  path: string;
  document: Document;
  position: ReadingPosition;
}

/// Every ending that `pagefold-cli formats` prints, except the ones Pagefold
/// refuses on purpose: doc, xls, ppt and cbr. A test in
/// `crates/pagefold-cli/tests/app_lists.rs` keeps this list in step.
export const OPENABLE_EXTENSIONS = [
  "txt",
  "text",
  "log",
  "out",
  "err",
  "md",
  "markdown",
  "mdown",
  "mkd",
  "html",
  "htm",
  "xhtml",
  "epub",
  "docx",
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tif",
  "tiff",
  "svg",
  "avif",
  "mobi",
  "prc",
  "azw3",
  "azw",
  "fb2",
  "rtf",
  "odt",
  "ott",
  "ods",
  "ots",
  "cbz",
  "csv",
  "tsv",
  "xlsx",
  "xlsm",
  "json",
  "yaml",
  "yml",
  "pptx",
  "srt",
  "vtt",
  "lrc",
];

export const api = {
  openBook: (path: string) => invoke<OpenedBook>("open_book", { path }),
  openWeb: (url: string) => invoke<OpenedBook>("open_web", { url }),
  refreshWeb: (url: string) => invoke<OpenedBook>("refresh_web", { url }),
  readClipboard: () => invoke<string>("read_clipboard"),
  platform: () => invoke<string>("app_platform"),
  phoneFiles: () => invoke<PhoneFile[]>("phone_files"),
  recentBooks: () => invoke<LibraryEntry[]>("recent_books"),
  removeBook: (path: string) => invoke<LibraryEntry[]>("remove_book", { path }),
  clearLibrary: () => invoke<LibraryEntry[]>("clear_library"),
  loadSettings: () => invoke<Settings>("load_settings"),
  saveSettings: (settings: Settings) =>
    invoke<Settings>("save_settings", { settings }),
  savePosition: (path: string, position: ReadingPosition) =>
    invoke<LibraryEntry[]>("save_position", { path, position }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  async pickFile(): Promise<string | null> {
    const picked = await openDialog({
      multiple: false,
      directory: false,
      title: "Open a book",
      filters: [{ name: "Books and documents", extensions: OPENABLE_EXTENSIONS }],
    });
    if (typeof picked === "string") {
      return picked;
    }
    return null;
  },
};

export function errorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong.";
}
