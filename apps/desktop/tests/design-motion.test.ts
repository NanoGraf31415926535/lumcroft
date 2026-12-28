// The design and motion pass, proven by behaviour and by the rules in CSS.
//
// G14: themes as data (CSV + imported sets + contrast), one motion table and
// eight named animations wired to real triggers, designed states on controls
// and screens, and layouts from 320 px to 1440 px.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

class FakeStyle {
  values = new Map<string, string>();
  colorScheme = "";
  background = "";
  color = "";
  borderColor = "";
  width = "";
  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }
  getPropertyValue(name: string): string | null {
    return this.values.get(name) ?? null;
  }
}

class FakeElement {
  tagName: string;
  className = "";
  children: (FakeElement | string)[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  dataset: Record<string, string> = {};
  style = new FakeStyle();
  hidden = false;
  disabled = false;
  value = "";
  text = "";
  private words = "";

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get textContent(): string {
    return this.words + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(value: string) {
    this.words = value;
    this.children = [];
  }
  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.children = [...nodes];
    this.words = "";
  }
  classList = {
    add: (name: string) => {
      if (!this.className.split(" ").includes(name)) {
        this.className = `${this.className} ${name}`.trim();
      }
    },
    remove: (name: string) => {
      this.className = this.className
        .split(" ")
        .filter((part) => part !== name)
        .join(" ");
    },
    contains: (name: string) => this.className.split(" ").includes(name),
  };
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "class") this.className = value;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  addEventListener(name: string, handler: (event: unknown) => void): void {
    const held = this.listeners.get(name) ?? [];
    held.push(handler);
    this.listeners.set(name, held);
  }
  click(): void {
    for (const handler of this.listeners.get("click") ?? []) {
      handler({ preventDefault: () => {}, stopPropagation: () => {} });
    }
  }
  focus(): void {}
  scrollIntoView(): void {}
  closest(): null {
    return null;
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  all(): FakeElement[] {
    return this.children.filter((c): c is FakeElement => typeof c !== "string");
  }
  withClass(name: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.className.split(" ").includes(name)) out.push(this);
    for (const child of this.all()) out.push(...child.withClass(name));
    return out;
  }
}

const root = FakeElement ? new FakeElement("html") : null;
const savedTheme = new Map<string, string>();
let systemReduce = false;
const timers = new Map<number, () => void>();
let nextTimer = 1;

const fakeDocument = {
  body: new FakeElement("body"),
  documentElement: root,
  createElement: (tag: string) => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => text,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {},
};

