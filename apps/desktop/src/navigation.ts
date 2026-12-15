// The fixed places and menu rows of the shell.
//
// The rail, the Library menu and the manual read this one list, so a name in
// the manual and a name on a button cannot drift apart.

import type { IconName } from "./icons";

export interface RailItem {
  route:
    | "home"
    | "library"
    | "browser"
    | "reading"
    | "store"
    | "settings"
    | "themes"
    | "help"
    | "account";
  label: string;
  icon: IconName;
}

/// The rail entries, in order, for the sidebar and the phone bottom bar.
export const RAIL_ITEMS: RailItem[] = [
  { route: "home", label: "Home", icon: "home" },
  { route: "library", label: "Library", icon: "library" },
  { route: "browser", label: "Browser", icon: "globe" },
  { route: "reading", label: "Reading", icon: "chart" },
  { route: "store", label: "Store", icon: "store" },
  { route: "settings", label: "Settings", icon: "settings" },
  { route: "themes", label: "Themes", icon: "themes" },
  { route: "help", label: "Help", icon: "help" },
  { route: "account", label: "Account", icon: "person" },
];

/// The rail button that opens the last book, or the file picker.
export const RAIL_READ = {
  label: "Read",
  title: "Open the book you read last",
};

/// The rows of the Library menu in the header of the Library page.
export interface LibraryMenuItem {
  id: "help" | "stats" | "guide";
  label: string;
}

export const LIBRARY_MENU_LABEL = "Library menu";

export const LIBRARY_MENU_ITEMS: LibraryMenuItem[] = [
  { id: "help", label: "Help" },
  { id: "stats", label: "Stats" },
  { id: "guide", label: "See the guide again" },
];
