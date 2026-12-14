// The account, in the words that a page shows.
//
// The desktop answers from the Rust side. The web answers from Clerk directly.
// Both give the same shape, so one screen draws both.

/// The signed in account, or the fact that there is none.
export interface AccountView {
  signed_in: boolean;
  email: string | null;
  user_id: string | null;
  /// Where the shelf lives for this account.
  storage: { mode: string; place: string; reason: string | null };
  /// One sentence about the shelf.
  sentence: string;
  /// True when the Worker can delete the Clerk user too.
  can_delete_user: boolean | null;
}

/// What deleting the account did.
export interface DeleteReport {
  shelf_erased: boolean;
  /// True when Clerk deleted the user, false when Clerk refused, null when the
  /// Worker has no secret key to ask Clerk with.
  clerk_user_deleted: boolean | null;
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
    storage: { mode: "none", place: "", reason: "No account is signed in." },
    sentence: "Sign in to use Pagefold.",
    can_delete_user: null,
  };
}
