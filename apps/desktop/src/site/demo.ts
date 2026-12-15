// The demo on the landing page: the reader itself, at a small scale.
//
// The page fits its box. The text takes the height that is left between the
// title and the number, and the paragraphs are cut into pages that fit it, so
// no line is ever hidden. The type follows the width of the page. A phone
// shows one page; a wide screen shows the spread, like the reader does.

import { themeByName, themeVariables } from "../theme";
import "./demo-box.css";
import { DEMO_BOOK } from "./demo-text";

/// The looks the demo offers. All three are themes of the product.
const DEMO_THEMES: { name: string; label: string }[] = [
  { name: "leather", label: "Leather" },
  { name: "paper", label: "Paper" },
  { name: "sepia", label: "Sepia" },
  { name: "ink", label: "Ink" },
];

/// The three text sizes, as steps of the size that fits the width of a page.
const DEMO_STEPS = [0.88, 1, 1.12];

/// The words of the book, in their order. The demo cuts them into pages that
/// fit the box, so the count of pages is not fixed.
const PARAGRAPHS = DEMO_BOOK.pages.flat();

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

/// The demo: one book, pages that fit, three controls.
export function readerDemo(): HTMLElement {
  const demo = el("div", "demo");
  const book = DEMO_BOOK;
  const wide = window.matchMedia("(min-width: 760px)");

  let pages: string[][] = [PARAGRAPHS.slice(0, 1)];
  let first = 0;
  let themeIndex = 0;
  let stepIndex = 1;

  const bar = el("div", "demo-bar");
  const heading = el("div", "demo-heading");
  heading.append(el("p", "demo-book", book.title), el("p", "demo-chapter", book.chapter));

  const controls = el("div", "demo-controls");
  const themeButton = textButton(
    `Theme: ${DEMO_THEMES[0]?.label ?? "Paper"}`,
    "Change the theme of the demo",
  );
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
    const texts = el("div", "demo-texts");
    for (const paragraph of pages[index] ?? []) {
      texts.append(el("p", "demo-text", paragraph));
    }
    page.append(el("p", "demo-running", book.title), texts, el("p", "demo-number", String(index + 1)));
  };

  const turnTo = (index: number, direction: "next" | "previous" | null) => {
    first = index;
    left.hidden = false;
    right.hidden = !wide.matches;
    pageOf(first, left);
    if (wide.matches) {
      pageOf(Math.min(first + 1, pages.length - 1), right);
    }
    const last = wide.matches ? Math.min(first + 2, pages.length) : first + 1;
    count.textContent = `${wide.matches ? `${first + 1}–${String(last)}` : String(first + 1)} of ${String(pages.length)}`;
    if (direction) {
      const page = direction === "next" ? left : right;
      page.classList.remove("is-turning-next", "is-turning-previous");
      // Restart the small turn without a forced reflow of the whole book.
      void page.offsetWidth;
      page.classList.add(direction === "next" ? "is-turning-next" : "is-turning-previous");
      window.setTimeout(() => {
        page.classList.remove("is-turning-next", "is-turning-previous");
      }, 260);
    }
  };

  const paint = (direction: "next" | "previous" | null = null) => {
    turnTo(first, direction);
  };

  /// The size that fits the width of a page. A narrow page keeps its lines
  /// short, so the words stay readable and nothing is cut.
  const baseSize = (): number => {
    const texts = left.querySelector<HTMLElement>(".demo-texts");
    const width = texts?.clientWidth ?? 0;
    return Math.max(15, Math.min(21, Math.round(width / 17)));
  };

  const paintTheme = () => {
    const theme = DEMO_THEMES[themeIndex] ?? DEMO_THEMES[0]!;
    const palette = themeVariables(theme.name);
    for (const [name, value] of Object.entries(palette)) {
      demo.style.setProperty(name, value);
    }
    const size = Math.round(baseSize() * (DEMO_STEPS[stepIndex] ?? 1));
    demo.style.setProperty("--demo-size", `${String(size)}px`);
    demo.dataset.theme = theme.name;
    demo.dataset.mode = themeByName(theme.name).base;
    themeButton.textContent = `Theme: ${theme.label}`;
  };

  /// Cut the paragraphs into pages that fit the text box of a page. The box is
  /// measured with a copy of the same styles, so the answer is the truth of
  /// this browser and this width, not a guess.
  const paginate = (): string[][] | null => {
    const texts = left.querySelector<HTMLElement>(".demo-texts");
    if (!texts) {
      return null;
    }
    const width = Math.floor(texts.clientWidth);
    const height = Math.floor(texts.clientHeight);
    // A page that is not on the screen has no size to measure. Keep the pages
    // that are there until the box has one.
    if (width < 40 || height < 40) {
      return null;
    }
    const measure = el("div", "demo-texts demo-measure");
    measure.style.width = `${String(width)}px`;
    measure.style.height = `${String(height)}px`;
    left.append(measure);

    const fits = () => measure.scrollHeight <= measure.clientHeight + 1;
    const block = (text: string) => el("p", "demo-text", text);
    /// Would this paragraph fit after what the page already holds?
    const fitsWith = (text: string): boolean => {
      const trial = block(text);
      measure.append(trial);
      const ok = fits();
      trial.remove();
      return ok;
    };
    /// Keep it, because it fits.
    const commit = (text: string) => {
      measure.append(block(text));
    };

    const made: string[][] = [];
    let page: string[] = [];
    const close = () => {
      if (page.length > 0) {
        made.push(page);
        page = [];
      }
      measure.replaceChildren();
    };

    for (const paragraph of PARAGRAPHS) {
      if (fitsWith(paragraph)) {
        commit(paragraph);
        page.push(paragraph);
        continue;
      }
      // The paragraph is longer than what is left: take the longest piece of it
      // that fits, word by word, and carry the rest to the next page.
      let rest = paragraph;
      while (rest.length > 0) {
        if (page.length === 0) {
          const word = rest.split(" ")[0] ?? rest;
          if (!fitsWith(word)) {
            // A single word taller than the box would loop for ever. Keep it.
            commit(word);
            page.push(word);
            close();
            rest = rest.slice(word.length).trim();
            continue;
          }
        }
        let best = 0;
        let low = 1;
        let high = rest.length;
        while (low <= high) {
          const middle = Math.floor((low + high) / 2);
          const space = rest.lastIndexOf(" ", middle);
          const take = space > 0 ? space : middle;
          const part = rest.slice(0, take).trim();
          if (part.length === 0) {
            high = middle - 1;
            continue;
          }
          if (fitsWith(part)) {
            best = take;
            low = middle + 1;
          } else {
            high = middle - 1;
          }
        }
        if (best === 0) {
          // Nothing of the rest fits on this page: start a new one.
          close();
          continue;
        }
        const part = rest.slice(0, best).trim();
        commit(part);
        page.push(part);
        close();
        rest = rest.slice(best).trim();
      }
    }
    close();
    measure.remove();
    return made.length > 0 ? made : [PARAGRAPHS];
  };

  /// The first page of a spread is always a left page.
  const startOfFirst = (): number => (wide.matches ? first - (first % 2) : first);

  const repaginate = () => {
    const next = paginate();
    if (!next) {
      return;
    }
    pages = next;
    first = Math.min(startOfFirst(), Math.max(0, pages.length - 1));
    paint();
  };

  const step = () => (wide.matches ? 2 : 1);
  const lastStart = () => Math.max(0, Math.floor((pages.length - 1) / step()) * step());

  themeButton.addEventListener("click", () => {
    themeIndex = (themeIndex + 1) % DEMO_THEMES.length;
    paintTheme();
  });
  smaller.addEventListener("click", () => {
    stepIndex = Math.max(0, stepIndex - 1);
    paintTheme();
    repaginate();
  });
  bigger.addEventListener("click", () => {
    stepIndex = Math.min(DEMO_STEPS.length - 1, stepIndex + 1);
    paintTheme();
    repaginate();
  });
  previous.addEventListener("click", () => {
    const back = step();
    turnTo(first - back < 0 ? lastStart() : first - back, "previous");
  });
  next.addEventListener("click", () => {
    const forward = first + step();
    turnTo(forward > lastStart() ? 0 : forward, "next");
  });
  wide.addEventListener("change", () => {
    first = 0;
    paint();
    repaginate();
  });

  paintTheme();
  paint();

  // The pages are measured again whenever the box of the demo changes size:
  // when the page first draws it, when the window changes, and when the fonts
  // arrive. A phone then never shows a line that is cut, and a page that is in
  // a background tab is measured the moment it is drawn.
  let lastWidth = 0;
  let lastHeight = 0;
  const remeasure = () => {
    const texts = left.querySelector<HTMLElement>(".demo-texts");
    const width = Math.floor(texts?.clientWidth ?? 0);
    const height = Math.floor(texts?.clientHeight ?? 0);
    if (width < 40 || height < 40) {
      return;
    }
    if (width === lastWidth && height === lastHeight) {
      return;
    }
    lastWidth = width;
    lastHeight = height;
    paintTheme();
    repaginate();
  };

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(remeasure).observe(spreadWrap);
  }
  window.addEventListener("resize", remeasure);
  window.setTimeout(remeasure, 0);
  void document.fonts?.ready.then(remeasure);

  return demo;
}
