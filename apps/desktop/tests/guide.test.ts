// The first-run guide: four steps, skippable, shown once, and reopened from
// Help. It follows the app motion table: 180 ms in, 120 ms out, and a plain
// fade when less motion is asked for.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { installFakeDom, FakeStorage } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");
const dom = installFakeDom();

const { GUIDE_SEEN_KEY, GUIDE_STEPS, GUIDE_WORDS, guideSeen, showGuide, startFirstRunGuide } =
  await import("../src/guide.ts");
const { MOTION, motionState } = await import("../src/motion.ts");

function addTargets(): void {
  for (const name of ["library", "add", "reader", "help"]) {
    const target = dom.document.createElement("button");
    target.dataset.guide = name;
    target.textContent = name;
    target.setRect({ left: 100, top: 160, width: 160, height: 40 });
    dom.document.body.append(target);
  }
}

function layerOf(): FakeLayer | null {
  return dom.document.querySelector<FakeLayer>(".first-run-guide");
}

type FakeLayer = {
  dataset: Record<string, string>;
  textContent: string;
  className: string;
  tags(tag: string): FakeNode[];
  withClass(name: string): FakeNode[];
  remove(): void;
  parent: unknown;
};
type FakeNode = {
  textContent: string;
  hidden: boolean;
  dataset: Record<string, string>;
  style: Record<string, unknown>;
  click(): void;
  focus(): void;
};

