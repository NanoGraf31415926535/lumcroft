// The sign in screen: our own fields, our own buttons, our own words.
//
// Two modes share one card: sign in, and create an account. The email code is
// offered only when the Worker has a mail provider. Every sentence of an error
// comes from the Worker and is shown as it is.

import { confirmDialog } from "../controls";
import { live } from "../platform";
import { playMotion } from "../motion";
import { setButtonProgress } from "../transitions";
import type * as Desktop from "../desktop-api";
import type { PageHandlers, PageState } from "../pages/mod";
import {
  authChangePassword,
  authLogin,
  authNotificationEmailPref,
  authRegister,
  authRequestCode,
  authRequestPasswordReset,
  authResetPassword,
  authSetNotificationEmailPref,
  authVerifyCode,
  mailReady,
} from "./browser";
import type { AccountView, DeleteReport } from "./types";

export interface SignInOptions {
  /// Go on when a session is made.
  onSignedIn: (account?: AccountView) => void | Promise<void>;
  /// Open the create account side of the card first.
  create?: boolean;
  /// One sentence to show before anything happens.
  notice?: string;
  /// A one-time reset token from a password reset email.
  resetToken?: string;
  /// Sign in with our own Worker. The window passes a Rust command here.
  signIn?: (email: string, password: string) => Promise<AccountView | void>;
  /// Make an account with our own Worker. The window passes a Rust command here.
  register?: (email: string, password: string, role?: "reader" | "publisher") => Promise<string>;
}

/// A plain sentence from either an Error or a command rejection.
function plainError(failure: unknown, fallback: string): string {
  if (typeof failure === "string" && failure.trim()) {
    return failure.trim();
  }
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message.trim();
  }
  return fallback;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

const noop = () => undefined;

/// Open the full manual over the sign in screen, loaded only when asked.
async function openHelpOverlay(): Promise<void> {
  if (document.querySelector(".account-help-overlay")) {
    return;
  }
  const overlay = el("div", "account-help-overlay");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Help");
  const top = el("div", "account-help-bar");
  const back = el("button", "button account-help-back", "Close help");
  back.type = "button";
  back.addEventListener("click", () => overlay.remove());
  top.append(back);
  const host = el("div", "account-help-host");
  host.textContent = "Opening Help.";
  overlay.append(top, host);
  document.body.append(overlay);
  try {
    const { helpPage } = await import("../pages/help");
    const handlers: PageHandlers = {
      openFile: noop,
      openEntry: noop,
      openDetails: noop,
      openUrl: noop,
      ratingChanged: noop,
      removeBook: noop,
      addToCollection: noop,
      saveSettings: noop,
      setTheme: noop,
      setName: noop,
      goStore: noop,
      goLibrary: noop,
      goFolders: noop,
      foldersChanged: noop,
      goPage: noop,
      openReaderPanel: noop,
      goHelp: noop,
      replayGuide: noop,
      storeAdded: noop,
      openStoreBook: noop,
    };
    host.replaceChildren(helpPage({} as PageState, handlers, { signedOut: true }));
  } catch {
    host.replaceChildren();
    const line = el("p", "account-line", "Help could not load. Check the connection and try again.");
    const retry = el("button", "ctl-button account-button", "Try again");
    retry.type = "button";
    retry.dataset.tone = "primary";
    retry.addEventListener("click", () => {
      overlay.remove();
      void openHelpOverlay();
    });
    host.append(line, retry);
  }
}

/// The Help link stays a real link, and opens the manual in the app instead.
function wireHelpLink(link: HTMLAnchorElement): void {
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1) {
      return;
    }
    event.preventDefault();
    void openHelpOverlay();
  });
}

function brandMark(): HTMLElement {
  const mark = document.createElement("img");
  mark.className = "account-brand-mark";
  mark.src = "/icons/icon-192.png";
  mark.alt = "";
  mark.width = 24;
  mark.height = 24;
  return mark;
}

