// The door of the app: an account, or the sign in screen and nothing else.
//
// The web signs in on `/signin.html` with our own Worker: an email and a
// password, and an HttpOnly session cookie. The window signs in through the
// system browser and comes back with a deep link. Both keep the shelf in Neon
// under the account; neither keeps a copy on the device.

import { api } from "../api";
import { confirmDialog, messageDialog } from "../controls";
import { live } from "../platform";
import { authMe } from "./browser";
import { signInScreen } from "./screen";
import type { AccountView } from "./types";
import { signedOut } from "./types";

/// Show the door, or answer the account that is already signed in.
export async function enterAccount(root: HTMLElement): Promise<AccountView | null> {
  if (live) {
    let view: AccountView;
    try {
      view = await api.account();
    } catch (failure) {
      view = signedOut();
      signInScreen(root, {
        onSignedIn: () => window.location.reload(),
        onDesktopSignIn: async () => {
          await api.accountSignIn();
        },
        notice:
          failure instanceof Error
            ? failure.message
            : "The account could not be read. Sign in again.",
      });
      return null;
    }
    if (view.signed_in) {
      return view;
    }
    signInScreen(root, {
      onSignedIn: () => window.location.reload(),
      onDesktopSignIn: async () => {
        await api.accountSignIn();
      },
    });
    // The Rust side tells the page when the deep link brings the account back.
    void api.onAccountChanged((next) => {
      if (next.signed_in) {
        window.location.reload();
      }
    });
    return null;
  }

  // The web: the session is a cookie of the shelf service. Without one the
  // browser goes to the sign in page, never to an empty screen.
  const me = await authMe().catch(() => null);
  if (me?.signed_in) {
    return {
      signed_in: true,
      email: me.email,
      user_id: me.user_id,
      storage: { mode: "database", place: "Neon Postgres", reason: null },
      sentence: "Your shelf is in your account.",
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