function buttonIn(layer: FakeLayer, text: string): FakeNode {
  const found = layer.tags("BUTTON").find((button) => button.textContent === text);
  assert.ok(found, `the guide has no ${text} button`);
  return found;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("the guide has three to five steps that point at real shell controls", () => {
  assert.ok(GUIDE_STEPS.length >= 3 && GUIDE_STEPS.length <= 5);
  dom.document.reset();
  addTargets();
  for (const step of GUIDE_STEPS) {
    assert.ok(step.title.trim().length > 0);
    assert.ok(step.text.trim().length > 0);
    assert.ok(dom.document.querySelector(step.target), `missing target ${step.target}`);
  }
  const ids = GUIDE_STEPS.map((step) => step.id);
  for (const wanted of ["library", "add", "reader"]) {
    assert.ok(ids.includes(wanted as never), `the guide does not point at ${wanted}`);
  }
});

test("the guide shows once per device and marks itself seen at once", () => {
  dom.document.reset();
  addTargets();
  const storage = new FakeStorage();
  assert.equal(guideSeen(storage), false);
  const first = startFirstRunGuide({ storage });
  assert.ok(first, "the first start did not show the guide");
  assert.equal(guideSeen(storage), true);
  assert.equal(storage.getItem(GUIDE_SEEN_KEY), "1");
  const layer = layerOf();
  assert.ok(layer);
  assert.equal(layer.dataset.motionState, "enter");
  assert.equal(layer.dataset.motionVariant, "full");
  assert.equal(layer.tags("H2")[0]?.textContent, GUIDE_STEPS[0]!.title);
  assert.ok(layer.textContent.includes("Step 1 of 4"));
  const spotlight = layer.withClass("guide-spotlight")[0]!;
  assert.equal(spotlight.hidden, false);
  assert.equal(spotlight.style.left, "94px");
  assert.equal(spotlight.style.top, "154px");
  first.destroy();
  assert.equal(layerOf(), null);

  // A second start or a reload with the same storage does not show it again.
  assert.equal(startFirstRunGuide({ storage }), null);
  assert.equal(layerOf(), null);

  // Help can still open it again, even after it was seen.
  const again = showGuide({ storage });
  assert.ok(again);
  assert.ok(layerOf());
  again.destroy();
});

test("the guide can be skipped and leaves after the 120 ms exit", async () => {
  dom.document.reset();
  addTargets();
  const storage = new FakeStorage();
  const guide = startFirstRunGuide({ storage });
  assert.ok(guide);
  const layer = layerOf();
  assert.ok(layer);
  const skip = buttonIn(layer, GUIDE_WORDS.skip);
  skip.click();
  assert.equal(layer.dataset.motionState, "exit");
  assert.ok(layerOf(), "the guide left before the exit motion finished");
  await delay(MOTION.exit.duration + 40);
  assert.equal(layerOf(), null);
  assert.equal(guideSeen(storage), true);
});

test("Next, Back and Finish move through the guide and close it", async () => {
  dom.document.reset();
  addTargets();
  const guide = startFirstRunGuide({ storage: new FakeStorage() });
  assert.ok(guide);
  const layer = layerOf();
  assert.ok(layer);
  const back = buttonIn(layer, GUIDE_WORDS.back);
  assert.equal(back.hidden, true);
  buttonIn(layer, GUIDE_WORDS.next).click();
  assert.equal(layer.tags("H2")[0]?.textContent, GUIDE_STEPS[1]!.title);
  assert.equal(back.hidden, false);
  buttonIn(layer, GUIDE_WORDS.back).click();
  assert.equal(layer.tags("H2")[0]?.textContent, GUIDE_STEPS[0]!.title);

  const next = buttonIn(layer, GUIDE_WORDS.next);
  next.click();
  next.click();
  next.click();
  assert.equal(layer.tags("H2")[0]?.textContent, GUIDE_STEPS[GUIDE_STEPS.length - 1]!.title);
  const finish = buttonIn(layer, GUIDE_WORDS.finish);
  finish.click();
  assert.equal(layer.dataset.motionState, "exit");
  await delay(MOTION.exit.duration + 40);
  assert.equal(layerOf(), null);
  assert.equal(guide.step, GUIDE_STEPS.length - 1);
});

test("Escape skips the guide", async () => {
  dom.document.reset();
  addTargets();
  const guide = startFirstRunGuide({ storage: new FakeStorage() });
  assert.ok(guide);
  dom.document.emit("keydown", { key: "Escape", preventDefault: () => undefined });
  assert.equal(layerOf()?.dataset.motionState, "exit");
  await delay(MOTION.exit.duration + 40);
  assert.equal(layerOf(), null);
});

test("the guide uses the app motion table: 180 ms in, 120 ms out, plain fade for reduced motion", async () => {
  assert.equal(MOTION.enter.duration, 180);
  assert.equal(MOTION.exit.duration, 120);
  const styles = readFileSync(join(src, "styles.css"), "utf8");
  assert.ok(styles.includes("--motion-enter: 180ms"));
  assert.ok(styles.includes("--motion-exit: 120ms"));
  const guideCss = readFileSync(join(src, "guide.css"), "utf8");
  assert.match(guideCss, /data-motion-state="enter"[^}]*animation:\s*motion-row-in var\(--motion-enter\)/);
  assert.match(guideCss, /data-motion-state="exit"[^}]*animation:\s*motion-fade-out var\(--motion-exit\)/);
  assert.match(
    guideCss,
    /data-motion-state="enter"\]\[data-motion-variant="fade"\][^}]*animation-name:\s*motion-fade/,
  );
  assert.match(
    guideCss,
    /data-motion-state="exit"\]\[data-motion-variant="fade"\][^}]*animation-name:\s*motion-fade-out/,
  );

  dom.document.reset();
  addTargets();
  dom.window.reducedMotion = true;
  assert.equal(motionState(), "fade");
  const guide = startFirstRunGuide({ storage: new FakeStorage() });
  assert.ok(guide);
  const layer = layerOf();
  assert.ok(layer);
  assert.equal(layer.dataset.motionVariant, "fade");
  buttonIn(layer, GUIDE_WORDS.skip).click();
  assert.equal(layer.dataset.motionVariant, "fade");
  await delay(MOTION.exit.duration + 40);
  assert.equal(layerOf(), null);
  dom.window.reducedMotion = false;
});

test("Help can open the guide again", async () => {
  dom.document.reset();
  const { helpPage } = await import("../src/pages/help.ts");
  let replayed = 0;
  const handlers = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "replayGuide") {
          return () => {
            replayed += 1;
            showGuide({ storage: new FakeStorage() });
          };
        }
        return () => undefined;
      },
    },
  );
  const page = helpPage({} as never, handlers as never);
  dom.document.body.append(page as never);
  const again = (page as unknown as { tags(tag: string): FakeNode[] })
    .tags("BUTTON")
    .find((button) => button.textContent === "See the guide again");
  assert.ok(again, "Help has no See the guide again button");
  again.click();
  assert.equal(replayed, 1);
  assert.ok(layerOf(), "See the guide again did not show the guide");
  dom.document.querySelector<FakeLayer>(".first-run-guide")?.remove();
});
