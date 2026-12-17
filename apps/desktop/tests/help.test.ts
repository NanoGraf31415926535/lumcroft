// The manual, its control check, Help search and the Help entry points.
//
// The text lives in one file for the Help page and `pagefold help`. These
// checks keep every topic short and complete, keep each shortcut tied to the
// source that handles it, and keep every named control tied to the real app.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { installFakeDom } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");
const manual = JSON.parse(readFileSync(join(src, "manual.json"), "utf8")) as {
  version: number;
  title: string;
  intro: string;
  topics: Array<{
    id: string;
    title: string;
    why: string;
    steps: string[];
    limits?: Array<{ key: string; label: string; value: string }>;
    go: { page: string; panel?: string; label: string };
  }>;
  failures: Array<{ state: string; fix: string }>;
  limits: Array<{ label: string; value: string }>;
  controls: Array<{ label: string; where: string; section: string }>;
  shortcuts: Array<{
    keys: string;
    codes: string[];
    action: string;
    where: string;
    sources: string[];
  }>;
};

const dom = installFakeDom();

const required = [
  "signing-in-out",
  "add-file",
  "folders",
  "add-store",
  "add-browser",
  "turn-pages",
  "tap-swipe",
  "scrubber",
  "contents",
  "themes-fonts",
  "two-page-spread",
  "read-aloud",
  "search",
  "highlights-notes",
  "bookmarks",
  "ai-panel",
  "library",
  "reading-stats",
  "notifications",
  "collections",
  "guide",
  "keyboard",
  "book-wont-open",
  "when-something-fails",
];

test("every required topic is present, short, with at most four steps and a Go target", () => {
  assert.equal(manual.version, 1);
  assert.ok(manual.title.trim().length > 0);
  assert.ok(manual.intro.trim().length > 0);
  const ids = new Set(manual.topics.map((topic) => topic.id));
  for (const id of required) {
    assert.ok(ids.has(id), `missing topic ${id}`);
  }
  for (const topic of manual.topics) {
    assert.ok(topic.id.trim().length > 0);
    assert.ok(topic.title.trim().length > 0, `${topic.id} has no title`);
    assert.ok(topic.title.length <= 40, `${topic.id} title is too long`);
    assert.ok(topic.why.trim().length > 0, `${topic.id} has no why`);
    assert.ok(topic.steps.length >= 1, `${topic.id} has no steps`);
    assert.ok(topic.steps.length <= 4, `${topic.id} has more than four steps`);
    for (const step of topic.steps) {
      assert.ok(step.trim().length > 0, `${topic.id} has an empty step`);
    }
    assert.ok(topic.go.label.trim().length > 0, `${topic.id} has no Go label`);
    assert.ok(
      [
        "home",
        "library",
        "reading",
        "stats",
        "store",
        "settings",
        "themes",
        "notifications",
        "folders",
        "browser",
        "account",
        "help",
        "reader",
      ].includes(topic.go.page),
      `${topic.id} has a bad page`,
    );
  }
});

test("the manual has no em dash, en dash or emoji", () => {
  const text = readFileSync(join(src, "manual.json"), "utf8");
  assert.equal(text.includes("\u2014"), false, "the manual has an em dash");
  assert.equal(text.includes("\u2013"), false, "the manual has an en dash");
  assert.equal(/\p{Emoji_Presentation}/u.test(text), false, "the manual has an emoji");
});

test("every known failed state has one plain fix", () => {
  assert.ok(manual.failures.length >= 25, "the failure table is too short");
  for (const row of manual.failures) {
    assert.ok(row.state.trim().length > 0);
    assert.ok(row.fix.trim().length > 0);
    assert.ok(row.fix.length <= 180, `fix is too long: ${row.state}`);
  }
  const all = manual.failures.map((row) => `${row.state} ${row.fix}`).join("\n");
  for (const state of [
    "Sign in failed",
    "The shelf could not be loaded",
    "Pagefold lost the page",
    "Cannot open this book",
    "Cannot open this file",
    "This page could not be opened",
    "No main text was found",
    "Could not add this book",
    "Folder books are on the Mac",
    "The folder could not be found",
    "The folder could not be read",
    "No system voices",
    "AI helper",
    "Help could not load",
  ]) {
    assert.ok(all.includes(state), `the failure table does not cover: ${state}`);
  }
});

