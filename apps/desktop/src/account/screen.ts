// The door: the sign in screen, the sign up screen and the account page.
//
// The screens use the app's own colours, type and controls. A phone shows one
// column; a wide window shows the same card with more air around it. Nothing
// here draws a Clerk widget: Clerk only does the work behind the buttons.

import { confirmDialog } from "../controls";
import type * as Desktop from "../desktop-api";
import { live } from "../platform";

type Api = typeof Desktop.desktopApi;
import {
  accountOf,
  clerkNow,
  deleteWebAccount,
  loadClerk,
  signInWithPassword,
  signInWithProvider,
  signOutOfClerk,
  signUpWithPassword,
  socialProviders,
  verifySignUpCode,
} from "./clerk";
import type { AccountView, DeleteReport } from "./types";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function field(label: string, type: string, autocomplete: string): HTMLInputElement {
  const input = el("input", "account-input");
  input.type = type;
  input.setAttribute("autocomplete", autocomplete);
  input.setAttribute("aria-label", label);
  input.placeholder = label;
  input.spellcheck = false;
  return input;
}

function button(label: string, kind: "primary" | "quiet" | "danger" = "primary"): HTMLButtonElement {
  const node = el("button", `button ${kind} account-button`);
  node.type = "button";
  node.textContent = label;
  return node;
}

interface SignInOptions {
  /// Called when the account is ready, so the app can open the shelf.
  onSignedIn: () => void;
  /// Desktop only: open Clerk's hosted page in the system browser.
  onDesktopSignIn?: () => Promise<void>;
  /// A sentence that came from the Worker or from Clerk.
  notice?: string | null;
}

/// The whole door: sign in, sign up, or a plain sentence about this build.
export function signInScreen(root: HTMLElement, options: SignInOptions): void {
  const shell = el("div", "account-gate");
  const card = el("div", "account-card");
  const mark = el("p", "account-mark", "Pagefold");
  const line = el("p", "account-line", "Your books live in your account.");
  const error = el("p", "account-error");
  error.hidden = true;
  card.append(mark, line);

  const say = (text: string | null) => {
    if (!text) {
      error.hidden = true;
      error.textContent = "";
      return;
    }
    error.hidden = false;
    error.textContent = text;
  };
  if (options.notice) {
    say(options.notice);
  }

  if (options.onDesktopSignIn) {
    const open = button("Open the sign-in page");
    open.addEventListener("click", () => {
      open.disabled = true;
      void options
        .onDesktopSignIn?.()
        .then(() => {
          say("Finish in your browser. Pagefold opens again when you are signed in.");
        })
        .catch((failure: unknown) => {
          say(failure instanceof Error ? failure.message : "The sign-in page did not open.");
        })
        .finally(() => {
          open.disabled = false;
        });
    });
    const note = el(
      "p",
      "account-note",
      "Pagefold opens Clerk's sign-in page in your browser, then comes back to this window.",
    );
    card.append(open, note);
    shell.append(card);
    root.replaceChildren(shell);
    return;
  }

  // The web: Clerk's JavaScript SDK, with our own fields and buttons.
  void loadClerk()
    .then(async (clerk) => {
      if (!clerk) {
        card.append(
          el(
            "p",
            "account-note",
            "This build has no Clerk key, so nobody can sign in. Set VITE_CLERK_PUBLISHABLE_KEY and build again.",
          ),
        );
        shell.append(card);
        root.replaceChildren(shell);
        return;
      }
      if (clerk.session) {
        options.onSignedIn();
        return;
      }

      const email = field("Email", "email", "username");
      const password = field("Password", "password", "current-password");
      const confirm = field("Password again", "password", "new-password");
      confirm.hidden = true;
      const code = field("Code from the email", "text", "one-time-code");
      code.hidden = true;
      const submit = button("Sign in");
      const other = el("button", "account-link");
      other.type = "button";
      other.textContent = "New here? Create an account";
      let creating = false;
      let verifying = false;

      const reset = () => {
        submit.disabled = false;
        submit.textContent = creating ? "Create account" : "Sign in";
        other.textContent = creating ? "I already have an account" : "New here? Create an account";
        confirm.hidden = !creating;
        email.hidden = verifying;
        password.hidden = verifying;
        confirm.hidden = verifying || !creating;
        code.hidden = !verifying;
        other.hidden = verifying;
      };

      submit.addEventListener("click", () => {
        say(null);
        submit.disabled = true;
        const emailValue = email.value.trim();
        if (verifying) {
          void verifySignUpCode(code.value)
            .then(() => options.onSignedIn())
            .catch((failure: unknown) => {
              say(failure instanceof Error ? failure.message : "The code was not accepted.");
              submit.disabled = false;
            });
          return;
        }
        if (!emailValue || !password.value) {
          say("Add your email address and your password.");
          submit.disabled = false;
          return;
        }
        if (creating && password.value !== confirm.value) {
          say("The two passwords are not the same.");
          submit.disabled = false;
          return;
        }
        const work = creating
          ? signUpWithPassword(emailValue, password.value)
          : signInWithPassword(emailValue, password.value);
        void work
          .then((answer) => {
            if (answer === "verify") {
              verifying = true;
              submit.textContent = "Finish";
              reset();
              submit.disabled = false;
              say("Clerk sent a code to your email. Enter it to finish.");
              return;
            }
            options.onSignedIn();
          })
          .catch((failure: unknown) => {
            say(failure instanceof Error ? failure.message : "That sign in did not work.");
            submit.disabled = false;
          });
      });

      other.addEventListener("click", () => {
        creating = !creating;
        verifying = false;
        email.value = "";
        password.value = "";
        confirm.value = "";
        code.value = "";
        say(null);
        reset();
        submit.disabled = false;
      });

      card.append(email, password, confirm, code, submit, other);

      const providers = socialProviders(clerk);
      for (const provider of providers) {
        const name = provider.charAt(0).toUpperCase() + provider.slice(1);
        const social = button(`Continue with ${name}`, "quiet");
        social.addEventListener("click", () => {
          say(null);
          void signInWithProvider(provider).catch((failure: unknown) => {
            say(failure instanceof Error ? failure.message : "That sign in did not start.");
          });
        });
        card.append(social);
      }
      reset();
      shell.append(card);
      root.replaceChildren(shell);
    })
    .catch((failure: unknown) => {
      card.append(
        el("p", "account-error", failure instanceof Error ? failure.message : "Clerk did not load."),
      );
      shell.append(card);
      root.replaceChildren(shell);
    });
}

