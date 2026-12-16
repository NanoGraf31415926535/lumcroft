// The account, in the words that a page shows.
//
// The desktop answers from the Rust side. The web answers from our own sign in.
// Both give the same shape, so one screen draws both.

/// The signed in account, or the fact that there is none.
export interface AccountView {
  signed_in: boolean;
  email: string | null;
  user_id: string | null;
  /// True when the live account is on the admin list in `pagefold_users`.
  is_admin: boolean;
  /// reader, publisher or admin. Read from the live account answer.
  role?: "reader" | "publisher" | "admin" | string;
  /// Where the shelf lives for this account.
  storage: { mode: string; place: string; reason: string | null };
  /// One sentence about the shelf.
  sentence: string;
  /// True when the Worker deletes the account itself.
  can_delete_user: boolean | null;
}

/// What deleting the account did.
export interface DeleteReport {
  shelf_erased: boolean;
  /// True when the account itself was deleted, false when it was not, null
  /// when the answer did not say.
  user_deleted: boolean | null;
  message: string;
}

/// What the first sign in did with an old local shelf.
export interface ImportReport {
  found: boolean;
  /// Books in the old file before the upload.
  before: number;
  /// Books in the account after the upload.
  after: number;
  imported: number;
  message: string;
}

/// An account that is not signed in.
export function signedOut(): AccountView {
  return {
    signed_in: false,
    email: null,
    user_id: null,
    is_admin: false,
    role: "reader",
    storage: { mode: "none", place: "", reason: "No account is signed in." },
    sentence: "Sign in to use Pagefold.",
    can_delete_user: null,
  };
}
