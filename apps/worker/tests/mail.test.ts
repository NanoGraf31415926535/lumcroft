// The mail layer: templates, password reset links, notification emails and the
// per-account email preference. The database is PGlite with every migration.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { sha256Hex } from "../src/auth.ts";
import type { Db, Query } from "../src/db.ts";
import {
  escapeHtml,
  layoutEmail,
  MAIL_PALETTE,
  mailReady,
  newSignInEmail,
  notificationEmail,
  passwordChangedEmail,
  passwordResetEmail,
  sendMail,
  signInCodeEmail,
  welcomeEmail,
} from "../src/mail.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";
const mailEnv: ApiEnv = {
  RESEND_API_KEY: "re_test_key_for_tests",
  MAIL_FROM: "Lumcroft <no-reply@example.com>",
  PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.pages.dev",
};

let pg: PGlite;
let db: Db;
let ipCounter = 40;

interface SentMail {
  provider: "brevo" | "resend";
  apiKey: string;
  sender?: { name: string; email: string };
  to: string[];
  subject: string;
  text: string;
  html: string;
}

let sent: SentMail[] = [];
const realFetch = globalThis.fetch;

function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${String(ipCounter)}`;
}

function pgliteDb(database: PGlite): Db {
  return {
    async run(owner, queries: Query[]) {
      await database.exec("begin");
      try {
        if (owner !== null) {
          await database.query("select set_config('request.jwt.claims', $1::text, true)", [
            JSON.stringify({ sub: owner }),
          ]);
        }
        await database.exec(`set local role ${appRole}`);
        const answers: Record<string, unknown>[][] = [];
        for (const query of queries) {
          const answer = await database.query(query.text, (query.values ?? []) as never[]);
          answers.push(answer.rows as Record<string, unknown>[]);
        }
        await database.exec("commit");
        return answers;
      } catch (error) {
        await database.exec("rollback").catch(() => {});
        throw error;
      }
    },
  };
}

before(async () => {
  pg = await PGlite.create();
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
  `);
  db = pgliteDb(pg);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url === "https://api.resend.com/emails") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        to?: string[];
        subject?: string;
        text?: string;
        html?: string;
      };
      sent.push({
        provider: "resend",
        apiKey: String(headers.authorization ?? ""),
        to: body.to ?? [],
        subject: String(body.subject ?? ""),
        text: String(body.text ?? ""),
        html: String(body.html ?? ""),
      });
      return new Response(JSON.stringify({ id: `mail_${String(sent.length)}` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "https://api.brevo.com/v3/smtp/email") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        sender?: { name: string; email: string };
        to?: { email: string }[];
        subject?: string;
        htmlContent?: string;
        textContent?: string;
      };
      sent.push({
        provider: "brevo",
        apiKey: String(headers["api-key"] ?? ""),
        sender: body.sender,
        to: (body.to ?? []).map((item) => item.email),
        subject: String(body.subject ?? ""),
        text: String(body.textContent ?? ""),
        html: String(body.htmlContent ?? ""),
      });
      return new Response(JSON.stringify({ messageId: `mail_${String(sent.length)}` }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  await pg.close();
});

beforeEach(async () => {
  sent = [];
  await pg.exec(
    "truncate table pagefold_users, ai_use, auth_tries, auth_codes, auth_password_resets, ai_cache, reader_talk cascade",
  );
});

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function call(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    env?: ApiEnv;
    waitUntil?: (promise: Promise<unknown>) => void;
  } = {},
): Promise<{ status: number; body: Record<string, unknown>; response: Response }> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handleApi(
    new Request(`https://pagefold.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
    options.waitUntil,
  );
  assert.ok(response, `the service should answer ${path}`);
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    response,
  };
}

async function accountFor(
  email: string,
  password: string,
): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", { body: { age_13: true, email, password }, ip, env: {} });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip, env: {} });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip, env: {} });
  const user = me.body.user as { id: string };
  return { cookie: cookieOf(signed.response), userId: String(user.id) };
}

test("mailReady needs a provider key and the from address", () => {
  assert.equal(mailReady({}), false);
  assert.equal(mailReady({ BREVO_API_KEY: "xkeysib_x" }), false);
  assert.equal(mailReady({ RESEND_API_KEY: "re_x" }), false);
  assert.equal(mailReady({ MAIL_FROM: "Lumcroft <a@example.com>" }), false);
  assert.equal(mailReady({ BREVO_API_KEY: "xkeysib_x", MAIL_FROM: "a@example.com" }), true);
  assert.equal(mailReady({ RESEND_API_KEY: "re_x", MAIL_FROM: "Lumcroft <a@example.com>" }), true);
  assert.equal(mailReady({ MAIL_API_KEY: "re_old", MAIL_FROM: "Lumcroft <a@example.com>" }), true);
});

test("Brevo sends when BREVO_API_KEY is set and Resend stays the fallback", async () => {
  const brevoEnv: ApiEnv = {
    BREVO_API_KEY: "xkeysib_test_key",
    MAIL_FROM: "Lumcroft <pagefoldautomatedemail@gmail.com>",
  };
  const resendEnv: ApiEnv = {
    RESEND_API_KEY: "re_test_key_for_tests",
    MAIL_FROM: "Lumcroft <no-reply@example.com>",
  };

  const brevoHealth = await call("/health", { env: brevoEnv });
  assert.equal(brevoHealth.status, 200);
  assert.equal(brevoHealth.body.mail, "set");
  const resendHealth = await call("/health", { env: resendEnv });
  assert.equal(resendHealth.body.mail, "set");
  const offHealth = await call("/health", { env: {} });
  assert.equal(offHealth.body.mail, "off");

  const first = await sendMail(
    "reader@example.com",
    "Hello",
    "Plain words",
    "<p>HTML words</p>",
    brevoEnv,
  );
  assert.equal(first.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.provider, "brevo");
  assert.equal(sent[0]!.apiKey, "xkeysib_test_key");
  assert.deepEqual(sent[0]!.sender, { name: "Lumcroft", email: "pagefoldautomatedemail@gmail.com" });
  assert.deepEqual(sent[0]!.to, ["reader@example.com"]);
  assert.equal(sent[0]!.subject, "Hello");
  assert.equal(sent[0]!.text, "Plain words");
  assert.equal(sent[0]!.html, "<p>HTML words</p>");

  // A plain MAIL_FROM address works too, and text fills htmlContent when no HTML is given.
  await sendMail("plain@example.com", "Plain", "Only text", undefined, {
    BREVO_API_KEY: "xkeysib_test_key",
    MAIL_FROM: "pagefoldautomatedemail@gmail.com",
  });
  assert.equal(sent[1]!.provider, "brevo");
  assert.deepEqual(sent[1]!.sender, { name: "Lumcroft", email: "pagefoldautomatedemail@gmail.com" });
  assert.equal(sent[1]!.html, "Only text");

  // When both keys are set, Brevo wins.
  await sendMail("both@example.com", "Both", "Words", undefined, {
    BREVO_API_KEY: "xkeysib_test_key",
    RESEND_API_KEY: "re_test_key_for_tests",
    MAIL_FROM: "pagefoldautomatedemail@gmail.com",
  });
  assert.equal(sent[2]!.provider, "brevo");

  // Without BREVO_API_KEY, Resend still sends as before.
  await sendMail("fallback@example.com", "Fallback", "Words", "<p>Words</p>", resendEnv);
  assert.equal(sent[3]!.provider, "resend");
  assert.equal(sent[3]!.apiKey, "Bearer re_test_key_for_tests");
  assert.deepEqual(sent[3]!.to, ["fallback@example.com"]);
});

test("templates escape user text and carry the leather desk palette", () => {
  const title = `<b>Sale</b> "Book" & <script>alert(1)</script>`;
  const body = `<img src=x onerror=alert(1)> & more`;
  const link = "https://lumcroft.pages.dev/publisher.html?x=1&y=2";
  const mail = notificationEmail(title, body, link, "https://lumcroft.pages.dev/?page=notifications");
  assert.equal(mail.subject, title);
  assert.match(mail.text, /<script>alert\(1\)<\/script>/);
  assert.match(mail.text, /https:\/\/lumcroft\.pages\.dev\/publisher\.html\?x=1&y=2/);
  assert.ok(mail.html.includes("&lt;b&gt;Sale&lt;/b&gt; &quot;Book&quot; &amp; &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(mail.html.includes("&lt;img src=x onerror=alert(1)&gt; &amp; more"));
  assert.ok(mail.html.includes("publisher.html?x=1&amp;y=2"));
  assert.equal(mail.html.includes("<script>"), false);
  assert.equal(mail.html.includes("<img"), false);
  assert.ok(mail.html.includes(MAIL_PALETTE.leather));
  assert.ok(mail.html.includes(MAIL_PALETTE.paper));
  assert.ok(mail.html.includes(MAIL_PALETTE.amber));
  assert.ok(mail.html.includes("max-width:560px"));
  assert.equal(escapeHtml(`<&>"'`), "&lt;&amp;&gt;&quot;&#39;");

  const all = [
    welcomeEmail("reader@example.com"),
    signInCodeEmail("123456"),
    passwordResetEmail("https://lumcroft.pages.dev/signin.html?reset=tok&x=1"),
    passwordChangedEmail("Your password was changed."),
    newSignInEmail("You signed in."),
    notificationEmail("New sale", "Your book sold.", link, "https://lumcroft.pages.dev/?page=notifications"),
  ];
  for (const item of all) {
    assert.ok(item.subject.trim().length > 0);
    assert.ok(item.text.trim().length > 0);
    assert.ok(item.html.includes(MAIL_PALETTE.leather));
    assert.ok(item.html.includes("Lumcroft"));
  }
  assert.ok(signInCodeEmail("654321").html.includes("654321"));
  assert.ok(layoutEmail({ title: "Hi", paragraphs: ["One"] }).includes("Hi"));
});

