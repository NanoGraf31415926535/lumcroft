// The demo on the landing page: the reader itself, at a small scale.
//
// Two pages of a real book, a real page turn, a real theme switch and a real
// font size. Every control changes what is painted, and nothing here is a
// picture of the reader. A phone shows one page; a wide screen shows the
// spread, like the reader does.

import { themeByName, themeVariables } from "../theme";
import { DEMO_BOOK } from "./demo-text";

/// The looks the demo offers. All three are themes of the product.
const DEMO_THEMES: { name: string; label: string }[] = [
  { name: "paper", label: "Paper" },
  { name: "sepia", label: "Sepia" },
  { name: "ink", label: "Ink" },
];

/// The three text sizes, in pixels of the demo page.
const DEMO_SIZES = [16, 18, 21];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function textButton(label: string, aria: string): HTMLButtonElement {
  const node = el("button", "demo-button", label);
  node.type = "button";
  node.setAttribute("aria-label", aria);
  return node;
}

/// The demo: one book, two pages, three controls.
export function readerDemo(): HTMLElement {
  const demo = el("div", "demo");
  const book = DEMO_BOOK;
  const pages = book.pages;
  const wide = window.matchMedia("(min-width: 760px)");

  let first = 0;
  let themeIndex = 0;
  let sizeIndex = 1;

  const bar = el("div", "demo-bar");
  const heading = el("div", "demo-heading");
  heading.append(
    el("p", "demo-book", book.title),
    el("p", "demo-chapter", book.chapter),
  );

  const controls = el("div", "demo-controls");
  const themeButton = textButton(`Theme: ${DEMO_THEMES[0]?.label ?? "Paper"}`, "Change the theme of the demo");
  const smaller = textButton("A−", "Smaller text in the demo");
  const bigger = textButton("A+", "Bigger text in the demo");
  for (const button of [themeButton, smaller, bigger]) {
    button.classList.add("demo-control");
    controls.append(button);
  }
  bar.append(heading, controls);

  const spread = el("div", "demo-spread");
  const left = el("article", "demo-page");
  const right = el("article", "demo-page");
  left.setAttribute("aria-label", "Left page of the demo");
  right.setAttribute("aria-label", "Right page of the demo");
  const spreadWrap = el("div", "demo-fold");
  spreadWrap.append(spread);
  spread.append(left, right);

  const foot = el("div", "demo-foot");
  const previous = textButton("Previous", "Previous page");
  previous.classList.add("demo-turn");
  const count = el("p", "demo-count");
  count.setAttribute("aria-live", "polite");
  const next = textButton("Next", "Next page");
  next.classList.add("demo-turn");
  foot.append(previous, count, next);

  const note = el("p", "demo-note");
  note.append(
    document.createTextNode("Free text from "),
    Object.assign(el("a", "demo-source", "Project Gutenberg"), {
      href: book.source,
      target: "_blank",
      rel: "noreferrer",
    }),
    document.createTextNode(`, by ${book.author}. Turn the pages, change the theme, change the size.`),
  );

  demo.append(bar, spreadWrap, foot, note);

  const pageOf = (index: number, page: HTMLElement) => {
    page.replaceChildren();
    const body = pages[index] ?? [];
    page.append(el("p", "demo-running", book.title));
    for (const paragraph of body) {
      page.append(el("p", "demo-text", paragraph));
    }
    page.append(el("p", "demo-number", String(index + 1)));
  };

  const paint = (turning: "next" | "previous" | null = null) => {
    left.hidden = false;
    right.hidden = !wide.matches;
    pageOf(first, left);
    if (wide.matches) {
      pageOf(Math.min(first + 1, pages.length - 1), right);
    }
    const shown = wide.matches
      ? `${first + 1}–${Math.min(first + 2, pages.length)}`
      : `${first + 1}`;
    count.textContent = `${shown} of ${pages.length}`;
    if (turning) {
      const page = turning === "next" ? left : right;
      page.classList.remove("is-turning-next", "is-turning-previous");
      // Restart the small turn without a forced reflow of the whole book.
      void page.offsetWidth;
      page.classList.add(turning === "next" ? "is-turning-next" : "is-turning-previous");
      window.setTimeout(() => {
        page.classList.remove("is-turning-next", "is-turning-previous");
      }, 260);
    }
  };

  const paintTheme = () => {
    const theme = DEMO_THEMES[themeIndex] ?? DEMO_THEMES[0]!;
    const palette = themeVariables(theme.name);
    for (const [name, value] of Object.entries(palette)) {
      demo.style.setProperty(name, value);
    }
    demo.style.setProperty("--demo-size", `${DEMO_SIZES[sizeIndex]}px`);
    demo.dataset.theme = theme.name;
    demo.dataset.mode = themeByName(theme.name).base;
    themeButton.textContent = `Theme: ${theme.label}`;
  };

  themeButton.addEventListener("click", () => {
    themeIndex = (themeIndex + 1) % DEMO_THEMES.length;
    paintTheme();
  });
  smaller.addEventListener("click", () => {
    sizeIndex = Math.max(0, sizeIndex - 1);
    paintTheme();
  });
  bigger.addEventListener("click", () => {
    sizeIndex = Math.min(DEMO_SIZES.length - 1, sizeIndex + 1);
    paintTheme();
  });
  previous.addEventListener("click", () => {
    const step = wide.matches ? 2 : 1;
    first = first - step < 0 ? Math.max(0, pages.length - step) : first - step;
    paint("previous");
  });
  next.addEventListener("click", () => {
    const step = wide.matches ? 2 : 1;
    const following = first + step;
    first = following >= pages.length ? 0 : following;
    paint("next");
  });
  wide.addEventListener("change", () => {
    first = 0;
    paint();
  });

  paintTheme();
  paint();
  return demo;
}
