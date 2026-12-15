// The folder screen's plain words and its empty state, kept apart from the
// page so they can be checked without a window.

import type { FolderScanResult, FolderSkip, FolderState, WatchedFolderView } from "./types";

/// The one plain line for a phone or the web, where no folder is read.
export const FOLDER_UNSUPPORTED_MESSAGE =
  "Folder books are on the Mac or in the app folder.";

/// What the folder page starts with on a device without folders.
export function unsupportedFolderState(): FolderState {
  return {
    supported: false,
    message: FOLDER_UNSUPPORTED_MESSAGE,
    places: [],
    watched: [],
  };
}

/// One line with how many files were added, updated and missing.
export function folderOutcomeLine(
  result: Pick<FolderScanResult, "added" | "updated" | "missing">,
): string {
  return `Scan result: ${result.added} added, ${result.updated} updated, ${result.missing} missing.`;
}

/// One plain line for a file that was left out.
export function folderSkipLine(skip: FolderSkip): string {
  return `Skipped ${skip.name}: ${skip.reason}`;
}

/// The file types and the count of one watched folder.
export function watchedFolderDetail(folder: WatchedFolderView): string {
  const types = folder.file_types.length > 0 ? folder.file_types.join(", ") : "No book files";
  const books = folder.book_count === 1 ? "1 book" : `${folder.book_count} books`;
  const missing =
    folder.missing_count > 0
      ? ` · ${folder.missing_count} missing`
      : "";
  return `${types} · ${books}${missing}`;
}

/// Read the folder state from Rust, or the plain unsupported state in a
/// browser. A page never throws because a device has no folders.
export async function readFolderState(
  reader: () => Promise<FolderState>,
): Promise<FolderState> {
  const state = await reader();
  if (!state || typeof state.supported !== "boolean") {
    return unsupportedFolderState();
  }
  return {
    supported: state.supported,
    message: state.supported ? state.message : state.message || FOLDER_UNSUPPORTED_MESSAGE,
    places: Array.isArray(state.places) ? state.places : [],
    watched: Array.isArray(state.watched) ? state.watched : [],
  };
}