test("password reset links are emailed, stored hashed, limited, single use and expire", async () => {
  const email = "reset-mail@example.com";
  const ip = nextIp();
  await accountFor(email, "the old long password");
  await pg.query("delete from pagefold_notifications");
  sent = [];

  const asked = await call("/v1/auth/password/reset/request", {
    body: { email },
    ip,
    env: mailEnv,
  });
  assert.equal(asked.status, 200);
  assert.equal(
    asked.body.message,
    "If that email has an account, a password reset link is on its way.",
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to[0], email);
  assert.equal(sent[0]!.subject, "Reset your Lumcroft password");
  const token = /reset=([A-Za-z0-9_-]+)/.exec(sent[0]!.text)?.[1] ?? "";
  assert.ok(token.length > 20);
  assert.ok(sent[0]!.html.includes(`reset=${token}`));
  assert.match(sent[0]!.text, /expires in 60 minutes/);

  const stored = await pg.query<{ token_hash: string; seconds: number }>(
    "select token_hash, extract(epoch from (expires_at - created_at))::int as seconds from auth_password_resets where email = $1",
    [email],
  );
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0]!.token_hash, await sha256Hex(token));
  assert.notEqual(stored.rows[0]!.token_hash, token);
  assert.ok(stored.rows[0]!.seconds >= 3599 && stored.rows[0]!.seconds <= 3601);

  // Too short is refused before the link is used.
  const short = await call("/v1/auth/password/reset/confirm", {
    body: { token, new_password: "short" },
    ip,
    env: mailEnv,
  });
  assert.equal(short.status, 400);

  const saved = await call("/v1/auth/password/reset/confirm", {
    body: { token, new_password: "the new long password" },
    ip,
    env: mailEnv,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.message, "Your password is changed. Sign in with your new password.");
  assert.equal(sent.length, 2, "a password changed security notice follows");
  assert.equal(sent[1]!.subject, "Your Lumcroft password was changed");

  // The old password fails, the new one signs in, and the link cannot be used again.
  const oldLogin = await call("/v1/auth/login", {
    body: { email, password: "the old long password" },
    ip,
    env: {},
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await call("/v1/auth/login", {
    body: { email, password: "the new long password" },
    ip,
    env: {},
  });
  assert.equal(newLogin.status, 200);
  const again = await call("/v1/auth/password/reset/confirm", {
    body: { token, new_password: "another long password" },
    ip,
    env: mailEnv,
  });
  assert.equal(again.status, 401);
  assert.equal(again.body.error, "That reset link is wrong or has expired. Ask for a new one.");

  // An expired link is refused too.
  sent = [];
  const second = await call("/v1/auth/password/reset/request", {
    body: { email },
    ip,
    env: mailEnv,
  });
  assert.equal(second.status, 200);
  const secondToken = /reset=([A-Za-z0-9_-]+)/.exec(sent[0]!.text)?.[1] ?? "";
  await pg.query(
    "update auth_password_resets set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where token_hash = $1",
    [await sha256Hex(secondToken)],
  );
  const late = await call("/v1/auth/password/reset/confirm", {
    body: { token: secondToken, new_password: "a later long password" },
    ip,
    env: mailEnv,
  });
  assert.equal(late.status, 401);
});

test("a password reset request never says whether an email is registered", async () => {
  const ip = nextIp();
  const knownEmail = "known-reset@example.com";
  await accountFor(knownEmail, "a long known password");
  await pg.query("delete from pagefold_notifications");
  sent = [];

  const known = await call("/v1/auth/password/reset/request", {
    body: { email: knownEmail },
    ip,
    env: mailEnv,
  });
  const unknown = await call("/v1/auth/password/reset/request", {
    body: { email: "unknown-reset@example.com" },
    ip,
    env: mailEnv,
  });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(known.body, unknown.body);
  assert.equal(sent.length, 1, "only the registered account gets an email");
  assert.equal(sent[0]!.to[0], knownEmail);

  // And the reset request is limited like the other account routes.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await call("/v1/auth/password/reset/request", { body: { email: knownEmail }, ip, env: mailEnv });
  }
  const limited = await call("/v1/auth/password/reset/request", {
    body: { email: knownEmail },
    ip,
    env: mailEnv,
  });
  assert.equal(limited.status, 429);
});

