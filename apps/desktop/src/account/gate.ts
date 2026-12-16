// The door of the app: an account, or the sign in screen and nothing else.
//
// The web signs in on `/signin.html` with our own Worker: an email and a
// password, and an HttpOnly session cookie. The desktop window signs in on the
// same card, with the same email and password, through Rust commands that keep
// the session token in the platform secure store. Both keep the shelf in Neon
// under the account; neither keeps a copy on the device.

import { api } from "../api";
import { confirmDialog, messageDialog } from "../controls";
import { live } from "../platform";
import { authMe } from "./browser";
import { signInScreen } from "./screen";
import type { AccountView } from "./types";

/// The desktop account calls the door needs. A test can pass a stand-in.
export interface AccountService {
  account(): Promise<AccountView>;
  accountSignIn(email: string, password: string): Promise<AccountView>;
  accountRegister(email: string, password: string, role?: "reader" | "publisher"): Promise<string>;
}

function plainError(failure: unknown, fallback: string): string {
  if (typeof failure === "string" && failure.trim()) {
    return failure.trim();
  }
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message.trim();
  }
  return fallback;
}

/// The desktop path can be tested with a stand-in service and without a window.
export interface AccountGateOptions {
  windowed?: boolean;
  service?: AccountService;
}

/// Show the door, or answer the account that is already signed in.
export async function enterAccount(
  root: HTMLElement,
  options: AccountGateOptions = {},
): Promise<AccountView | null> {
  if (options.windowed ?? live) {
    const desktop: AccountService = options.service ?? {
      account: () => api.account(),
      accountSignIn: (email, password) => api.accountSignIn(email, password),
      accountRegister: (email, password) => api.accountRegister(email, password),
    };
    let view: AccountView | null = null;
    let notice: string | undefined;
    try {
      view = await desktop.account();
    } catch (failure) {
      notice = plainError(failure, "The account could not be read. Sign in again.");
    }
    if (view?.signed_in) {
      return view;
    }
    return new Promise<AccountView | null>((resolve) => {
      signInScreen(root, {
        notice,
        signIn: (email, password) => desktop.accountSignIn(email, password),
        register: (email, password, role) => desktop.accountRegister(email, password, role ?? "reader"),
        onSignedIn: (account) => {
          if (account) {
            resolve(account);
            return;
          }
          void desktop
            .account()
            .then((next) => resolve(next.signed_in ? next : null))
            .catch(() => resolve(null));
        },
      });
    });
  }

  // The web: the session is a cookie of the shelf service. Without one the
  // browser goes to the sign in page, never to an empty screen.
  const me = await authMe().catch(() => null);
  if (me?.signed_in) {
    return {
      signed_in: true,
      email: me.email,
      user_id: me.user_id,
      is_admin: me.is_admin === true,
      role: me.role,
      storage: { mode: "database", place: "Your Pagefold account", reason: null },
      sentence: "Your account keeps your shelf and your reading, and syncs them between your devices. Pagefold runs in your browser.",
      can_delete_user: true,
    };
  }
  window.location.assign("/signin.html");
  return null;
}

/// Offer the books of an old local shelf, once, after the first sign in.
export async function offerImport(): Promise<void> {
  if (!live) {
    return;
  }
  try {
    const report = await api.accountImportCheck();
    if (!report.found) {
      return;
    }
    const count = report.before;
    const yes = await confirmDialog({
      title: "Bring your old books into your account?",
      text: `${count} ${count === 1 ? "book is" : "books are"} in the old shelf file on this Mac. Pagefold can put them in your account now. It keeps the file as a backup and does not use it again.`,
      confirm: "Bring them in",
      cancel: "Leave them",
    });
    await api.accountImportDismiss();
    if (!yes) {
      return;
    }
    const done = await api.accountImport();
    await messageDialog(
      "Your books are in your account",
      `${done.before} ${done.before === 1 ? "book was" : "books were"} in the old file. Your account has ${done.after} now. The file is still on this Mac, and Pagefold does not use it again.`,
    );
    window.location.reload();
  } catch {
    // Without an old file there is nothing to offer.
  }
}