/// The account page of the shell: email, sign out, delete.
export function accountPage(
  view: AccountView,
  hooks: {
    api: Api;
    onSignedOut: () => void;
    onErased: (report: DeleteReport) => void;
    onNotice: (text: string) => void;
  },
): HTMLElement {
  const page = el("div", "page account-page");
  const head = el("div", "page-head");
  head.append(el("h1", "page-title", "Account"));
  page.append(head);

  if (!view.signed_in) {
    page.append(
      el(
        "p",
        "subtle",
        "No account is signed in, so the shelf is closed. Pagefold keeps no local shelf.",
      ),
    );
    return page;
  }

  const email = el("p", "account-email", view.email ?? "Your account");
  const sentence = el("p", "subtle", view.sentence);
  page.append(email, sentence);
  if (view.storage.reason) {
    page.append(el("p", "subtle", view.storage.reason));
  }

  const row = el("div", "account-actions");
  const out = button("Sign out", "quiet");
  out.addEventListener("click", () => {
    out.disabled = true;
    const work = live
      ? hooks.api.accountSignOut()
      : signOutOfClerk().then(() => {
          localStorage.removeItem("pagefold-account");
        });
    void work
      .then(() => hooks.onSignedOut())
      .catch((failure: unknown) => {
        out.disabled = false;
        hooks.onNotice(failure instanceof Error ? failure.message : "The sign out did not work.");
      });
  });

  const erase = button("Delete account", "danger");
  erase.addEventListener("click", () => {
    void confirmDialog({
      title: "Delete your account?",
      text:
        "This erases your shelf from the database. The books are gone; open them again from your files if you keep them. This cannot be undone.",
      confirm: "Delete",
    }).then((yes) => {
      if (!yes) {
        return;
      }
      erase.disabled = true;
      const work = live ? hooks.api.accountDelete() : deleteWebAccount();
      void work
        .then((report) => {
          hooks.onErased(report);
          hooks.onSignedOut();
        })
        .catch((failure: unknown) => {
          erase.disabled = false;
          hooks.onNotice(failure instanceof Error ? failure.message : "The delete did not work.");
        });
    });
  });

  row.append(out, erase);
  page.append(row);
  page.append(
    el(
      "p",
      "account-note",
      "Deleting the Clerk account itself needs CLERK_SECRET_KEY on the shelf service. Without it, your shelf is erased and the account stays.",
    ),
  );
  return page;
}

/// The account view of the web build, from Clerk.
export async function webAccount(): Promise<AccountView> {
  const clerk = clerkNow() ?? (await loadClerk());
  if (!clerk) {
    return {
      signed_in: false,
      email: null,
      user_id: null,
      storage: { mode: "none", place: "", reason: "This build has no Clerk key." },
      sentence: "Sign in to use Pagefold.",
      can_delete_user: null,
    };
  }
  return accountOf(clerk);
}