test("every shortcut is handled by the source file it names", () => {
  assert.ok(manual.shortcuts.length >= 30);
  for (const shortcut of manual.shortcuts) {
    assert.ok(shortcut.keys.trim().length > 0);
    assert.ok(shortcut.action.trim().length > 0);
    assert.ok(shortcut.where.trim().length > 0);
    assert.ok(shortcut.codes.length > 0);
    assert.ok(shortcut.sources.length > 0);
    const sources = shortcut.sources.map((source) => readFileSync(join(src, source), "utf8"));
    for (const code of shortcut.codes) {
      const wanted = /^(metaKey|ctrlKey|shiftKey)$/.test(code) ? code : `"${code}"`;
      assert.ok(
        sources.some((text) => text.includes(wanted) || text.includes(`${code}:`)),
        `${shortcut.action} names ${code}, but no named source handles it`,
      );
    }
  }
});

test("the shortcut table names the reader, library and menu keys", () => {
  const all = manual.shortcuts.map((shortcut) => `${shortcut.keys} ${shortcut.action}`).join("\n");
  for (const key of ["B", "C", "L", "[", "]", "Escape", "Cmd K or Ctrl K", "F11"]) {
    assert.ok(all.includes(key), `the table does not name ${key}`);
  }
  for (const action of [
    "Open the book at the first page",
    "Open book details",
    "Add a bookmark",
    "Rate the book",
    "Remove the book",
  ]) {
    assert.ok(all.includes(action), `the table does not name ${action}`);
  }
});

test("the limit values are the real ones, with the constants behind them", () => {
  const topic = manual.topics.find((item) => item.id === "book-wont-open");
  assert.ok(topic?.limits, "the book-wont-open topic has no limits");
  const values = new Map(topic.limits.map((limit) => [limit.key, limit.value]));
  assert.equal(values.get("max_input"), "64 MB");
  assert.equal(values.get("max_entry"), "8 MB");
  assert.equal(values.get("max_total"), "32 MB");
  assert.equal(values.get("max_entries"), "512");
  assert.equal(values.get("max_xml_nodes"), "1,000,000");
  assert.equal(values.get("max_xml_depth"), "256 levels");
  assert.equal(values.get("max_page"), "10 MB");
  assert.equal(values.get("max_image"), "4 MB");
  assert.equal(values.get("max_pages"), "5");
  assert.equal(values.get("max_images"), "40");
  assert.equal(values.get("max_redirects"), "5");
});

test("the manual's control list matches the real controls, with no drift", async () => {
  const { checkManualControls } = await import("../src/help-controls.ts");
  const { collectRealControls } = await import("./help-real-controls.ts");
  dom.document.reset();
  const real = await collectRealControls();
  const problems = checkManualControls(manual, real);
  assert.deepEqual(problems, []);
  // A sample of where the real names come from.
  assert.ok(real["Reader header"]?.includes("Contents"));
  assert.ok(real["Reader header"]?.includes("Help"));
  assert.ok(real["Library"]?.includes("Library menu"));
  assert.ok(real["Folder books"]?.includes("Add a folder"));
  assert.ok(real["Store"]?.includes("Retry"));
  assert.ok(real["Help"]?.includes("Search help"));
  assert.ok(real["First-run guide"]?.includes("Skip"));
  assert.ok(real["Type panel"]?.includes("Margins"));
});

test("the control check catches a removed control, a bad place and a missing section", async () => {
  const { checkManualControls } = await import("../src/help-controls.ts");
  const { collectRealControls } = await import("./help-real-controls.ts");
  dom.document.reset();
  const real = await collectRealControls();

  const removedReal = { ...real, "Reader header": (real["Reader header"] ?? []).filter((name) => name !== "Contents") };
  const removed = checkManualControls(manual, removedReal);
  assert.ok(
    removed.some((line) => line.includes('"Contents"') && line.includes("does not exist")),
    `removing Contents did not fail: ${removed.join("; ")}`,
  );

  const wrongPlace = checkManualControls(
    { ...manual, controls: [{ label: "Contents", where: "Browser", section: "contents" }] },
    real,
  );
  assert.ok(wrongPlace.some((line) => line.includes("does not exist")));

  const missingSection = checkManualControls(
    {
      ...manual,
      controls: [...manual.controls, { label: "Contents", where: "Browser", section: "no-such-section" }],
    },
    real,
  );
  assert.ok(missingSection.some((line) => line.includes("missing its section")));

  const ghost = checkManualControls(
    {
      ...manual,
      controls: [...manual.controls, { label: "A control that never existed", where: "Reader header", section: "contents" }],
    },
    real,
  );
  assert.ok(ghost.some((line) => line.includes("A control that never existed")));
});