/// The same card frame for the loading line and the failed line, so the page
/// always has a header, words in the middle and a footer.
export function signInStatus(
  root: HTMLElement,
  options: { text: string; failed?: boolean; onRetry?: () => void },
): void {
  document.body.classList.add("account-open");
  const gate = el("div", "account-gate");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  brand.append(brandMark(), el("span", "account-brand-name", "Pagefold"));
  const help = el("a", "account-help", "Help");
  help.href = "/help.html";
  wireHelpLink(help);
  top.append(brand, help);

  const main = el("main", "account-main");
  const card = el("section", "account-card");
  card.setAttribute("aria-label", "Sign in to Pagefold");
  const head = el("div", "account-head");
  head.append(el("h1", "account-title", "Sign in"));
  card.append(head);
  const line = el("p", "account-line", options.text);
  line.setAttribute("role", "status");
  card.append(line);
  if (options.failed) {
    const rows = el("div", "shelf-skeleton");
    rows.setAttribute("aria-hidden", "true");
    card.append(rows);
    const retry = el("button", "ctl-button account-button", "Try again");
    retry.type = "button";
    retry.dataset.tone = "primary";
    retry.addEventListener("click", () => options.onRetry?.());
    card.append(retry);
  } else {
    const rows = el("div", "shelf-skeleton");
    rows.setAttribute("aria-hidden", "true");
    rows.append(el("span", "shelf-skel shelf-skel-title"), el("span", "shelf-skel shelf-skel-line"));
    card.append(rows);
  }
  main.append(card);

  const foot = el("footer", "account-foot");
  const footRow = el("div", "account-foot-row");
  for (const [label, href] of [
    ["Help", "/help.html"],
    ["Privacy", "/privacy.html"],
    ["Terms", "/terms.html"],
    ["Contact", "/contact.html"],
  ] as const) {
    const link = el("a", "account-foot-link", label);
    link.href = href;
    if (label === "Help") {
      wireHelpLink(link);
    }
    footRow.append(link);
  }
  foot.append(footRow);
  gate.append(top, main, foot);
  root.replaceChildren(gate);
}

