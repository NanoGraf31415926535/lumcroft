// Wrap the rail of any shell in the two foldable groups.
//
// The reader, admin and publisher shells each build the rail once. This small
// module moves the existing item controls into the two groups without
// rebuilding them, so their click handlers, links, active flags and bells keep
// working. Late Admin and Publisher links join the More group when they appear,
// and a change of the active page opens that page's group.

import { createBellBadge } from "./notification-bell";
import { railGroupForRoute, type NavGroupId } from "./navigation";
import { createRailGroups } from "./rail-groups";

const enhanced = new WeakSet<HTMLElement>();

function isRailItem(node: Node): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    node.classList.contains("rail-item") &&
    !node.classList.contains("rail-read")
  );
}

function groupForItem(item: HTMLElement): NavGroupId {
  const route = item.dataset.route;
  if (route) {
    const group = railGroupForRoute(route);
    if (group) {
      return group;
    }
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
    return url.pathname === "/" || url.pathname === "/index.html" ? "reading" : "more";
  }
  return railGroupForRoute(page) ?? "more";
}

function activeItem(rail: HTMLElement): HTMLElement | null {
  return rail.querySelector<HTMLElement>('.rail-item[aria-current="page"]');
}

function enhanceRail(rail: HTMLElement): void {
  if (enhanced.has(rail)) {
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
    const headerBadge = createBellBadge("rail-group-badge");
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

function scan(): void {
  const rail = document.querySelector<HTMLElement>("#app .rail");
  if (rail) {
    enhanceRail(rail);
  }
}

const app = document.querySelector<HTMLElement>("#app");
if (app) {
  new MutationObserver(scan).observe(app, { childList: true });
  scan();
}
