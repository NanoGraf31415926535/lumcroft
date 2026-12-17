// The two foldable groups of the rail.
//
// One group is open at a time. Tapping a group header folds that group open or
// shut. The current page's group wins on load, then the remembered group, then
// Reading. The fold uses the app's own chevron and a short height/opacity
// animation; reduced motion turns it into a fade or no movement at all.

import "./rail-groups.css";
import { icon, ICON_SIZE } from "./icons";
import { MOTION, motionState } from "./motion";
import {
  RAIL_GROUPS,
  initialRailGroup,
  rememberRailGroup,
  type NavGroupId,
} from "./navigation";

export interface RailGroupView {
  id: NavGroupId;
  section: HTMLElement;
  header: HTMLButtonElement;
  chevron: HTMLElement;
  panel: HTMLElement;
  items: HTMLElement;
}

export interface RailGroupsOptions {
  /// The group of the page that is showing, or null when the page is outside
  /// both groups (book details, folder books, stats).
  pageGroup: NavGroupId | null;
}

export interface RailGroupsHandle {
  /// The wrapper that holds both group sections.
  element: HTMLElement;
  /// The two groups, keyed by id.
  views: Record<NavGroupId, RailGroupView>;
  /// Put an unread badge in a group header (used by the Reading group).
  addHeaderBadge(group: NavGroupId, badge: HTMLElement): void;
  /// Open one group and close the other. Remembers the choice.
  openGroup(group: NavGroupId): void;
  /// Flip a group open or shut.
  toggleGroup(group: NavGroupId): void;
  /// Open the group of a new page. A null page group leaves the rail as it is.
  setPageGroup(group: NavGroupId | null): void;
  /// The group that is open now, or null when both are shut.
  currentGroup(): NavGroupId | null;
}

interface RunningAnimation {
  cancel: () => void;
}

