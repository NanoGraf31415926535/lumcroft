// Folder books: watch ordinary folders on this computer.
//
// The picker is the app's own folder list. No system folder dialog is used:
// the shortcut row starts at Home, Books, Downloads and the cloud folders
// that exist on this Mac, and the list walks into subfolders. The scan runs
// away from the window, so the page stays usable while a large folder is read.

import { api, errorMessage } from "../api";
import {
  folderOutcomeLine,
  folderSkipLine,
  readFolderState,
  watchedFolderDetail,
} from "../folder-watch";
import { icon, ICON_SIZE } from "../icons";
import type {
  FolderBrowse,
  FolderPlace,
  FolderScanResult,
  FolderSkip,
  FolderState,
} from "../types";
import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";

const DEPTH_LINE =
  "Lumcroft reads up to 4 subfolders deep, adds the books to your shelf and never moves or changes your files.";

/** The folder books screen. */
export function foldersPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page folders-page");
  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const titleRow = element("div", "title-row");
  titleRow.append(icon("library", { size: ICON_SIZE.header, className: "page-icon" }));
  titleRow.append(element("h1", "greeting", "Folder books"));
  const subtitle = element("p", "subtle", DEPTH_LINE);
  words.append(titleRow, subtitle);
  const headActions = element("div", "pill-row");
  head.append(words, headActions);
  page.append(head);

  const body = element("div", "folders-body");
  page.append(body);

  let data: FolderState | null = null;
  let picker: FolderBrowse | null = null;
  let busy = false;
  let busyLabel = "";
  let outcome: string | null = state.folderOutcome;
  let skipped: FolderSkip[] = [];
  let error: string | null = null;

  const setOutcome = (result: FolderScanResult) => {
    outcome = folderOutcomeLine(result);
    skipped = result.skipped;
    handlers.foldersChanged(result.books, outcome);
    if (data) {
      data = { ...data, watched: result.watched };
    }
  };

  const load = async () => {
    busy = true;
    busyLabel = "Reading folders.";
    paint();
    try {
      data = await readFolderState(() => api.folders());
      outcome = outcome ?? state.folderOutcome;
    } catch (problem) {
      error = errorMessage(problem);
    }
    busy = false;
    busyLabel = "";
    paint();
  };

  const openPicker = async () => {
    busy = true;
    busyLabel = "Reading folders.";
    error = null;
    paint();
    try {
      picker = await api.browseFolder(null);
    } catch (problem) {
      error = errorMessage(problem);
    }
    busy = false;
    busyLabel = "";
    paint();
  };

  const browse = async (path?: string | null) => {
    busy = true;
    busyLabel = "Reading folders.";
    error = null;
    paint();
    try {
      picker = await api.browseFolder(path ?? null);
    } catch (problem) {
      error = errorMessage(problem);
    }
    busy = false;
    busyLabel = "";
    paint();
  };

  const add = async (path: string) => {
    busy = true;
    busyLabel = "Reading the folder. This can take a moment for many books.";
    error = null;
    outcome = null;
    skipped = [];
    paint();
    try {
      const result = await api.addFolder(path);
      picker = null;
      setOutcome(result);
    } catch (problem) {
      error = errorMessage(problem);
    }
    busy = false;
    busyLabel = "";
    paint();
  };

  const refresh = async () => {
    busy = true;
    busyLabel = "Refreshing folder books.";
    error = null;
    paint();
    try {
      const result = await api.refreshFolders();
      setOutcome(result);
    } catch (problem) {
      error = errorMessage(problem);
    }
    busy = false;
    busyLabel = "";
    paint();
  };

  const remove = async (path: string) => {
    busy = true;
    busyLabel = "Removing the folder.";
    error = null;
    paint();
    try {
      const result = await api.removeFolder(path);
      setOutcome(result);
      skipped = [];
    } catch (problem) {
      error = errorMessage(problem);
    }
    busy = false;
    busyLabel = "";
    paint();
  };

  const placeButton = (place: FolderPlace, className: string, action: () => void) => {
    const button = element("button", className);
    button.type = "button";
    button.dataset.path = place.path;
    button.append(element("span", "folder-row-name", place.name));
    const pathText = element("span", "folder-row-path", place.path);
    button.append(pathText);
    button.addEventListener("click", action);
    return button;
  };

  const paintPicker = () => {
    const current = picker;
    if (!current) {
      return;
    }
    const panel = element("section", "folder-picker");
    const pickerHead = element("div", "section-head");
    pickerHead.append(element("h2", "section-title", "Choose a folder"));
    const cancel = element("button", "button", "Cancel");
    cancel.type = "button";
    cancel.disabled = busy;
    cancel.addEventListener("click", () => {
      picker = null;
      error = null;
      paint();
    });
    pickerHead.append(cancel);
    panel.append(pickerHead);

    if (data && data.places.length > 0) {
      const places = element("div", "chips folder-places");
      for (const place of data.places) {
        const chip = element("button", "chip", place.name);
        chip.type = "button";
        chip.dataset.path = place.path;
        chip.disabled = busy;
        chip.addEventListener("click", () => void browse(place.path));
        places.append(chip);
      }
      panel.append(places);
    }

    const pathRow = element("div", "folder-picker-path");
    const where = element("p", "folder-path", current.path);
    pathRow.append(where);
    if (current.parent) {
      const up = element("button", "button", "Up one folder");
      up.type = "button";
      up.disabled = busy;
      up.addEventListener("click", () => void browse(current.parent));
      pathRow.append(up);
    }
    panel.append(pathRow);

    const list = element("div", "folder-list");
    if (current.folders.length === 0) {
      list.append(element("p", "folder-list-empty", "No subfolders here."));
    } else {
      for (const folder of current.folders) {
        list.append(
          placeButton(folder, "folder-row", () => {
            void browse(folder.path);
          }),
        );
      }
    }
    panel.append(list);

    const footer = element("div", "folder-picker-foot");
    const use = element("button", "button primary");
    use.type = "button";
    use.disabled = busy;
    use.append(icon("plus", { size: ICON_SIZE.inline }));
    use.append(document.createTextNode("Use this folder"));
    use.addEventListener("click", () => void add(current.path));
    footer.append(use);
    if (busy && busyLabel) {
      footer.append(element("p", "folder-busy", busyLabel));
    }
    panel.append(footer);
    body.append(panel);
  };

  const paintWatched = () => {
    if (!data) {
      return;
    }
    if (data.watched.length === 0) {
      const empty = element("div", "empty-state is-inline");
      empty.append(
        element("h2", undefined, "No folder yet"),
        element(
          "p",
          undefined,
          "Add Books, Downloads, or a folder inside iCloud Drive, Dropbox, OneDrive or Google Drive. The files stay where they are.",
        ),
      );
      const row = element("div", "pill-row");
      const addButton = element("button", "button primary");
      addButton.type = "button";
      addButton.disabled = busy;
      addButton.append(icon("plus", { size: ICON_SIZE.inline }));
      addButton.append(document.createTextNode("Add a folder"));
      addButton.addEventListener("click", () => void openPicker());
      row.append(addButton);
      empty.append(row);
      body.append(empty);
      return;
    }
    for (const folder of data.watched) {
      const card = element("section", "folder-card");
      const info = element("div", "folder-card-info");
      info.append(element("p", "folder-path", folder.path));
      info.append(element("p", "folder-meta", watchedFolderDetail(folder)));
      const actions = element("div", "folder-card-actions");
      const refreshButton = element("button", "button");
      refreshButton.type = "button";
      refreshButton.disabled = busy;
      refreshButton.append(icon("refresh", { size: ICON_SIZE.inline }));
      refreshButton.append(document.createTextNode("Refresh"));
      refreshButton.addEventListener("click", () => void refresh());
      const removeButton = element("button", "button button-danger");
      removeButton.type = "button";
      removeButton.disabled = busy;
      removeButton.textContent = "Remove";
      removeButton.title = "Remove this folder and its books from the shelf. The files stay where they are.";
      removeButton.addEventListener("click", () => void remove(folder.path));
      actions.append(refreshButton, removeButton);
      card.append(info, actions);
      body.append(card);
    }
  };

  const paint = () => {
    body.replaceChildren();
    headActions.replaceChildren();

    if (outcome) {
      const line = element("p", "folder-outcome", outcome);
      line.setAttribute("role", "status");
      body.append(line);
    }
    if (error) {
      body.append(element("p", "page-notice", error));
    }
    if (busy && busyLabel && !picker) {
      body.append(element("p", "folder-busy", busyLabel));
    }
    if (!data) {
      if (!error) {
        body.append(element("p", "folder-busy", "Reading folders."));
      }
      return;
    }
    if (!data.supported) {
      // Phone and web: one plain line and nothing else to break.
      page.classList.add("is-unsupported");
      subtitle.hidden = true;
      body.append(element("p", "folder-unsupported", data.message));
      return;
    }
    subtitle.hidden = false;
    if (picker) {
      paintPicker();
      return;
    }
    const addButton = element("button", "button primary");
    addButton.type = "button";
    addButton.disabled = busy;
    addButton.append(icon("plus", { size: ICON_SIZE.inline }));
    addButton.append(document.createTextNode("Add a folder"));
    addButton.addEventListener("click", () => void openPicker());
    headActions.append(addButton);
    paintWatched();
    if (skipped.length > 0) {
      const list = element("div", "folder-skips");
      list.setAttribute("role", "status");
      for (const item of skipped) {
        list.append(element("p", "folder-skip", folderSkipLine(item)));
      }
      body.append(list);
    }
  };

  void load();
  return page;
}
