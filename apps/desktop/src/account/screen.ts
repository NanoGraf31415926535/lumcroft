// The door: the sign in screen, the sign up screen and the account page.
//
// The screens use the app's own colours, type and controls. A phone shows one
// column; a wide window shows the same card with more air around it. Nothing
// here draws a Clerk widget: Clerk only does the work behind the buttons.

import { confirmDialog } from "../controls";
import { themeVariables } from "../theme";
import type * as Desktop from "../desktop-api";
import { live } from "../platform";

type Api = typeof Desktop.desktopApi;
import {
  accountOf,
  clerkNow,
  deleteWebAccount,
  fieldName,
  finishProviderReturn,
  finishSignUp,
  forgetProvider,
  loadClerk,
  rememberProvider,
  rememberedProvider,
  returningFromProvider,
  signInWithPassword,
  signInWithProvider,
  signOutOfClerk,
  socialProviders,
  startSignUp,
  usernameLooksRight,
  usernameRequired,
  verifySignUpCode,
} from "./clerk";
import type { SignUpOutcome } from "./clerk";
import { providerMark } from "./marks";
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

/// The palette the door wears: the app's warm paper, brown ink and amber
/// accent, the colours of the brand. Every value comes from `themes.json`, so
/// no colour literal lives here.
const DOOR_THEME = "sepia";

/// The names a person knows for the providers that Clerk can offer.
const PROVIDER_NAMES: Record<string, string> = {
  apple: "Apple",
  atlassian: "Atlassian",
  discord: "Discord",
  dropbox: "Dropbox",
  facebook: "Facebook",
  github: "GitHub",
  gitlab: "GitLab",
  google: "Google",
  linkedin: "LinkedIn",
  microsoft: "Microsoft",
  slack: "Slack",
  spotify: "Spotify",
  tiktok: "TikTok",
  twitch: "Twitch",
  twitter: "X",
  x: "X",
};

/// Clerk names a provider `oauth_google`. Show the name a person knows.
export function providerLabel(provider: string): string {
  const key = provider.trim().toLowerCase().replace(/^oauth_/, "");
  const known = PROVIDER_NAMES[key];
  return known ?? key.charAt(0).toUpperCase() + key.slice(1);
}

/// One field of the door: a quiet label above a field of the app's paper.
interface SignInField {
  wrapper: HTMLLabelElement;
  input: HTMLInputElement;
}

function field(label: string, type: string, autocomplete: string): SignInField {
  const wrapper = el("label", "account-field");
  const caption = el("span", "account-label", label);
  const input = el("input", "account-input");
  input.type = type;
  input.setAttribute("autocomplete", autocomplete);
  input.spellcheck = false;
  wrapper.append(caption, input);
  return { wrapper, input };
}

function button(label: string, kind: "primary" | "quiet" | "danger" = "primary"): HTMLButtonElement {
  const node = el("button", `button ${kind} account-button`);
  node.type = "button";
  node.textContent = label;
  return node;
}

/// The sentence of a failure, or a plain one when it is not an Error.
function failureText(failure: unknown, fallback: string): string {
  return failure instanceof Error ? failure.message : fallback;
}

interface SignInOptions {
  /// Called when the account is ready, so the app can open the shelf.
  onSignedIn: () => void;
  /// Desktop only: open Clerk's hosted page in the system browser.
  onDesktopSignIn?: () => Promise<void>;
  /// A sentence that came from the Worker or from Clerk.
  notice?: string | null;
  /// Open the card on the create account side.
  create?: boolean;
}