/// Create the two foldable rail groups. The caller appends the returned
/// wrapper to the rail and adds the item controls to `views[id].items`.
export function createRailGroups(options: RailGroupsOptions): RailGroupsHandle {
  const element = document.createElement("div");
  element.className = "rail-groups";

  const views = {} as Record<NavGroupId, RailGroupView>;
  const tokens: Record<NavGroupId, number> = { reading: 0, more: 0 };
  const running = new Map<NavGroupId, RunningAnimation>();
  let open: NavGroupId | null = null;

  const clearPanelStyle = (panel: HTMLElement) => {
    panel.style.height = "";
    panel.style.opacity = "";
  };

  const cancelAnimation = (id: NavGroupId): number => {
    tokens[id] += 1;
    const current = running.get(id);
    if (current) {
      running.delete(id);
      try {
        current.cancel();
      } catch {
        // The animation already ended.
      }
    }
    return tokens[id];
  };

  type PanelAnimation = {
    cancel?: () => void;
    finished?: Promise<unknown>;
  };

  const playPanelAnimation = (
    view: RailGroupView,
    frames: Keyframe[],
    timing: KeyframeAnimationOptions,
    token: number,
    onDone: () => void,
  ) => {
    if (typeof view.panel.animate !== "function") {
      onDone();
      return;
    }
    const raw = view.panel.animate(frames, { ...timing, fill: "both" }) as unknown as PanelAnimation;
    let settled = false;
    const cancel = () => {
      raw.cancel?.();
    };
    running.set(view.id, { cancel });
    const settle = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (running.get(view.id)?.cancel === cancel) {
        running.delete(view.id);
      }
      if (tokens[view.id] !== token) {
        return;
      }
      onDone();
      try {
        raw.cancel?.();
      } catch {
        // The animation already ended.
      }
    };
    if (raw.finished && typeof raw.finished.then === "function") {
      raw.finished.then(settle, settle);
    } else {
      settle();
    }
  };

  const motionForFold = (): "full" | "fade" | "off" => {
    const state = motionState();
    if (state === "full" && document.documentElement.dataset.reduceMotion === "true") {
      return "off";
    }
    return state;
  };

  const openView = (view: RailGroupView, animate: boolean) => {
    const token = cancelAnimation(view.id);
    view.section.dataset.open = "true";
    view.header.setAttribute("aria-expanded", "true");
    view.panel.removeAttribute("inert");
    view.panel.removeAttribute("aria-hidden");
    view.panel.hidden = false;
    clearPanelStyle(view.panel);
    if (!animate) {
      return;
    }
    const state = motionForFold();
    if (state === "off") {
      return;
    }
    if (state === "fade") {
      playPanelAnimation(
        view,
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: MOTION.enter.duration, easing: MOTION.enter.easing },
        token,
        () => clearPanelStyle(view.panel),
      );
      return;
    }
    const height = view.panel.scrollHeight || view.panel.getBoundingClientRect().height;
    if (height <= 0) {
      return;
    }
    view.panel.style.height = "0px";
    view.panel.style.opacity = "0";
    playPanelAnimation(
      view,
      [
        { height: "0px", opacity: 0 },
        { height: `${height}px`, opacity: 1 },
      ],
      { duration: MOTION.move.duration, easing: MOTION.move.easing },
      token,
      () => clearPanelStyle(view.panel),
    );
  };

  const closeView = (view: RailGroupView, animate: boolean) => {
    const token = cancelAnimation(view.id);
    view.section.dataset.open = "false";
    view.header.setAttribute("aria-expanded", "false");
    view.panel.setAttribute("inert", "");
    view.panel.setAttribute("aria-hidden", "true");
    const hideNow = () => {
      view.panel.hidden = true;
      clearPanelStyle(view.panel);
    };
    if (!animate) {
      hideNow();
      return;
    }
    const state = motionForFold();
    if (state === "off" || typeof view.panel.animate !== "function") {
      hideNow();
      return;
    }
    if (state === "fade") {
      playPanelAnimation(
        view,
        [{ opacity: 1 }, { opacity: 0 }],
        { duration: MOTION.exit.duration, easing: MOTION.exit.easing },
        token,
        hideNow,
      );
      return;
    }
    const height = view.panel.getBoundingClientRect().height || view.panel.scrollHeight;
    if (height <= 0) {
      hideNow();
      return;
    }
    clearPanelStyle(view.panel);
    view.panel.style.height = `${height}px`;
    view.panel.style.opacity = "1";
    playPanelAnimation(
      view,
      [
        { height: `${height}px`, opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      { duration: MOTION.exit.duration, easing: MOTION.exit.easing },
      token,
      hideNow,
    );
  };

  const showGroup = (id: NavGroupId, animate: boolean) => {
    if (open === id) {
      rememberRailGroup(id);
      return;
    }
    const previous = open;
    open = id;
    if (previous) {
      closeView(views[previous], animate);
    }
    openView(views[id], animate);
    rememberRailGroup(id);
  };

  for (const group of RAIL_GROUPS) {
    const section = document.createElement("section");
    section.className = "rail-group";
    section.dataset.group = group.id;
    section.dataset.open = "false";

    const header = document.createElement("button");
    header.type = "button";
    header.className = "rail-group-header";
    header.dataset.group = group.id;
    header.setAttribute("aria-controls", `rail-group-${group.id}`);
    header.setAttribute("aria-expanded", "false");

    const label = document.createElement("span");
    label.className = "rail-group-label";
    label.textContent = group.label;

    const chevron = document.createElement("span");
    chevron.className = "rail-group-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(icon("forward", { size: ICON_SIZE.inline }));

    header.append(label, chevron);

    const panel = document.createElement("div");
    panel.className = "rail-group-panel";
    panel.id = `rail-group-${group.id}`;
    panel.hidden = true;
    panel.setAttribute("inert", "");
    panel.setAttribute("aria-hidden", "true");

    const items = document.createElement("div");
    items.className = "rail-group-items";
    panel.append(items);
    section.append(header, panel);
    element.append(section);

    views[group.id] = { id: group.id, section, header, chevron, panel, items };

    header.addEventListener("click", () => {
      if (open === group.id) {
        open = null;
        closeView(views[group.id], true);
      } else {
        showGroup(group.id, true);
      }
    });
  }

  const start = initialRailGroup(options.pageGroup);
  rememberRailGroup(start);
  open = start;
  openView(views[start], false);

  return {
    element,
    views,
    addHeaderBadge(group, badge) {
      const view = views[group];
      view.header.insertBefore(badge, view.chevron);
    },
    openGroup(group) {
      showGroup(group, true);
    },
    toggleGroup(group) {
      if (open === group) {
        open = null;
        closeView(views[group], true);
      } else {
        showGroup(group, true);
      }
    },
    setPageGroup(group) {
      if (group !== null && open !== group) {
        showGroup(group, true);
      }
    },
    currentGroup() {
      return open;
    },
  };
}
