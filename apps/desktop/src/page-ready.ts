// Hold the page hidden until its stylesheets are ready, then paint it in one
// step. Each web page starts with `class="is-booting"` on <html> and an inline
// style that hides the body; this removes the class after the first content
// is in place and every stylesheet has loaded.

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

// Reveal runs once per page load. Later calls change nothing.
let revealed = false;

export function revealPage(): void {
  if (revealed) {
    return;
  }
  revealed = true;
  const root = document.documentElement;
  if (!root || !root.classList.contains("is-booting")) {
    return;
  }
  const links = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  );
  const fonts = (): Promise<unknown> =>
    document.fonts ? document.fonts.ready.catch(() => undefined) : Promise.resolve();
  void Promise.all(links.map(sheetReady))
    .then(fonts)
    .then(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        }),
    )
    .then(() => {
      root.classList.remove("is-booting");
    });
}