const fakeWindow = {
  localStorage: {
    getItem: (key: string) => savedTheme.get(key) ?? null,
    setItem: (key: string, value: string) => savedTheme.set(key, String(value)),
  },
  matchMedia: (_query: string) => ({ matches: systemReduce }),
  setTimeout: (fn: () => void) => {
    const id = nextTimer;
    nextTimer += 1;
    timers.set(id, fn);
    return id;
  },
  clearTimeout: (id: number) => {
    timers.delete(id);
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { reload: () => {}, assign: () => {}, replace: () => {} },
};

Object.assign(globalThis, { document: fakeDocument, window: fakeWindow });

const { THEMES, parseThemesCsv, applyTheme, contrastRatio, themeByName } = await import(
  "../src/theme.ts"
);
const {
  MOTION,
  MOTION_NAMES,
  MOTION_LENGTHS,
  motionState,
  motionAllowed,
  playMotion,
  playChapterJump,
  motionPlayCount,
  applyMotionSetting,
} = await import("../src/motion.ts");
const { themesPage } = await import("../src/pages/themes.ts");
const { defaultSettings } = await import("../src/settings-defaults.ts");
const { saveSettings } = await import("../src/settings-store.ts");
const { layoutPages } = await import("../src/layout.ts");

const read = (path: string): string => readFileSync(path, "utf8");
const csv = read("../../docs/themes.csv");
const stylesCss = read("src/styles.css");
const controlsCss = read("src/controls.css");
const shellCss = read("src/shell.css");
const accountCss = read("src/account/account.css");
const siteCss = read("src/site/site.css");
const allCssFiles = [
  ...readdirSync("src").filter((name) => name.endsWith(".css")).map((name) => `src/${name}`),
  ...readdirSync("src/account")
    .filter((name) => name.endsWith(".css"))
    .map((name) => `src/account/${name}`),
  ...readdirSync("src/site")
    .filter((name) => name.endsWith(".css"))
    .map((name) => `src/site/${name}`),
];
const allCss = allCssFiles.map(read).join("\n");

test("themes: the CSV table holds one row per token and one column per theme", () => {
  const lines = csv.trim().split("\n");
  const header = lines[0]!.split(",");
  assert.equal(header[0], "token");
  assert.equal(header.length - 1, THEMES.length);
  assert.equal(THEMES.length, 24);
  const parsed = parseThemesCsv(csv);
  assert.deepEqual(Object.keys(parsed), header.slice(1));
  for (const theme of THEMES) {
    const column = parsed[theme.name];
    assert.ok(column, `CSV has a column for ${theme.name}`);
    assert.equal(Object.keys(column.colors).length, 35, `${theme.name} has 35 colour tokens`);
    assert.equal(column.highlights.length, 5, `${theme.name} has 5 highlights`);
  }
  // The rows are the 35 tokens and five highlights, each exactly once.
  const tokens = lines.slice(1).map((line) => line.split(",")[0]!);
  assert.equal(tokens.length, 40);
  assert.equal(new Set(tokens).size, 40);
  assert.ok(tokens.includes("warning") && tokens.includes("success") && tokens.includes("info"));
  assert.ok(tokens.includes("highlight5"));
});

test("themes: imported open sets ride on the same tokens, Open Color carries status", () => {
  const names = new Set(THEMES.map((theme) => theme.name));
  for (const wanted of [
    "open-color",
    "nord",
    "nord-dark",
    "solarized-light",
    "solarized-dark",
    "gruvbox-dark",
    "gruvbox-light",
    "radix-light",
    "radix-dark",
  ]) {
    assert.ok(names.has(wanted), `theme ${wanted} is present`);
  }
  const open = themeByName("open-color");
  for (const token of ["danger", "warning", "success", "info"] as const) {
    assert.ok(open.colors[token].length > 0, `Open Color ${token} is set`);
  }
  // Every theme has the status tokens, not only the imported ones.
  for (const theme of THEMES) {
    const colors = theme.colors as unknown as Record<string, string>;
    for (const token of ["danger", "warning", "success", "info"]) {
      assert.match(colors[token] ?? "", /^#?[0-9a-fA-F]{6}$/, `${theme.name} ${token}`);
    }
  }
});

test("themes: every theme passes 4.5:1 body text and 3:1 borders and focus rings", () => {
  let textPairs = 0;
  let edgePairs = 0;
  for (const theme of THEMES) {
    const c = theme.colors;
    for (const surface of [c.surface, c.card, c.row, c.dialog]) {
      assert.ok(
        contrastRatio(c.text, surface) >= 4.5,
        `${theme.name} ${c.text} on ${surface} is ${contrastRatio(c.text, surface)}`,
      );
      textPairs += 1;
    }
    assert.ok(
      contrastRatio(c.readerText, c.readerPaper) >= 4.5,
      `${theme.name} ${c.readerText} on ${c.readerPaper} is ${contrastRatio(c.readerText, c.readerPaper)}`,
    );
    textPairs += 1;
    const edges: [string, string[]][] = [
      [c.border, [c.page, c.surface, c.raised, c.card, c.dialog]],
      [c.readerBorder, [c.readerPaper]],
      [c.focus, [c.page, c.surface, c.card, c.raised, c.dialog, c.button]],
    ];
    for (const [mark, surfaces] of edges) {
      for (const surface of surfaces) {
        assert.ok(
          contrastRatio(mark, surface) >= 3,
          `${theme.name} ${mark} on ${surface} is ${contrastRatio(mark, surface)}`,
        );
        edgePairs += 1;
      }
    }
  }
  assert.ok(textPairs >= 23 * 5);
  assert.ok(edgePairs >= 23 * 9);
  // The repo script is committed and CI runs it.
  const check = read("../../tools/check-theme-contrast.mjs");
  assert.ok(check.includes("4.5") && check.includes("3"));
  const ci = read("../../.github/workflows/ci.yml");
  assert.ok(ci.includes("check-theme-contrast.mjs"), "CI runs the contrast check");
  assert.ok(ci.includes("export-themes-csv.mjs --check"), "CI checks the CSV is fresh");
});

test("Settings: picking a theme repaints the reader and the shelf, not only the window", () => {
  const state = { appearance: { theme: "paper" } } as never;
  const picked: string[] = [];
  const handlers = {
    setTheme: (name: string) => {
      picked.push(name);
      applyTheme(name);
    },
  } as never;
  const page = themesPage(state, handlers);
  const cards = page.withClass("theme-card");
  assert.equal(cards.length, THEMES.length, "one card per theme");
  const target = themeByName("solarized-dark");
  const card = cards.find((node) => node.textContent.includes(target.label));
  assert.ok(card, "the imported theme has a card");
  card.click();
  assert.deepEqual(picked, ["solarized-dark"]);
  assert.equal(root!.dataset.theme, "solarized-dark");
  assert.equal(root!.dataset.mode, target.base);
  assert.equal(root!.style.getPropertyValue("--reader-paper"), target.colors.readerPaper);
  assert.equal(root!.style.getPropertyValue("--reader-ink"), target.colors.readerText);
  assert.equal(root!.style.getPropertyValue("--bg"), target.colors.page);
  assert.equal(root!.style.getPropertyValue("--card"), target.colors.card);
  assert.equal(root!.style.getPropertyValue("--focus"), target.colors.focus);
  assert.equal(savedTheme.get("pagefold.theme"), "solarized-dark");
  // The reader paper and the shelf read those variables, not local colours.
  const styles = read("src/styles.css");
  const shell = read("src/shell.css");
  assert.match(styles, /var\(--reader-paper[\s,)]/);
  assert.match(styles, /var\(--reader-ink[\s,)]/);
  const paint = `${styles} ${shell} ${read("src/store.css")} ${read("src/account/account.css")}`;
  assert.match(paint, /var\(--bg[\s,)]/);
  assert.match(paint, /var\(--card[\s,)]/);
  assert.match(paint, /var\(--surface[\s,)]/);
});

test("motion: the one table has the exact lengths and curves", () => {
  assert.deepEqual(MOTION.enter, { duration: 180, easing: "cubic-bezier(0.2,0,0,1)" });
  assert.deepEqual(MOTION.exit, { duration: 120, easing: "cubic-bezier(0.4,0,1,1)" });
  assert.equal(MOTION.move.duration, 240);
  assert.deepEqual(MOTION.pageTurn, { duration: 320, easing: "cubic-bezier(0.22,1,0.36,1)" });
  assert.equal(MOTION.panel.duration, 260);
  assert.equal(MOTION.toastIn.duration, 200);
  assert.equal(MOTION.toastOut.duration, 160);
  assert.equal(MOTION.hover.duration, 90);
  assert.equal(MOTION.press.duration, 120);
  assert.equal(MOTION.stagger, 24);
  assert.equal(MOTION.staggerRows, 8);
  assert.equal(MOTION_NAMES.length, 8);
  assert.deepEqual([...MOTION_NAMES], [
    "page-turn",
    "chapter-jump",
    "panel-open",
    "shelf-row",
    "book-added",
    "ai-answer",
    "signin-fail",
    "save-star",
  ]);
  for (const name of MOTION_NAMES) {
    assert.equal(typeof MOTION_LENGTHS[name], "number");
    assert.ok(
      stylesCss.includes(`[data-motion="${name}"]`),
      `CSS has a rule for ${name}`,
    );
  }
  for (const token of [
    "--motion-enter: 180ms",
    "--motion-exit: 120ms",
    "--motion-move: 240ms",
    "--motion-page-turn: 320ms",
    "--motion-panel: 260ms",
    "--motion-toast-in: 200ms",
    "--motion-toast-out: 160ms",
    "--motion-hover: 90ms",
    "--motion-press: 120ms",
    "--motion-ease-turn: cubic-bezier(0.22, 1, 0.36, 1)",
  ]) {
    assert.ok(stylesCss.includes(token), `styles.css carries ${token}`);
  }
});

test("motion: the Settings switch turns animation off and nothing moves", async () => {
  const base = defaultSettings();
  systemReduce = false;
  await saveSettings({ ...base, reduced_motion: true }).catch(() => undefined);
  assert.equal(motionState(), "off");
  assert.equal(motionAllowed(), false);
  applyMotionSetting({ ...base, reduced_motion: true });
  assert.equal(root!.dataset.reduceMotion, "true");
  const el = new FakeElement("div");
  const result = playMotion(el, "save-star");
  assert.equal(result, "off");
  assert.equal(el.getAttribute("data-motion"), null);
  assert.equal(el.getAttribute("data-motion-state"), "off");
  assert.equal(el.getAttribute("data-motion-variant"), "off");
  // CSS agrees: the settings marker turns the animation off completely.
  assert.match(stylesCss, /\[data-motion-variant="off"\]\s*\{\s*animation:\s*none\s*!important/);
  assert.match(stylesCss, /html\[data-reduce-motion="true"\]\s*\[data-motion\]/);
  // The Settings panel has the Reduce motion switch wired to the setting.
  const panel = read("src/settings-panel.ts");
  assert.match(panel, /switchRow\("Reduce motion",\s*current\.reduced_motion/);
});

test("motion: system reduced motion turns movement into a plain fade, keeping layout", async () => {
  const base = defaultSettings();
  await saveSettings({ ...base, reduced_motion: false }).catch(() => undefined);
  systemReduce = true;
  assert.equal(motionState(), "fade");
  assert.equal(motionAllowed(), false);
  const el = new FakeElement("div");
  const result = playMotion(el, "shelf-row", 2);
  assert.equal(result, "fade");
  assert.equal(el.getAttribute("data-motion"), "shelf-row");
  assert.equal(el.getAttribute("data-motion-variant"), "fade");
  assert.match(stylesCss, /\[data-motion-variant="fade"\]\s*\{[^}]*animation-name:\s*motion-fade/);
  assert.match(
    stylesCss,
    /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\[data-motion\]\s*\{[^}]*animation-name:\s*motion-fade/,
  );
  // The fade does not remove the layout change: no display/visibility kill.
  assert.ok(!/prefers-reduced-motion[\s\S]{0,400}display:\s*none\s*!important/.test(allCss));
  systemReduce = false;
});

test("motion: only transform and opacity animate, in transitions and keyframes", () => {
  const css = allCss.replace(/\/\*[\s\S]*?\*\//g, "");
  // Every transition only names transform or opacity.
  for (const match of css.matchAll(/transition\s*:\s*([^;}]+)/g)) {
    const value = match[1]!.trim();
    if (value.startsWith("none")) {
      continue;
    }
    const property = value.split(/\s+/)[0]!;
    assert.ok(
      property === "transform" || property === "opacity",
      `transition animates only transform/opacity, saw "${property}" in "${value}"`,
    );
  }
  // Every keyframe block only changes transform or opacity.
  for (const file of allCssFiles) {
    const text = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)) {
      const body = match[2]!;
      for (const decl of body.matchAll(/([a-z-]+)\s*:/g)) {
        const property = decl[1]!;
        assert.ok(
          property === "transform" || property === "opacity" || property === "animation",
          `${file} keyframe ${match[1]} animates ${property}`,
        );
      }
    }
  }
});

test("motion: each of the eight named animations fires on its trigger", () => {
  const reader = read("src/reader.ts");
  const shelf = read("src/shelf-main.ts");
  const store = read("src/store.ts");
  const ai = read("src/ai-panel.ts");
  const signin = read("src/account/screen.ts");
  const stars = read("src/stars.ts");
  const controls = read("src/controls.ts");

  // 1. page turn: leaf lift + gutter shadow, both leaves in a spread, and the
  // length and style come from the reader's own turn settings.
  const leaf = new FakeElement("div");
  playMotion(leaf, "page-turn");
  assert.equal(leaf.getAttribute("data-motion"), "page-turn");
  assert.ok(reader.includes('playMotion(leaf, "page-turn")'));
  assert.ok(reader.includes('leaf.setAttribute("data-spread", "two")'));
  assert.ok(reader.includes("MOTION.pageTurn.easing"));
  assert.ok(reader.includes("this.turnPlan()"));
  assert.ok(reader.includes("const durationText = `${duration}ms`"));

  // 2. chapter jump: text fades over 180 ms and the rail slides.
  const text = new FakeElement("div");
  const rail = new FakeElement("div");
  playChapterJump(text, rail);
  assert.equal(text.getAttribute("data-motion"), "chapter-jump");
  assert.equal(rail.getAttribute("data-motion"), "chapter-jump");
  assert.ok(reader.includes('playMotion(this.flow, "chapter-jump")'));
  assert.ok(reader.includes('playMotion(this.chapterList, "chapter-jump")'));

  // 3. panel and menu open: menu, listbox popup, dialog and reader panel.
  const panel = new FakeElement("div");
  playMotion(panel, "panel-open");
  assert.equal(panel.getAttribute("data-motion"), "panel-open");
  for (const call of [
    'playMotion(popup, "panel-open")',
    'playMotion(menu, "panel-open")',
    'playMotion(dialog, "panel-open")',
  ]) {
    assert.ok(controls.includes(call), `controls wires ${call}`);
  }
  assert.ok(reader.includes('playMotion(panel, "panel-open")'));
  assert.ok(controls.includes("anchorMotion(popup, control)"));
  assert.ok(controls.includes("anchorMotion(menu, previous)"));

  // 4. shelf rows: 24 ms apart, at most 8 rows, first paint only.
  const row = new FakeElement("li");
  playMotion(row, "shelf-row", 50);
  assert.equal(row.getAttribute("data-motion"), "shelf-row");
  assert.equal(row.style.getPropertyValue("--stagger"), "7", "stagger index caps at 7");
  assert.ok(shelf.includes("const firstPaint = paintedCount === null;"));
  assert.ok(shelf.includes('playMotion(item, "shelf-row", index)'));
  assert.match(stylesCss, /animation-delay:\s*calc\(var\(--stagger, 0\) \* var\(--motion-stagger\)\)/);

  // 5. book added: the cover settles over 240 ms and the count ticks up.
  const added = new FakeElement("article");
  const count = new FakeElement("p");
  playMotion(added, "book-added");
  playMotion(count, "book-count-tick");
  assert.equal(added.getAttribute("data-motion"), "book-added");
  assert.equal(count.getAttribute("data-motion"), "book-count-tick");
  assert.ok(shelf.includes('playMotion(lastItem, "book-added")'));
  assert.ok(shelf.includes('playMotion(countLine, "book-count-tick")'));
  assert.ok(store.includes('playMotion(card, "book-added")'));

  // 6. AI answer: three dots while it thinks, then the text fades in.
  const before = motionPlayCount("ai-answer");
  const answer = new FakeElement("div");
  playMotion(answer, "ai-answer");
  assert.equal(answer.getAttribute("data-motion"), "ai-answer");
  assert.equal(motionPlayCount("ai-answer"), before + 1);
  assert.match(ai, /for \(let dot = 0; dot < 3; dot \+= 1\)/);
  assert.ok(ai.includes('dotNode.className = "motion-dot"'));
  assert.ok(ai.includes('playMotion(wait, "ai-think")'));
  assert.ok(ai.includes('playMotion(answerBox, "ai-answer")'));

  // 7. sign in card: the failed line slides in and the code field highlights.
  const fail = new FakeElement("p");
  const code = new FakeElement("input");
  playMotion(fail, "signin-fail");
  playMotion(code, "code-arrived");
  assert.equal(fail.getAttribute("data-motion"), "signin-fail");
  assert.equal(code.getAttribute("data-motion"), "code-arrived");
  assert.ok(signin.includes('playMotion(error, "signin-fail")'));
  assert.ok(signin.includes('playMotion(codeField, "code-arrived")'));

  // 8. save and star: a 120 ms press then a quiet settle, no confetti.
  const star = new FakeElement("div");
  playMotion(star, "save-star");
  assert.equal(star.getAttribute("data-motion"), "save-star");
  assert.ok(stars.includes('playMotion(row, "save-star")'));
  assert.equal(MOTION_LENGTHS["save-star"], 120);
  assert.ok(stylesCss.includes('@keyframes motion-press'));
  assert.ok(!/confetti/i.test(allCss.replace(/\/\*[\s\S]*?\*\//g, "")));
});

test("states: every control has its own focus, hover, pressed and disabled style", () => {
  const blocks = allCss.replace(/\/\*[\s\S]*?\*\//g, "").split("{");
  const has = (fileCss: string, cls: string, pseudo: string): boolean => {
    for (const chunk of fileCss.split("{")) {
      const selector = chunk.slice(Math.max(0, chunk.lastIndexOf("}") + 1));
      if (selector.includes(cls) && selector.includes(pseudo)) return true;
    }
    return false;
  };
  for (const cls of [
    ".ctl-button",
    ".ctl-chip",
    ".ctl-switch",
    ".ctl-check",
    ".ctl-slider",
    ".ctl-listbox-button",
    ".ctl-option",
    ".ctl-menu-item",
    ".ctl-input",
  ]) {
    assert.ok(has(controlsCss, cls, ":focus-visible"), `${cls} has an app focus ring`);
    assert.ok(has(controlsCss, cls, ":hover") || has(controlsCss, cls.replace(".ctl-menu-item", ".ctl-menu-item"), ":hover"), `${cls} has hover`);
    assert.ok(has(controlsCss, cls, ":active") || (cls === ".ctl-slider" && has(controlsCss, cls, ":active")), `${cls} has pressed`);
    assert.ok(
      has(controlsCss, cls, ":disabled") || has(controlsCss, cls, '[aria-disabled="true"]'),
      `${cls} has disabled`,
    );
  }
  assert.match(controlsCss, /outline:\s*2px solid var\(--focus\)/);
  assert.ok(controlsCss.includes("appearance: none"));
  // Menus, popups, dialogs and toasts are drawn by the app, not the system.
  assert.ok(has(controlsCss, ".ctl-menu-item", ":focus-visible"));
  assert.ok(has(controlsCss, ".ctl-dialog", ":focus-visible"));
  assert.ok(has(controlsCss, ".ctl-toast", ":focus-visible"));
  // The sign in page carries its own ring, hover, press and disabled states.
  assert.ok(has(accountCss, ".account-input", ":focus-visible"));
  assert.match(accountCss, /box-shadow:\s*0 0 0 3px var\(--accent-soft\)/);
  assert.ok(has(accountCss, ".account-input", ":hover"));
  assert.ok(has(accountCss, ".account-input", ":disabled"));
  assert.ok(has(accountCss, ".account-button", ":focus-visible") || has(accountCss, ".account-provider", ":focus-visible"));
  assert.ok(has(siteCss, ".site-button", ":focus-visible"));
  assert.ok(has(siteCss, ".form-input", ":focus-visible"));
  assert.ok(has(siteCss, ".site-button", ":disabled"));
  // One app ring everywhere, never the browser default.
  assert.match(shellCss, /:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus\)/);
  assert.ok(blocks.length > 0);
});

test("states: every screen has empty, loading and failed states; loading is a skeleton", () => {
  const home = read("src/pages/home.ts");
  const library = read("src/pages/library.ts");
  const reading = read("src/pages/reading.ts");
  const store = read("src/store.ts");
  const shelf = read("src/shelf-main.ts");
  const signIn = read("src/signin-main.ts");
  const ai = read("src/ai-panel.ts");
  assert.ok(home.includes("empty-state"));
  assert.ok(library.includes("empty-state"));
  assert.ok(store.includes("empty-state"));
  assert.ok(reading.includes("emptyReading(") || reading.includes("reading-empty"));
  assert.ok(reading.includes("skeleton-line"), "Reading shows skeleton lines while loading");
  assert.ok(reading.includes("reading-failed"), "Reading has a designed failed state");
  assert.ok(shelf.includes("shelf-skeleton"), "shelf loading is skeleton rows");
  assert.ok(shelf.includes("shelf-failed"), "shelf has a failed state");
  assert.ok(shelf.includes("Try again"));
  assert.ok(signIn.includes("loading") && signIn.includes("failed"));
  assert.ok(ai.includes('task: "explain"') && ai.includes("retry"));
  // No spinner left anywhere on an empty page.
  assert.ok(!/spinner/i.test(allCss.replace(/\/\*[\s\S]*?\*\//g, "")), "no spinner CSS remains");
  assert.match(stylesCss, /\.loading-title[\s\S]*?skeleton-breathe/);
  assert.match(stylesCss, /\.skeleton-line/);
  assert.match(stylesCss, /\.loading-cover/);
});

test("layouts: the reader holds from 320 px to 1440 px and CSS has narrow breakpoints", () => {
  const font = { font_size: 19, line_height: 1.7, advance: 8.9, preferred: 640 };
  for (const width of [320, 375, 480, 640, 720, 768, 1024, 1280, 1440]) {
    const layout = layoutPages({
      ...font,
      width: width - 32,
      height: 560,
      compact: width <= 640,
    });
    assert.ok(layout.column > 0, `width ${width} has a column`);
    assert.ok(layout.window <= width - 32 + 0.01, `width ${width} does not overflow`);
    assert.ok(layout.side >= 0);
    if (width <= 768) {
      assert.equal(layout.pages, 1, `width ${width} shows one page`);
    }
    if (width >= 1280) {
      assert.equal(layout.pages, 2, `width ${width} shows a spread`);
    }
  }
  // The app and the control kit both adapt to small windows.
  for (const css of [stylesCss, shellCss, controlsCss]) {
    assert.match(css, /@media \(max-width: (640|720|760)px\)/);
  }
  // Fluid grids, not fixed wide columns.
  assert.match(allCss, /minmax\(0,\s*1fr\)/);
  for (const line of allCss.split("\n")) {
    if (line.trim().startsWith("@media")) continue;
    const fixed = /min-width:\s*(\d+)px/.exec(line);
    if (fixed) {
      assert.ok(Number(fixed[1]) <= 320, `no fixed wide min-width: ${line.trim()}`);
    }
  }
});
