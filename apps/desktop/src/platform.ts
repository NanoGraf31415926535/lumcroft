// Which shell is running: the Tauri window, or a plain browser.

/// True inside the window, false in a browser.
export const live =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/// True only in the desktop or Mac app. Folder books is hidden in a browser
/// and on an iPhone or Android phone, even in the app shell.
export function desktopFolderBooks(): boolean {
  if (!live) {
    return false;
  }
  if (typeof document === "undefined") {
    return true;
  }
  const platform = document.documentElement.dataset.platform;
  return platform !== "ios" && platform !== "android";
}

/// True when an old browser preview test put sample books in the page.
export const demoMode =
  typeof window !== "undefined" &&
  ("__pagefoldDemoBook" in window ||
    "__pagefoldDemoBooks" in window ||
    "__pagefoldDemoSessions" in window);
