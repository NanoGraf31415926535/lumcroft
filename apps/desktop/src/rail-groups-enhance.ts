// Wrap the rail of any shell in the two foldable groups.
//
// The reader, admin and publisher shells each build the rail once. This small
// module moves the existing item controls into the two groups without
// rebuilding them, so their click handlers, links, active flags and bells keep
// working. Late Admin and Publisher links join the More group when they appear,
// and a change of the active page opens that page's group.
//
// The same enhancer puts the app footer at the end of the main area in every
// shell. The reader shell replaces its view on every route, so a child watcher
// puts the footer back after each paint.

import { createAppFooter } from "./app-footer";

type RailGroup = "reading" | "more";

const READING_PAGES = new Set([
  "home",
  "library",
  "store",
  "fanbases",
  "browser",
  "reading",
  "notifications",
]);

const pending = new WeakSet<HTMLElement>();
const enhanced = new WeakSet<HTMLElement>();

function isRailItem(node: Node): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    node.classList.contains("rail-item") &&
    !node.classList.contains("rail-read")
  );
}

function groupForPage(page: string): RailGroup {
  return READING_PAGES.has(page) ? "reading" : "more";
}

function groupForItem(item: HTMLElement): RailGroup {
  const route = item.dataset.route;
  if (route) {
    return groupForPage(route);
  }
  const href = item.getAttribute("href") ?? "";
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return "more";
  }
  const page = url.searchParams.get("page");
  if (!page) {
    return url.pathname === "/" ||
    url.pathname === "/index.html" ||
    url.pathname === "/funbases.html"
    ? "reading"
    : "more";
  }
  return groupForPage(page);
}

function activeItem(rail: HTMLElement): HTMLElement | null {
  return rail.querySelector<HTMLElement>('.rail-item[aria-current="page"]');
}

async function enhanceRail(rail: HTMLElement): Promise<void> {
  if (enhanced.has(rail) || pending.has(rail)) {
    return;
  }
  if (!Array.from(rail.children).some(isRailItem)) {
    return;
  }
  pending.add(rail);
  let createRailGroups: typeof import("./rail-groups").createRailGroups;
  try {
    ({ createRailGroups } = await import("./rail-groups"));
  } finally {
    pending.delete(rail);
  }
  if (!rail.isConnected || enhanced.has(rail)) {
    return;
  }
  const items = Array.from(rail.children).filter(isRailItem);
  if (items.length === 0) {
    return;
  }
  enhanced.add(rail);

  const active = activeItem(rail);
  let lastActive: HTMLElement | null = active;
  const groups = createRailGroups({ pageGroup: active ? groupForItem(active) : null });
  const first = items[0]!;
  rail.insertBefore(groups.element, first);
  for (const item of items) {
    groups.views[groupForItem(item)].items.append(item);
  }

  const notificationsItem = items.find(
    (item) => groupForItem(item) === "reading" && item.querySelector(".rail-badge"),
  );
  const sourceBadge = notificationsItem?.querySelector<HTMLElement>(".rail-badge") ?? null;
  if (sourceBadge) {
    const headerBadge = document.createElement("span");
    headerBadge.className = "rail-group-badge";
    headerBadge.hidden = true;
    groups.addHeaderBadge("reading", headerBadge);
    const copy = () => {
      headerBadge.hidden = sourceBadge.hidden;
      headerBadge.textContent = sourceBadge.textContent;
    };
    new MutationObserver(copy).observe(sourceBadge, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    copy();
  }

  const observer = new MutationObserver((mutations) => {
    let checkActive = false;
    for (const mutation of mutations) {
      if (mutation.type === "childList") {
        for (const node of mutation.addedNodes) {
          if (isRailItem(node) && !node.closest(".rail-group")) {
            groups.views[groupForItem(node)].items.append(node);
            checkActive = true;
          }
        }
      } else if (mutation.type === "attributes" && mutation.attributeName === "aria-current") {
        checkActive = true;
      }
    }
    if (!checkActive) {
      return;
    }
    const next = activeItem(rail);
    if (next === lastActive) {
      return;
    }
    lastActive = next;
    if (next) {
      groups.setPageGroup(groupForItem(next));
    }
  });
  observer.observe(rail, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-current"],
  });
  rail.dataset.railGroups = "true";
}

const footerMains = new WeakSet<HTMLElement>();

function ensureFooter(main: HTMLElement): void {
  main.classList.add("has-app-footer");
  if (Array.from(main.children).some((child) => child.classList.contains("app-footer"))) {
    return;
  }
  main.append(createAppFooter());
}

function watchMain(main: HTMLElement): void {
  if (footerMains.has(main)) {
    return;
  }
  footerMains.add(main);
  new MutationObserver(() => ensureFooter(main)).observe(main, { childList: true });
  ensureFooter(main);
}

function scan(): void {
  const rail = document.querySelector<HTMLElement>("#app .rail");
  if (rail) {
    void enhanceRail(rail);
  }
  const main = document.querySelector<HTMLElement>("#app .shell > main");
  if (main) {
    watchMain(main);
  }
}

const app = document.querySelector<HTMLElement>("#app");
if (app) {
  new MutationObserver(scan).observe(app, { childList: true });
  scan();
}
