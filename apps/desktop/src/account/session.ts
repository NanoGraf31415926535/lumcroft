// Who is signed in, for the public pages of the site.
//
// The public pages read the session from the same place the app does: the
// HttpOnly cookie on the web, the secure store in the desktop window. One
// reader keeps the site header in step with the real session instead of
// guessing from the page.

import { live } from "../platform";
import { authMe } from "./browser";

export interface SiteSession {
  signed_in: boolean;
  /// The name to show in the header: the display name, or the email when the
  /// account has no display name.
  name: string | null;
}

/// The session of the person at the window. A failure reads as signed out so
/// a visitor still sees the two sign in buttons.
export async function siteSession(): Promise<SiteSession> {
  try {
    if (live) {
      // Loaded only in the desktop window, so the web first load stays light.
      const { api } = await import("../api");
      const account = await api.account();
      return {
        signed_in: account.signed_in === true,
        name: account.email ?? null,
      };
    }
    const me = await authMe();
    const name = me.display_name || me.email || null;
    return { signed_in: me.signed_in === true, name };
  } catch {
    return { signed_in: false, name: null };
  }
}
