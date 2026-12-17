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
    | "notifications"
    | "help"
    | "contact"
    | "account";
  label: string;
  icon: IconName;
  group: "main" | "more";
}

/// The rail entries, in order. Home is always first, and the rest are split
/// into the reading places and the app places.
export const RAIL_ITEMS: RailItem[] = [
  { route: "home", label: "Home", icon: "home", group: "main" },
  { route: "library", label: "Library", icon: "library", group: "main" },
  { route: "store", label: "Store", icon: "store", group: "main" },
  { route: "browser", label: "Browser", icon: "globe", group: "main" },
  { route: "reading", label: "Reading", icon: "chart", group: "main" },
  { route: "settings", label: "Settings", icon: "settings", group: "more" },
  { route: "themes", label: "Themes", icon: "themes", group: "more" },
  { route: "notifications", label: "Notifications", icon: "bell", group: "more" },
  { route: "help", label: "Help", icon: "help", group: "more" },
  { route: "contact", label: "Contact", icon: "mail", group: "more" },
  { route: "account", label: "Account", icon: "person", group: "more" },
];

/// The Admin entry that only a live admin account sees. It leaves the app
/// page for `/admin.html`, which keeps its own server-side guard.
export const ADMIN_NAV_ITEM = {
  label: "Admin",
  icon: "ai" as IconName,
  href: "/admin.html",
};

/// True only when the live `/v1/auth/me` answer names a signed-in admin.
export function adminNavVisible(
  account: { signed_in?: boolean; is_admin?: boolean } | null | undefined,
): boolean {
  return account?.signed_in === true && account?.is_admin === true;
}

/// The hidden Publisher page entry. Only publisher and admin accounts see it;
/// `/publisher.html` keeps its own server-side guard.
export const PUBLISHER_NAV_ITEM = {
  label: "Publisher",
  icon: "store" as IconName,
  href: "/publisher.html",
};

/// True when the live account may publish: a publisher or an admin.
export function publisherNavVisible(
  account: { signed_in?: boolean; is_admin?: boolean; role?: string } | null | undefined,
): boolean {
  return (
    account?.signed_in === true &&
    (account?.is_admin === true || account?.role === "admin" || account?.role === "publisher")
  );
}

/// True when the live account is a publisher only (not an admin).
export function isPublisherOnly(
  account: { signed_in?: boolean; is_admin?: boolean; role?: string } | null | undefined,
): boolean {
  return account?.signed_in === true && account?.is_admin !== true && account?.role === "publisher";
}

/// The rail button that opens the last book, or the file picker.
export const RAIL_READ = {
  label: "Read",
  title: "Open the book you read last",
};

/// The rows of the Library menu in the header of the Library page.
export interface LibraryMenuItem {
  id: "help" | "stats" | "guide" | "admin";
  label: string;
}

export const LIBRARY_MENU_LABEL = "Library menu";

export const LIBRARY_MENU_ITEMS: LibraryMenuItem[] = [
  { id: "help", label: "Help" },
  { id: "stats", label: "Stats" },
  { id: "guide", label: "See the guide again" },
];

/// The Library menu rows for the signed-in account. Only a live admin gets
/// the Admin row, like the rail and the command palette.
export function libraryMenuItems(showAdmin: boolean): LibraryMenuItem[] {
  return showAdmin
    ? [...LIBRARY_MENU_ITEMS, { id: "admin", label: ADMIN_NAV_ITEM.label }]
    : LIBRARY_MENU_ITEMS;
}
