// Hold the page hidden until its stylesheets are ready, then paint it in one
// step. Each web page starts with `class="is-booting"` on <html> and an inline
// style that hides the body; this removes the class after the first content
// is in place and every stylesheet has loaded.
//
// A page can hold again after an early paint: when the account answer swaps
// the landing page for the app shell, `holdPage` hides the page at once and
// `revealPage` waits for the stylesheets the shell adds before it shows.

function sheetReady(link: HTMLLinkElement): Promise<void> {
  if (link.sheet) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) {
        return;
      }
      settled = true;
      link.removeEventListener("load", done);
      link.removeEventListener("error", done);
      resolve();
    };
    link.addEventListener("load", done);
    link.addEventListener("error", done);
    if (link.sheet) {
      done();
    }
  });
}

function stylesheets(): HTMLLinkElement[] {
  return Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
}

function fontsReady(): Promise<unknown> {
  return document.fonts ? document.fonts.ready.catch(() => undefined) : Promise.resolve();
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

// Each hold or reveal carries a number. A later hold cancels a reveal that is
// still waiting, so an early page never lifts the mask over a newer one.
let hold = 0;

/// Hide the page content again until the next `revealPage` finds its styles
/// ready. Use this before changing to content that brings its own stylesheets.
export function holdPage(): void {
  hold += 1;
  document.documentElement?.classList.add("is-booting");
}

// Reveal waits for every stylesheet that is in the page, and for any
// stylesheet that arrives while the fonts and the next frame are pending.
export function revealPage(): void {
  const root = document.documentElement;
  if (!root || !root.classList.contains("is-booting")) {
    return;
  }
  const ticket = hold;
  const settled = new WeakSet<HTMLLinkElement>();
  const run = async (): Promise<void> => {
    for (;;) {
      const pending = stylesheets().filter((link) => !settled.has(link));
      if (pending.length > 0) {
        for (const link of pending) {
          settled.add(link);
        }
        await Promise.all(pending.map(sheetReady));
        if (ticket !== hold) {
          return;
        }
        continue;
      }
      await fontsReady();
      if (ticket !== hold) {
        return;
      }
      await nextFrame();
      if (ticket !== hold) {
        return;
      }
      // A dynamic import can add a stylesheet while the fonts or the frame
      // are pending. Keep the page hidden until that sheet is ready too.
      if (stylesheets().every((link) => settled.has(link))) {
        break;
      }
    }
    if (ticket === hold && root.classList.contains("is-booting")) {
      root.classList.remove("is-booting");
    }
  };
  void run();
}