/// Draw the sign in screen in `root`.
export function signInScreen(root: HTMLElement, options: SignInOptions): void {
  document.body.classList.add("account-open");

  const gate = el("div", "account-gate");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  brand.append(brandMark(), el("span", "account-brand-name", "Pagefold"));
  const help = el("a", "account-help", "Help");
  help.href = "/help.html";
  wireHelpLink(help);
  top.append(brand, help);

  const main = el("main", "account-main");
  const card = el("section", "account-card");
  card.setAttribute("aria-label", "Sign in to Pagefold");

  const head = el("div", "account-head");
  const title = el("h1", "account-title", "Sign in");
  const line = el("p", "account-line", "Store books and saved pages open on every device.");
  head.append(title, line);

  const notice = el("p", "account-notice", options.notice ?? "");
  notice.hidden = !options.notice;
  notice.setAttribute("role", "status");

  const form = el("form", "account-form");
  form.noValidate = true;

  const emailField = el("label", "account-field");
  emailField.append(el("span", "account-label", "Email"));
  const email = el("input", "account-input");
  email.type = "email";
  email.name = "email";
  email.autocomplete = "email";
  email.placeholder = "you@example.com";
  email.required = true;
  emailField.append(email);

  const passwordField = el("label", "account-field");
  passwordField.append(el("span", "account-label", "Password"));
  const password = el("input", "account-input");
  password.type = "password";
  password.name = "password";
  password.autocomplete = "current-password";
  password.placeholder = "At least 10 characters";
  password.required = true;
  const passwordHint = el("span", "account-hint", "Use at least 10 characters.");
  passwordHint.id = "account-password-hint";
  password.setAttribute("aria-describedby", "account-password-hint");
  passwordField.append(password);

  // Reader or Publisher: two clear choices, defaulting to Reader. Admin is
  // never offered here and the Worker never accepts it from a request.
  const roleField = el("fieldset", "account-field account-role-field");
  roleField.hidden = true;
  roleField.append(el("legend", "account-label", "Account type"));
  const roleChoices = el("div", "account-role-choices");
  roleChoices.setAttribute("role", "radiogroup");
  roleChoices.setAttribute("aria-label", "Account type");
  let chosenRole: "reader" | "publisher" = "reader";
  const roleButtons: { role: "reader" | "publisher"; button: HTMLButtonElement }[] = [];
  for (const choice of [
    { role: "reader" as const, label: "Reader", note: "Read, add and buy books." },
    { role: "publisher" as const, label: "Publisher", note: "Also upload and sell your books." },
  ]) {
    const button = el("button", "account-role-choice");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(choice.role === "reader"));
    button.setAttribute("aria-label", `${choice.label}: ${choice.note}`);
    button.append(
      el("span", "account-role-name", choice.label),
      el("span", "account-role-note", choice.note),
    );
    button.addEventListener("click", () => {
      chosenRole = choice.role;
      for (const item of roleButtons) {
        item.button.setAttribute("aria-checked", String(item.role === chosenRole));
      }
    });
    roleButtons.push({ role: choice.role, button });
    roleChoices.append(button);
  }
  roleField.append(roleChoices);

  // Age check: Pagefold is for people aged 13 and over. The box is needed to
  // create an account, and the Worker refuses a request without it.
  const ageField = el("label", "account-field account-age-field");
  ageField.hidden = true;
  const ageBox = el("input", "account-age-box");
  ageBox.type = "checkbox";
  ageBox.name = "age_13";
  ageBox.id = "account-age-13";
  ageField.append(ageBox, el("span", "account-label", "I am 13 years old or older"));
  const ageHint = el("span", "account-hint", "Pagefold is for people aged 13 and over. Read the Terms for the rules.");
  ageField.append(ageHint);

  const codeField = el("label", "account-field");
  codeField.hidden = true;
  codeField.append(el("span", "account-label", "Six digit code"));
  const code = el("input", "account-input");
  code.type = "text";
  code.name = "code";
  code.inputMode = "numeric";
  code.autocomplete = "one-time-code";
  code.placeholder = "123456";
  codeField.append(code);

  const error = el("p", "account-error");
  error.setAttribute("role", "alert");
  error.setAttribute("aria-live", "polite");

  const waiting = el("p", "account-wait", "Signing you in…");
  waiting.hidden = true;
  waiting.setAttribute("role", "status");
  waiting.setAttribute("aria-live", "polite");

  const submit = el("button", "ctl-button account-button", "Sign in");
  submit.type = "submit";
  submit.dataset.tone = "primary";

  form.append(emailField, passwordField, passwordHint, roleField, ageField, codeField, waiting, error, submit);

  const switchMode = el("button", "account-link", "Create an account");
  switchMode.type = "button";

  const codeLink = el("button", "account-link", "Email me a code instead");
  codeLink.type = "button";
  codeLink.hidden = true;

  const divider = el("div", "account-divider");
  divider.hidden = true;

  // Forgot password: a reset link by email, shown only when mail is set up.
  const forgot = el("button", "account-link", "Forgot your password?");
  forgot.type = "button";
  forgot.hidden = true;
  const forgotPanel = el("div", "account-notice account-forgot");
  forgotPanel.hidden = true;
  const forgotLine = el(
    "p",
    "account-line",
    "Enter your email above and choose Send reset link. The link works once for one hour.",
  );
  const forgotButton = el("button", "ctl-button account-button", "Send reset link");
  forgotButton.type = "button";
  const forgotStatus = el("p", "account-line");
  forgotStatus.setAttribute("role", "status");
  forgotPanel.append(forgotLine, forgotButton, forgotStatus);

  // Trouble signing in: a real person, and when he usually replies.
  const trouble = el("p", "account-trouble");
  const troubleLink = el("a", "account-link", "Trouble signing in?");
  troubleLink.href = "/contact.html";
  const troubleMail = el("a", "account-link", "artemsakhnyuk33@gmail.com");
  troubleMail.href = "mailto:artemsakhnyuk33@gmail.com";
  trouble.append(
    troubleLink,
    document.createTextNode(" Write to "),
    troubleMail,
    document.createTextNode(". Artem usually replies within one day."),
  );

  card.append(head, notice, form, switchMode, trouble, forgot, forgotPanel, divider, codeLink);
  main.append(card);

  const foot = el("footer", "account-foot");
  const footRow = el("div", "account-foot-row");
  for (const [label, href] of [
    ["Help", "/help.html"],
    ["Privacy", "/privacy.html"],
    ["Terms", "/terms.html"],
  ] as const) {
    const link = el("a", "account-foot-link", label);
    link.href = href;
    if (label === "Help") {
      wireHelpLink(link);
    }
    footRow.append(link);
  }
  foot.append(footRow);
  gate.append(top, main, foot);
  root.replaceChildren(gate);

  let creating = options.create === true;
  let busy = false;
  let codeMode = false;
  let resetMode = false;
  let resetToken = "";
  let mailOn = false;
  let seconds = 0;
  let timer = 0;

  const say = (text: string) => {
    error.textContent = text;
    // Take the class off and on again, so the line slides in for a new word.
    error.classList.remove("is-in");
    if (text) {
      void error.offsetWidth;
      error.classList.add("is-in");
      playMotion(error, "signin-fail");
    }
  };

  const setBusy = (on: boolean, label: string, waitingText = "") => {
    busy = on;
    submit.disabled = on;
    submit.setAttribute("aria-busy", on ? "true" : "false");
    waiting.hidden = !on || !waitingText;
    if (on && waitingText) {
      waiting.textContent = waitingText;
    }
    submit.replaceChildren();
    if (on) {
      const dot = el("span", "account-button-dot");
      dot.setAttribute("aria-hidden", "true");
      submit.append(dot, document.createTextNode(label));
    } else {
      submit.textContent = label;
    }
    setButtonProgress(submit, on ? "sweep" : null);
  };

  const labels = () => {
    title.textContent = resetMode
      ? "Choose a new password"
      : codeMode
        ? "Enter your code"
        : creating
          ? "Create your account"
          : "Sign in";
    line.textContent = resetMode
      ? "Type a new password of at least 10 characters."
      : codeMode
        ? "Type the six digit code we sent to your email."
        : creating
          ? "Choose Reader or Publisher, then an email and a password of at least 10 characters."
          : "Sign in with your email and password. Store books and saved pages open on every device.";
    passwordField.hidden = codeMode;
    passwordHint.hidden = !(creating || resetMode) || codeMode;
    password.placeholder = resetMode ? "At least 10 characters" : creating ? "At least 10 characters" : "At least 10 characters";
    trouble.hidden = codeMode || resetMode;
    emailField.hidden = codeMode || resetMode;
    roleField.hidden = !creating || codeMode || resetMode;
    ageField.hidden = !creating || codeMode || resetMode;
    codeField.hidden = !codeMode || resetMode;
    submit.textContent = resetMode
      ? "Save new password"
      : codeMode
        ? "Verify code"
        : creating
          ? "Create account"
          : "Sign in";
    password.autocomplete = creating || resetMode ? "new-password" : "current-password";
    switchMode.textContent = creating ? "I already have an account" : "Create an account";
    switchMode.hidden = codeMode || resetMode;
    codeLink.hidden = !(mailOn && seconds === 0 && !creating && !codeMode && !resetMode);
    divider.hidden = codeLink.hidden;
    forgot.hidden = !mailOn || creating || codeMode || resetMode;
    if (creating || codeMode || resetMode) {
      forgotPanel.hidden = true;
    }
  };

  const watchClock = () => {
    window.clearInterval(timer);
    if (seconds <= 0) {
      return;
    }
    timer = window.setInterval(() => {
      seconds -= 1;
      if (seconds <= 0) {
        window.clearInterval(timer);
        codeLink.hidden = !mailOn || creating || codeMode;
        codeLink.textContent = "Email me a code instead";
      }
    }, 1000);
  };

  forgot.addEventListener("click", () => {
    forgotPanel.hidden = !forgotPanel.hidden;
    forgotStatus.textContent = "";
    say("");
  });

  forgotButton.addEventListener("click", () => {
    void (async () => {
      const address = email.value.trim();
      if (!address) {
        say("Enter your email first.");
        email.focus();
        return;
      }
      forgotButton.disabled = true;
      forgotStatus.textContent = "Sending…";
      try {
        forgotStatus.textContent = await authRequestPasswordReset(address);
      } catch (failure) {
        forgotStatus.textContent = plainError(failure, "The reset email could not be sent.");
      } finally {
        forgotButton.disabled = false;
      }
    })();
  });

  switchMode.addEventListener("click", () => {
    creating = !creating;
    say("");
    labels();
    (creating ? email : email).focus();
  });

  codeLink.addEventListener("click", () => {
    void (async () => {
      const address = email.value.trim();
      if (!address) {
        say("Enter your email first.");
        email.focus();
        return;
      }
      setBusy(true, "Sending…");
      try {
        const sentence = await authRequestCode(address);
        codeMode = true;
        labels();
        say(sentence);
        playMotion(codeField, "code-arrived");
        code.focus();
        seconds = 30;
        codeLink.textContent = "Send another code in 30s";
        codeLink.hidden = true;
        watchClock();
      } catch (failure) {
        say(plainError(failure, "The code could not be sent."));
      } finally {
        setBusy(false, creating ? "Create account" : "Sign in");
      }
    })();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    void (async () => {
      const address = email.value.trim();
      const secret = password.value;
      if (!resetMode && !address && !codeMode) {
        say("Enter your email address.");
        email.focus();
        return;
      }
      if ((creating || resetMode) && secret.length < 10) {
        say("That password is too short. Use at least 10 characters.");
        password.focus();
        return;
      }
      if (creating && !ageBox.checked) {
        say("Pagefold is for people aged 13 and over. Confirm your age to create an account.");
        ageBox.focus();
        return;
      }
      if (!creating && !codeMode && !secret) {
        say("Enter your password.");
        password.focus();
        return;
      }
      setBusy(
        true,
        resetMode ? "Saving…" : creating ? "Creating…" : codeMode ? "Checking…" : "Signing in…",
        resetMode ? "Saving your new password…" : creating ? "Creating your account…" : codeMode ? "Checking your code…" : "Signing you in…",
      );
      say("");
      try {
        if (resetMode) {
          const sentence = await authResetPassword(resetToken, secret);
          resetMode = false;
          resetToken = "";
          creating = false;
          codeMode = false;
          password.value = "";
          labels();
          say(sentence);
          return;
        }
        if (codeMode) {
          await authVerifyCode(address, code.value.trim());
          await options.onSignedIn();
          return;
        }
        if (creating) {
          const sentence = options.register
            ? await options.register(address, secret, chosenRole)
            : await authRegister(address, secret, chosenRole);
          // Sign in at once with the same email and password, so a new reader
          // does not sign in twice. If that fails (for example the email
          // already has an account), show the sign in card with the email
          // filled in and the server's sentence.
          try {
            const account = options.signIn
              ? await options.signIn(address, secret)
              : await authLogin(address, secret);
            await options.onSignedIn(account ?? undefined);
            return;
          } catch (signInFailure) {
            creating = false;
            codeMode = false;
            email.value = address;
            password.value = "";
            labels();
            say(plainError(signInFailure, sentence));
            password.focus();
            return;
          }
        }
        const account = options.signIn
          ? await options.signIn(address, secret)
          : await authLogin(address, secret);
        await options.onSignedIn(account ?? undefined);
      } catch (failure) {
        say(plainError(failure, "Something went wrong. Try again."));
      } finally {
        setBusy(
          false,
          resetMode ? "Save new password" : codeMode ? "Verify code" : creating ? "Create account" : "Sign in",
        );
      }
    })();
  });

  labels();
  // Ask the Worker whether the mail options can show. They stay hidden until then.
  void mailReady().then((ready) => {
    mailOn = ready;
    if (ready && options.resetToken) {
      resetMode = true;
      resetToken = options.resetToken;
      creating = false;
      codeMode = false;
    }
    labels();
  });
  window.setTimeout(() => {
    email.focus();
  }, 0);
}