test("Help search narrows the sections and every section opens", async () => {
  dom.document.reset();
  const { helpPage } = await import("../src/pages/help.ts");
  const handlers = new Proxy({}, { get: () => () => undefined });
  const page = helpPage({} as never, handlers as never);
  dom.document.body.append(page as never);

  const topicButtons = () =>
    (page as unknown as { withClass(name: string): FakeButton[] }).withClass("help-topic-button");
  type FakeButton = {
    textContent: string;
    click(): void;
    dataset: Record<string, string>;
  };

  const all = topicButtons();
  assert.equal(all.length, manual.topics.length);

  for (const topic of manual.topics) {
    const button = all.find((item) => item.textContent === topic.title);
    assert.ok(button, `no topic button for ${topic.title}`);
    button.click();
    const article = (page as unknown as { withClass(name: string): FakeArticle[] }).withClass("help-article")[0];
    assert.ok(article, "the article is missing");
    const heading = article.tags("H2")[0];
    assert.equal(heading?.textContent, topic.title);
    assert.ok(article.textContent.includes(topic.steps[0]!), `${topic.id} step is not shown`);
  }

  const search = (page as unknown as { tags(tag: string): FakeInput[] }).tags("INPUT").find(
    (input) => input.getAttribute("aria-controls") === "help-topic-list",
  );
  assert.ok(search, "Help has no search field");
  assert.notEqual(search.tabIndex, -1);
  assert.notEqual(search.disabled, true);
  search.focus();
  assert.equal((dom.document as unknown as { activeElement: unknown }).activeElement, search);

  search.value = "two page spread";
  (search as unknown as { emit(name: string): void }).emit("input");
  const narrowed = topicButtons();
  assert.ok(narrowed.length >= 1 && narrowed.length < all.length, "search did not narrow the list");
  assert.equal(narrowed[0]!.textContent, "Two page spread");
  const article = (page as unknown as { withClass(name: string): FakeArticle[] }).withClass("help-article")[0];
  assert.ok(article?.textContent.includes("Two page spread"));

  search.value = "no-such-word-xyz";
  (search as unknown as { emit(name: string): void }).emit("input");
  assert.equal(topicButtons().length, 0);
  assert.ok(page.textContent.includes("Nothing matches"));

  const clear = (page as unknown as { tags(tag: string): FakeButton[] }).tags("BUTTON").find(
    (button) => button.textContent === "Clear",
  );
  assert.ok(clear);
  clear.click();
  assert.equal(search.value, "");
  assert.equal(topicButtons().length, manual.topics.length);
});

type FakeArticle = {
  tags(tag: string): Array<{ textContent: string }>;
  textContent: string;
};
type FakeInput = {
  tabIndex: number;
  disabled: boolean;
  value: string;
  getAttribute(name: string): string | null;
  focus(): void;
  emit(name: string): void;
};

test("Help opens from the Library menu and offers the guide again", async () => {
  dom.document.reset();
  const { libraryPage } = await import("../src/pages/library.ts");
  const calls: string[] = [];
  const handlers = new Proxy(
    {},
    {
      get(_target, property) {
        return () => {
          calls.push(String(property));
        };
      },
    },
  ) as never;
  const page = libraryPage(
    {
      books: [],
      collections: [],
      settings: (await import("../src/settings-defaults.ts")).defaultSettings(),
      appearance: {
        theme: "paper",
        name: "",
        shelf_path: "",
        storage: { mode: "local_file", place: "", reason: null },
        storage_sentence: "Local file on this computer",
      },
      notice: null,
      folderOutcome: null,
    } as never,
    handlers as never,
  );
  dom.document.body.append(page as never);
  const root = page as unknown as FakePage;
  const menuButton = root.tags("BUTTON").find((button) => button.textContent.trim() === "Library menu");
  assert.ok(menuButton, "the Library has no Library menu button");
  menuButton.click();
  const menu = dom.document.querySelector(".ctl-menu");
  assert.ok(menu, "the Library menu did not open");
  const help = menu.tags("BUTTON").find((button) => button.textContent.includes("Help"));
  assert.ok(help, "the Library menu has no Help item");
  help.click();
  assert.ok(calls.includes("goHelp"), "Help did not call the Library Help handler");

  menuButton.click();
  const withStats = dom.document.querySelector(".ctl-menu");
  const statsItem = withStats
    ?.tags("BUTTON")
    .find((button) => button.textContent.trim() === "Stats");
  assert.ok(statsItem, "the Library menu has no Stats item");
  statsItem.click();
  assert.ok(calls.includes("goStats"), "Stats did not call the Library Stats handler");

  menuButton.click();
  const again = dom.document.querySelector(".ctl-menu");
  const guide = again?.tags("BUTTON").find((button) => button.textContent.includes("See the guide again"));
  assert.ok(guide, "the Library menu has no See the guide again item");
  guide.click();
  assert.ok(calls.includes("replayGuide"), "See the guide again did not ask for the guide");
});

