// Which shell is running: the Tauri window, or a plain browser.

/// True inside the window, false in a browser.
export const live =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/// True when an old browser preview test put sample books in the page.
export const demoMode =
  typeof window !== "undefined" &&
  ("__pagefoldDemoBook" in window ||
    "__pagefoldDemoBooks" in window ||
    "__pagefoldDemoSessions" in window);
