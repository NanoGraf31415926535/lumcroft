// The fixed places and menu rows of the shell.
//
// The rail, the Library menu and the manual read this one list, so a name in
// the manual and a name on a button cannot drift apart.

import type { IconName } from "./icons";

export type NavGroupId = "reading" | "more";

export interface RailGroup {
  id: NavGroupId;
  label: string;
}

/// The two foldable groups of the rail, in order. Reading is open by default.
export const RAIL_GROUPS: RailGroup[] = [
  { id: "reading", label: "Reading" },
  { id: "more", label: "More" },
];

export const DEFAULT_RAIL_GROUP: NavGroupId = "reading";
export const RAIL_GROUP_STORAGE_KEY = "pagefold.rail-group";

export interface RailItem {
  route:
    | "home"
    | "library"
    | "browser"
    | "reading"
    | "store"
    | "fanbases"
    | "settings"
    | "themes"
    | "notifications"
    | "account";
  label: string;
  icon: IconName;
  group: NavGroupId;
}

/// The rail entries, in order. The reading group holds the book places and the
/// public places (Home, Store and Fanbases); the more group holds the account
/// and app places.
export const RAIL_ITEMS: RailItem[] = [
  { route: "home", label: "Home", icon: "home", group: "reading" },
  { route: "library", label: "Library", icon: "library", group: "reading" },
  { route: "store", label: "Store", icon: "store", group: "reading" },
  { route: "fanbases", label: "Fanbases", icon: "users", group: "reading" },
  { route: "browser", label: "Browser", icon: "globe", group: "reading" },
  { route: "reading", label: "Reading", icon: "chart", group: "reading" },
  { route: "notifications", label: "Notifications", icon: "bell", group: "reading" },
  { route: "settings", label: "Settings", icon: "settings", group: "more" },
  { route: "themes", label: "Themes", icon: "themes", group: "more" },
  { route: "account", label: "Account", icon: "person", group: "more" },
];

/// The group that holds a rail route, or null when the page is not in the rail.
export function railGroupForRoute(route: string): NavGroupId | null {
  return RAIL_ITEMS.find((item) => item.route === route)?.group ?? null;
}

function isRailGroup(value: unknown): value is NavGroupId {
  return value === "reading" || value === "more";
}

function railGroupStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/// The last group the reader opened, if the browser kept it.
export function rememberedRailGroup(
  storage: Pick<Storage, "getItem"> | null = railGroupStorage(),
): NavGroupId | null {
  if (!storage) {
    return null;
  }
  try {
    const value = storage.getItem(RAIL_GROUP_STORAGE_KEY);
    return isRailGroup(value) ? value : null;
  } catch {
    return null;
  }
}

/// Keep the group the reader opened for the next visit.
export function rememberRailGroup(
  group: NavGroupId,
  storage: Pick<Storage, "setItem"> | null = railGroupStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(RAIL_GROUP_STORAGE_KEY, group);
  } catch {
    // A browser that refuses local storage still gets the default group.
  }
}

/// The group to open first. The current page's group wins over the remembered
/// one; a page outside both groups opens the remembered group, or Reading.
export function initialRailGroup(
  pageGroup: NavGroupId | null,
  storage: Pick<Storage, "getItem"> | null = railGroupStorage(),
): NavGroupId {
  return pageGroup ?? rememberedRailGroup(storage) ?? DEFAULT_RAIL_GROUP;
}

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
  id: "guide" | "check" | "admin";
  label: string;
}

export const LIBRARY_MENU_LABEL = "Library menu";

// Stats and Reading are one page now; the rail holds Reading.
export const LIBRARY_MENU_ITEMS: LibraryMenuItem[] = [
  { id: "guide", label: "See the guide again" },
  { id: "check", label: "Check for updates" },
];

/// The Library menu rows for the signed-in account. Only a live admin gets
/// the Admin row, like the rail and the command palette.
export function libraryMenuItems(showAdmin: boolean): LibraryMenuItem[] {
  return showAdmin
    ? [...LIBRARY_MENU_ITEMS, { id: "admin", label: ADMIN_NAV_ITEM.label }]
    : LIBRARY_MENU_ITEMS;
}