/// The Account page inside the app: the email, Sign out and Delete account.
type Api = typeof Desktop.desktopApi;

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

  const makeButton = (label: string, tone: string): HTMLButtonElement => {
    const made = el("button", "ctl-button", label);
    made.type = "button";
    made.dataset.tone = tone;
    return made;
  };

  const row = el("div", "account-actions");
  const out = makeButton("Sign out", "quiet");
  out.addEventListener("click", () => {
    out.disabled = true;
    void hooks.api
      .accountSignOut()
      .then(() => hooks.onSignedOut())
      .catch((failure: unknown) => {
        out.disabled = false;
        hooks.onNotice(plainError(failure, "The sign out did not work."));
      });
  });

  const erase = makeButton("Delete account", "danger");
  erase.addEventListener("click", () => {
    void confirmDialog({
      title: "Delete your account?",
      text:
        "This erases your shelf, your sign in and every session from the database. The books are gone; open them again from your files if you keep them. This cannot be undone.",
      confirm: "Delete",
    }).then((yes) => {
      if (!yes) {
        return;
      }
      erase.disabled = true;
      void hooks.api
        .accountDelete()
        .then((report) => {
          hooks.onErased(report);
          hooks.onSignedOut();
        })
        .catch((failure: unknown) => {
          erase.disabled = false;
          hooks.onNotice(plainError(failure, "The delete did not work."));
        });
    });
  });

  row.append(out, erase);
  page.append(row);

  // Change password. The web build talks to the Worker with the cookie; the
  // desktop window has no cookie of its own, so it says where to do it.
  const change = el("section", "account-change");
  change.append(el("h2", "account-change-title", "Change password"));
  if (live) {
    change.append(
      el(
        "p",
        "subtle",
        "Change your password on the Pagefold website, in the browser where you signed in.",
      ),
    );
  } else {
    const currentField = el("label", "account-field");
    currentField.append(el("span", "account-label", "Current password"));
    const current = el("input", "account-input");
    current.type = "password";
    current.autocomplete = "current-password";
    currentField.append(current);
    const nextField = el("label", "account-field");
    nextField.append(el("span", "account-label", "New password"));
    const next = el("input", "account-input");
    next.type = "password";
    next.autocomplete = "new-password";
    next.placeholder = "At least 10 characters";
    nextField.append(next);
    const said = el("p", "account-error");
    said.setAttribute("role", "alert");
    said.setAttribute("aria-live", "polite");
    const save = makeButton("Change password", "primary");
    save.addEventListener("click", () => {
      said.textContent = "";
      if (!current.value) {
        said.textContent = "Enter your current password.";
        current.focus();
        return;
      }
      if (next.value.length < 10) {
        said.textContent = "That password is too short. Use at least 10 characters.";
        next.focus();
        return;
      }
      save.disabled = true;
      void authChangePassword(current.value, next.value)
        .then((sentence) => {
          current.value = "";
          next.value = "";
          said.textContent = sentence;
          hooks.onNotice(sentence);
        })
        .catch((failure: unknown) => {
          said.textContent = plainError(failure, "The password was not changed. Try again.");
        })
        .finally(() => {
          save.disabled = false;
        });
    });
    change.append(currentField, nextField, said, save);
  }
  page.append(change);

  // Notification emails: one switch per account, saved in the database.
  const mailSection = el("section", "account-change");
  mailSection.append(el("h2", "account-change-title", "Email notifications"));
  if (live) {
    mailSection.append(
      el(
        "p",
        "subtle",
        "Change email notifications on the Pagefold website, in the browser where you signed in.",
      ),
    );
  } else {
    const mailField = el("label", "account-field");
    mailField.append(el("span", "account-label", "Send my Pagefold notifications by email"));
    const mailToggle = el("input", "account-input");
    mailToggle.type = "checkbox";
    mailToggle.checked = true;
    mailField.append(mailToggle);
    const mailSaid = el("p", "subtle", "Email notifications are on.");
    mailSaid.setAttribute("role", "status");
    let mailLoaded = false;
    mailToggle.addEventListener("change", () => {
      if (!mailLoaded) {
        return;
      }
      const wanted = mailToggle.checked;
      mailToggle.disabled = true;
      void authSetNotificationEmailPref(wanted)
        .then((saved) => {
          mailToggle.checked = saved;
          mailSaid.textContent = saved
            ? "Email notifications are on."
            : "Email notifications are off. Notices stay in the app.";
        })
        .catch((failure: unknown) => {
          mailToggle.checked = !wanted;
          mailSaid.textContent = plainError(failure, "The email setting was not saved. Try again.");
        })
        .finally(() => {
          mailToggle.disabled = false;
        });
    });
    void authNotificationEmailPref()
      .then((on) => {
        mailToggle.checked = on;
        mailLoaded = true;
        mailSaid.textContent = on
          ? "Email notifications are on."
          : "Email notifications are off. Notices stay in the app.";
      })
      .catch(() => {
        mailLoaded = true;
      });
    mailSection.append(mailField, mailSaid);
  }
  page.append(mailSection);

  page.append(
    el(
      "p",
      "account-note",
      "Your password is stored only as a slow hash. Deleting the account removes the shelf, the sign in and every session at once.",
    ),
  );
  return page;
}