test("a notification email is sent once with the same title, body and link", async () => {
  const email = "notify-mail@example.com";
  const account = await accountFor(email, "a long notify password");
  await pg.query("delete from pagefold_notifications");

  await pg.query("select pagefold_notification_add($1, $2, $3, $4, $5, $6)", [
    account.userId,
    "book_approved",
    "positive",
    "Book approved",
    'Your book "A <Test> & Book" is approved.',
    "/b/ABCDEF",
  ]);

  const first = await call("/v1/notifications", {
    cookie: account.cookie,
    env: mailEnv,
  });
  assert.equal(first.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to[0], email);
  assert.equal(sent[0]!.subject, "Book approved");
  assert.match(sent[0]!.text, /Your book "A <Test> & Book" is approved\./);
  assert.match(sent[0]!.text, /https:\/\/lumcroft\.pages\.dev\/b\/ABCDEF/);
  assert.ok(sent[0]!.html.includes("A &lt;Test&gt; &amp; Book"));
  assert.ok(sent[0]!.html.includes("https://lumcroft.pages.dev/b/ABCDEF"));

  // A second call, or a retry, sends nothing more.
  await call("/v1/notifications", { cookie: account.cookie, env: mailEnv });
  await call("/v1/notifications", { cookie: account.cookie, env: mailEnv });
  assert.equal(sent.length, 1);
});