type FakePage = {
  tags(tag: string): FakeButtonNode[];
};
type FakeButtonNode = {
  textContent: string;
  click(): void;
};

test("Help opens from the sign in screen before an account exists", async () => {
  dom.document.reset();
  const { signInScreen } = await import("../src/account/screen.ts");
  const root = dom.document.createElement("div");
  dom.document.body.append(root);
  signInScreen(root as never, {
    onSignedIn: () => undefined,
    signIn: async () => undefined,
    register: async () => "",
  });
  const link = root.tags("A").find((node) => node.textContent.trim() === "Help");
  assert.ok(link, "the sign in screen has no Help link");
  assert.equal(link.getAttribute("href"), "/help.html");
  link.emit("click", { button: 0 });
  for (let tries = 0; tries < 40; tries += 1) {
    if (dom.document.querySelector(".account-help-overlay .help-page")) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const overlay = dom.document.querySelector(".account-help-overlay");
  assert.ok(overlay, "Help did not open over the sign in screen");
  assert.ok(overlay.textContent.includes("Help"));
  assert.ok(overlay.querySelector<FakeElement>(".help-article"));
  assert.equal((overlay as unknown as { withClass(name: string): unknown[] }).withClass("help-topic-button").length, manual.topics.length);
  assert.equal((overlay as unknown as { withClass(name: string): unknown[] }).withClass("help-go").length, 0);
  const close = (overlay as unknown as { tags(tag: string): FakeButton[] }).tags("BUTTON").find(
    (button) => button.textContent === "Close help",
  );
  assert.ok(close, "the signed out Help has no Close help button");
  close.click();
  assert.equal(dom.document.querySelector(".account-help-overlay"), null);
});

type FakeElement = {
  textContent: string;
  querySelector<T>(selector: string): T | null;
  tags(tag: string): FakeButton[];
  withClass(name: string): unknown[];
};

test("the reader ? is wired to Help and Help and the guide load on demand", () => {
  const reader = readFileSync(join(src, "reader.ts"), "utf8");
  assert.match(reader, /data-action="help"[^>]*aria-label="Help"[^>]*>\?<\/button>/);
  assert.match(reader, /case "help":[\s\S]*?this\.handlers\.onHelp\?\.\(\);/);
  const boot = readFileSync(join(src, "boot.ts"), "utf8");
  assert.match(boot, /onHelp: \(\) => \{\s*showShell\(\{ route: "help" \}\);/);
  const shell = readFileSync(join(src, "shell.ts"), "utf8");
  assert.ok(!shell.includes('import { helpPage } from "./pages/help"'));
  assert.match(shell, /import\("\.\/pages\/help"\)/);
  assert.match(shell, /import\("\.\/guide"\)/);
  const index = readFileSync(join(root, "index.html"), "utf8");
  assert.ok(!index.includes("help.css"), "the Help styles are in the first load");
  assert.match(readFileSync(join(src, "pages/help.ts"), "utf8"), /import "\.\.\/help\.css";/);
  assert.match(readFileSync(join(src, "guide.ts"), "utf8"), /import "\.\/guide\.css";/);
  const signIn = readFileSync(join(src, "account/screen.ts"), "utf8");
  assert.match(signIn, /import\("\.\.\/pages\/help"\)/);
});
