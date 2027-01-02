// One icon set for the whole window.
//
// Each name is one path in a 24 by 24 grid. The stroke, the caps, the joins and
// the size live in `icon`, so every icon looks like the others. To change an
// icon, change its path here and it changes in the rail, the pages, the buttons
// and the reader.

export type IconName =
  | "home"
  | "menu"
  | "library"
  | "store"
  | "settings"
  | "themes"
  | "help"
  | "mail"
  | "chart"
  | "person"
  | "users"
  | "emptyBooks"
  | "emptyReading"
  | "read"
  | "search"
  | "ai"
  | "plus"
  | "minus"
  | "close"
  | "back"
  | "forward"
  | "bookmark"
  | "note"
  | "highlight"
  | "globe"
  | "translate"
  | "refresh"
  | "star"
  | "check"
  | "listen"
  | "play"
  | "pause"
  | "rewind"
  | "forwardTen"
  | "previous"
  | "next"
  | "replay"
  | "share"
  | "copy"
  | "bell";

export const ICON_PATHS: Record<IconName, string> = {
  home: "M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z",
  menu: "M4 7h16M4 12h16M4 17h16",
  library: "M3 5h18M3 12.5h18M3 19.5h18M7.5 5v7.5M16.5 12.5v7",
  store: "M5.5 8h13l-1 12h-11zM9 8V6.5a3 3 0 0 1 6 0V8",
  settings: "M4 7.5h5M13 7.5h7M4 16.5h3M11 16.5h9M12 4.5v6M8 14v5",
  themes: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 3.5v17",
  help: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9.7 9.4a2.4 2.4 0 1 1 3.4 2.2c-.8.4-1.1 1-1.1 1.9v.4M12 17.3v.1",
  mail: "M3.5 6h17v12h-17zM4 6.5l8 6 8-6",
  chart: "M4 20h16M7.5 17v-4.5M12 17V8.5M16.5 17v-7",
  person:
    "M12 4.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4.5 20.5a7.5 7.5 0 0 1 15 0",
  users:
    "M9 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM2.5 20a6.5 6.5 0 0 1 13 0M16 11a2.6 2.6 0 1 0 0-5.2M17 14.2a5.5 5.5 0 0 1 4.5 5.3",
  emptyBooks:
    "M3 20.5h18M4.5 20.5V10h3.5v10.5M9.5 20.5V7.5h3.5v13M14.5 20.5V11h3.5v9.5M5.5 12.5h1.5M10.5 10h1.5M15.5 13h1.5",
  emptyReading:
    "M3 18.5c2.6-1.2 5.2-1.3 8.5 0 3.3-1.3 5.9-1.2 8.5 0M3 18.5V5.5c2.6-1.2 5.2-1.3 8.5 0v13c-3.3-1.3-5.9-1.2-8.5 0M11.5 5.5c3.3-1.3 5.9-1.2 8.5 0v13c-2.6-1.2-5.2-1.3-8.5 0M14 16v-1.5M16.5 16v-3M19 16v-2",
  read: "M12 6.5C10.2 5.1 7.8 4.5 4.5 4.5v13c3.3 0 5.7.6 7.5 2 1.8-1.4 4.2-2 7.5-2v-13c-3.3 0-5.7.6-7.5 2zM12 6.5v13",
  search: "M10.5 3.5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM15.6 15.6 21 21",
  ai: "M11 4l1.6 4.4L17 10l-4.4 1.6L11 16l-1.6-4.4L5 10l4.4-1.6zM18.5 3v4M16.5 5h4M18.5 16v4M16.5 18h4",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "M6 6 18 18M18 6 6 18",
  back: "M15 4.5 7.5 12l7.5 7.5",
  forward: "M9 4.5 16.5 12 9 19.5",
  bookmark: "M7 4h10v16l-5-3.5L7 20z",
  note: "M6 3.5h8l4 4V20.5H6zM14 3.5v4h4M9 12h6M9 16h4",
  highlight: "M4 20.5h16M7.5 17 16 8.5l-2-2L5.5 15zM15 5.5 17.5 3l3 3L18 8.5",
  globe:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.2 2.3 3.4 5.3 3.4 8.5s-1.2 6.2-3.4 8.5c-2.2-2.3-3.4-5.3-3.4-8.5S9.8 5.8 12 3.5z",
  translate: "M4 19 8.5 5 13 19M6 14.2h5M14.5 16h6M17.8 13.3 20.5 16l-2.7 2.7",
  refresh: "M20 12a8 8 0 1 1-2.6-5.9M20 3.5V8h-4.5",
  star: "M12 3.8 14.55 9 20.3 9.84 16.14 13.89 17.12 19.61 12 17 6.88 19.61 7.86 13.89 3.7 9.84 9.45 9z",
  check: "M5 12.5 9.5 17 19 7",
  listen: "M4 9.5h3.5L12 5.5v13L7.5 14.5H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11",
  play: "M8 5.5 18.5 12 8 18.5z",
  pause: "M8.5 5.5v13M15.5 5.5v13",
  rewind: "M11 6 4.5 12 11 18zM20 6l-6.5 6 6.5 6z",
  forwardTen: "M20 5v14M4 6l8 6-8 6z",
  previous: "M6 5v14M18 6l-8 6 8 6z",
  next: "M18 5v14M6 6l8 6-8 6z",
  replay: "M4 12a8 8 0 1 1 2.6 5.9M4 20.5V16h4.5",
  share: "M12 15V4M8 7.5 12 3.5l4 4M5 13v6.5h14V13",
  copy: "M9 8.5h10.5V20H9zM5 15.5V4h10.5v4.5",
  bell: "M6 9.5a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6zM10 19.5a2 2 0 0 0 4 0",
};

/// The four sizes in the app. An icon is drawn at 16 in a button or a field,
/// 20 in the rail, 24 in a page header and 32 in an empty state. A test keeps
/// every call to one of these.
export const ICON_SIZE = {
  inline: 16,
  rail: 20,
  header: 24,
  feature: 32,
} as const;

export interface IconOptions {
  /** The box the icon is drawn in, in pixels. Default 16. */
  size?: number;
  className?: string;
}

/** One icon: same grid, same stroke and same caps for every name. */
export function icon(name: IconName, options: IconOptions = {}): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const size = options.size ?? ICON_SIZE.inline;
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", options.className ? `icon ${options.className}` : "icon");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICON_PATHS[name]);
  svg.append(path);
  return svg;
}