test("notification mail runs in waitUntil, not before the response", async () => {
  const email = "wait-mail@example.com";
  const account = await accountFor(email, "a long wait password");
  await pg.query("delete from pagefold_notifications");
  await pg.query("select pagefold_notification_add($1, $2, $3, $4, $5, $6)", [
    account.userId,
    "book_approved",
    "positive",
    "Book approved",
    "Your book is approved.",
    "/b/ABCDEF",
  ]);

  let release: (() => void) | null = null;
  const gate = new Promise<Response>((resolve) => {
    release = () =>
      resolve(
        new Response(JSON.stringify({ id: "mail_late" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
  });
  const stub = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://api.resend.com/emails") return gate;
    return stub(input, init);
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];
  try {
    const answered = await Promise.race([
      call("/v1/notifications", {
        cookie: account.cookie,
        env: mailEnv,
        waitUntil: (promise) => pending.push(promise),
      }),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1000)),
    ]);
    assert.notEqual(answered, "timeout", "the response does not wait for the mail provider");
    if (answered !== "timeout") assert.equal(answered.status, 200);
    assert.equal(pending.length, 1, "the mail work is handed to waitUntil");
  } finally {
    release?.();
    await Promise.all(pending);
    globalThis.fetch = stub;
  }
});

test("the notification email preference defaults to on and is respected", async () => {
  const email = "pref-mail@example.com";
  const account = await accountFor(email, "a long pref password");
  await pg.query("delete from pagefold_notifications");
  sent = [];

  const initial = await call("/v1/notifications/preference", {
    cookie: account.cookie,
    env: {},
  });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.email, true);

  const off = await call("/v1/notifications/preference", {
    cookie: account.cookie,
    body: { email: false },
    env: {},
  });
  assert.equal(off.status, 200);
  assert.equal(off.body.email, false);
  const saved = await pg.query<{ notify_email: boolean }>(
    "select notify_email from pagefold_users where id = $1",
    [account.userId],
  );
  assert.equal(saved.rows[0]!.notify_email, false);

  await pg.query("select pagefold_notification_add($1, $2, $3, $4, $5, $6)", [
    account.userId,
    "payout_recorded",
    "positive",
    "Payout recorded",
    "Your payout is paid.",
    "/publisher.html",
  ]);
  await call("/v1/notifications", { cookie: account.cookie, env: mailEnv });
  assert.equal(sent.length, 0, "no email is sent when the preference is off");

  const on = await call("/v1/notifications/preference", {
    cookie: account.cookie,
    body: { email: true },
    env: {},
  });
  assert.equal(on.status, 200);
  assert.equal(on.body.email, true);
  await pg.query("select pagefold_notification_add($1, $2, $3, $4, $5, $6)", [
    account.userId,
    "payout_recorded",
    "positive",
    "Payout recorded",
    "A second payout is paid.",
    "/publisher.html",
  ]);
  await call("/v1/notifications", { cookie: account.cookie, env: mailEnv });
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /A second payout is paid\./);
});