/// The whole door: sign in, sign up, or a plain sentence about this build.
export function signInScreen(root: HTMLElement, options: SignInOptions): void {
  const gate = el("div", "account-gate");
  for (const [name, value] of Object.entries(themeVariables(DOOR_THEME))) {
    gate.style.setProperty(name, value);
  }

  // The door has its own frame: one slim row with the brand and Help, the card
  // in the middle, and a quiet footer. The site header of the browser build
  // shows the same mark and name, so it steps aside while the door is open.
  document.body.classList.add("account-open");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  const brandMark = el("img", "account-brand-mark");
  brandMark.src = "/icons/logo-mark.png";
  brandMark.alt = "";
  brandMark.width = 24;
  brandMark.height = 24;
  brand.append(brandMark, el("span", "account-brand-name", "Pagefold"));
  const help = el("a", "account-help", "Help");
  help.href = "/help.html";
  top.append(brand, help);

  const main = el("main", "account-main");
  const foot = el("footer", "account-foot");
  const footRow = el("div", "account-foot-row");
  const start = el("a", "account-foot-link", "Getting started");
  start.href = "/help.html#getting-started";
  const keys = el("a", "account-foot-link", "Keys");
  keys.href = "/help.html#keys";
  footRow.append(start, keys);
  foot.append(footRow);
  gate.append(top, main, foot);

  const card = el("div", "account-card");
  const head = el("div", "account-head");
  const title = el("h1", "account-title", "Sign in to your shelf");
  head.append(title);
  const line = el("p", "account-line", "Your books live in your account.");
  const error = el("p", "account-error");
  error.setAttribute("role", "status");
  error.setAttribute("aria-live", "polite");
  card.append(head, line);

  const say = (text: string | null) => {
    error.textContent = text ?? "";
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
          say(failureText(failure, "The sign-in page did not open."));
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
    card.append(error, open, note);
    main.append(card);
    root.replaceChildren(gate);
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
        main.append(card);
        root.replaceChildren(gate);
        return;
      }
      // Back from Google, Apple or GitHub: Clerk finishes the work here and
      // sets the session. A trip that did not finish says why, in plain words,
      // so the door never comes back empty.
      let pending: { verify: boolean; username: boolean; sentence: string } | null = null;
      if (returningFromProvider()) {
        const name = rememberedProvider();
        const who = name ? `${name} sign in` : "The sign in";
        const result = await finishProviderReturn(clerk).catch((failure: unknown) => ({
          signedIn: false,
          status: null,
          sentence: failureText(failure, "the sign in did not finish."),
          next: null,
        }));
        // Clerk's own words must not stay on the address: a reload would read
        // them again and repeat the same mistake.
        const clean = new URL(window.location.href);
        clean.search = "";
        clean.hash = "";
        window.history.replaceState(null, "", clean.toString());
        if (result.signedIn) {
          forgetProvider();
          options.onSignedIn();
          return;
        }
        const next = result.next;
        if (next?.state === "verify") {
          pending = {
            verify: true,
            username: false,
            sentence: "Clerk sent a code to your email. Enter it to finish.",
          };
        } else if (next?.state === "more" && next.fields.includes("username")) {
          pending = {
            verify: false,
            username: true,
            sentence: `${who} needs one more thing: choose a username.`,
          };
        } else if (next?.state === "more") {
          pending = {
            verify: false,
            username: false,
            sentence: `${who} did not finish: Clerk needs ${next.fields.map(fieldName).join(", ")}.`,
          };
        } else {
          pending = {
            verify: false,
            username: false,
            sentence: `${who} did not finish: ${result.sentence ?? "no reason was given."}`,
          };
        }
      }

      if (clerk.session) {
        forgetProvider();
        options.onSignedIn();
        return;
      }

      // One form: the fields, the line about a failure, and the button that
      // sends it. Enter in a field submits the form, like a phone keyboard.
      const form = el("form", "account-form");
      form.noValidate = true;
      const email = field("Email", "email", "username");
      const password = field("Password", "password", "current-password");
      const confirm = field("Password again", "password", "new-password");
      const username = field("Username", "text", "username");
      const code = field("Code from the email", "text", "one-time-code");
      confirm.wrapper.hidden = true;
      username.wrapper.hidden = true;
      code.wrapper.hidden = true;
      const submit = button("Sign in");
      submit.type = "submit";
      form.append(
        email.wrapper,
        password.wrapper,
        confirm.wrapper,
        username.wrapper,
        code.wrapper,
        error,
        submit,
      );

      const divider = el("div", "account-divider");
      divider.setAttribute("aria-hidden", "true");
      const providers = el("div", "account-providers");
      const other = el("button", "account-link");
      other.type = "button";
      other.textContent = "New here? Create an account";
      let creating = options.create === true;
      let verifying = false;
      // Clerk asks for a username after the account starts. Then the card shows
      // only that field, and the button finishes the account.
      let askingName = false;

      /// A username is wanted before the account starts on this instance.
      const nameFromStart = () => creating && usernameRequired(clerk);

      const reset = () => {
        const onlyName = askingName && !verifying;
        title.textContent = verifying
          ? "Check your email"
          : onlyName
            ? "Choose a username"
            : creating
              ? "Create your account"
              : "Sign in to your shelf";
        submit.disabled = false;
        submit.textContent = verifying || onlyName ? "Finish" : creating ? "Create account" : "Sign in";
        other.textContent = creating ? "I already have an account" : "New here? Create an account";
        username.wrapper.hidden = !(onlyName || nameFromStart());
        email.wrapper.hidden = verifying || onlyName;
        password.wrapper.hidden = verifying || onlyName;
        confirm.wrapper.hidden = verifying || onlyName || !creating;
        code.wrapper.hidden = !verifying;
        other.hidden = verifying || onlyName;
      };

      /// Do the next thing that an answer of Clerk asks for.
      const afterSignUpAnswer = (outcome: SignUpOutcome): void => {
        if (outcome.state === "done") {
          options.onSignedIn();
          return;
        }
        if (outcome.state === "verify") {
          verifying = true;
          askingName = false;
          reset();
          say("Clerk sent a code to your email. Enter it to finish.");
          code.input.focus();
          return;
        }
        askingName = outcome.fields.includes("username");
        verifying = false;
        reset();
        if (askingName) {
          say("Choose a username to finish the account.");
          username.input.focus();
          return;
        }
        say(`Clerk needs more: ${outcome.fields.map(fieldName).join(", ")}.`);
      };

      /// Check the username box, and say what is wrong with it.
      const readUsername = (): string | null => {
        const name = username.input.value.trim();
        if (!name) {
          say("Choose a username: 3 to 32 letters, numbers, - or _.");
          username.input.focus();
          return null;
        }
        if (!usernameLooksRight(name)) {
          say("A username is 3 to 32 letters, numbers, - or _.");
          username.input.focus();
          return null;
        }
        return name;
      };

      const attempt = () => {
        say(null);
        if (verifying) {
          submit.disabled = true;
          submit.textContent = "Finishing...";
          void verifySignUpCode(code.input.value)
            .then(afterSignUpAnswer)
            .catch((failure: unknown) => {
              say(failureText(failure, "The code was not accepted."));
              reset();
              code.input.focus();
            });
          return;
        }
        if (askingName) {
          const name = readUsername();
          if (!name) {
            return;
          }
          submit.disabled = true;
          submit.textContent = "Finishing...";
          void finishSignUp(name)
            .then(afterSignUpAnswer)
            .catch((failure: unknown) => {
              say(failureText(failure, "Clerk did not finish the account."));
              reset();
              username.input.focus();
            });
          return;
        }
        const address = email.input.value.trim();
        if (!address || !password.input.value) {
          say("Add your email address and your password.");
          (address ? password.input : email.input).focus();
          return;
        }
        if (creating && password.input.value !== confirm.input.value) {
          say("The two passwords are not the same.");
          confirm.input.focus();
          return;
        }
        let name: string | undefined;
        if (!username.wrapper.hidden) {
          const read = readUsername();
          if (!read) {
            return;
          }
          name = read;
        }
        submit.disabled = true;
        submit.textContent = creating ? "Creating account..." : "Signing in...";
        if (creating) {
          void startSignUp(address, password.input.value, name)
            .then(afterSignUpAnswer)
            .catch((failure: unknown) => {
              say(failureText(failure, "That sign up did not work."));
              reset();
            });
          return;
        }
        void signInWithPassword(address, password.input.value)
          .then(() => options.onSignedIn())
          .catch((failure: unknown) => {
            say(failureText(failure, "That sign in did not work."));
            reset();
          });
      };

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        attempt();
      });

      other.addEventListener("click", () => {
        creating = !creating;
        verifying = false;
        askingName = false;
        email.input.value = "";
        password.input.value = "";
        confirm.input.value = "";
        username.input.value = "";
        code.input.value = "";
        say(null);
        reset();
        email.input.focus();
      });

      const socials = socialProviders(clerk);
      for (const provider of socials) {
        const name = providerLabel(provider);
        const social = button("", "quiet");
        social.classList.add("account-provider");
        social.setAttribute("aria-label", `Continue with ${name}`);
        const mark = providerMark(provider);
        const label = el("span", "account-provider-name", name);
        if (mark) {
          social.append(mark);
        }
        social.append(label);
        social.addEventListener("click", () => {
          say(null);
          social.disabled = true;
          label.textContent = `Opening ${name}...`;
          // The return names the provider in its sentence, so the trip is
          // remembered before the browser leaves.
          rememberProvider(name);
          void signInWithProvider(provider)
            .then((result) => {
              // On "leaving" the browser is already on its way to the provider.
              // The button stays disabled with its label until the page goes.
              if (result === "signed-in") {
                forgetProvider();
                options.onSignedIn();
              }
            })
            .catch((failure: unknown) => {
              social.disabled = false;
              label.textContent = name;
              forgetProvider();
              say(failureText(failure, "That sign did not start."));
            });
        });
        providers.append(social);
      }
      divider.hidden = socials.length === 0;

      card.append(form, divider, providers, other);
      reset();
      main.append(card);
      root.replaceChildren(gate);
      // A return from a provider that still needs something opens on that
      // step, with the sentence that says what happened.
      if (pending) {
        verifying = pending.verify;
        askingName = pending.username;
        reset();
        say(pending.sentence);
        const first = pending.verify ? code.input : pending.username ? username.input : email.input;
        first.focus();
        return;
      }
      email.input.focus();
    })
    .catch((failure: unknown) => {
      card.append(el("p", "account-error", failureText(failure, "Clerk did not load.")));
      main.append(card);
      root.replaceChildren(gate);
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
