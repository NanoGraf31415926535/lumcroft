// The Contact page Telegram route, tested with a mocked Bot API.
//
// No network and no real token are used. The mock records each sendMessage
// call, so the tests can check the destination, the text and what is refused.

import assert from "node:assert/strict";
import test from "node:test";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db } from "../src/db.ts";

const db: Db = {
  async run() {
    return [[{ ok: 1 }]];
  },
};

const open = async () => db;
const tokenEnv: ApiEnv = { TELEGRAM_BOT_TOKEN: "123456:test-token" };

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

function mockTelegram(answer: () => Response = () => Response.json({ ok: true, result: {} })): Sent[] {
  const sent: Sent[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    });
    return answer();
  }) as typeof fetch;
  return sent;
}

async function call(
  env: ApiEnv,
  body: unknown,
  options: { method?: string; headers?: Record<string, string>; ip?: string } = {},
): Promise<{ status: number; body: Record<string, unknown>; url: string }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(options.headers ?? {}),
  };
  if (options.ip) {
    headers["cf-connecting-ip"] = options.ip;
  }
  const response = await handleApi(
    new Request("https://shelf.test/v1/contact/telegram", {
      method: options.method ?? "POST",
      headers,
      body: options.method === "GET" ? undefined : JSON.stringify(body),
    }),
    env,
    open,
  );
  assert.ok(response, "the route answers");
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    url: response.url,
  };
}

test("Telegram is off without a token and health says so", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const answer = await call({}, { name: "Visitor", message: "Hello" });
  assert.equal(answer.status, 503);
  assert.match(String(answer.body.error), /Telegram is not set up yet/);
  assert.equal(sent.length, 0);

  const health = await handleApi(new Request("https://shelf.test/health"), {}, open);
  assert.ok(health);
  const healthBody = (await health.json()) as Record<string, unknown>;
  assert.equal(healthBody.telegram, "unset");

  const ready = await handleApi(new Request("https://shelf.test/health"), tokenEnv, open);
  assert.ok(ready);
  assert.equal(((await ready.json()) as Record<string, unknown>).telegram, "set");
});

test("a message is sent as plain text to the fixed chat", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const answer = await call(
    tokenEnv,
    {
      name: "Test Visitor",
      email: "visitor@example.com",
      message: "TEST message for Pagefold.",
      // A visitor must not be able to pick another destination.
      chat_id: 999,
      chatId: "999",
    },
    { ip: "203.0.113.10" },
  );
  assert.equal(answer.status, 200);
  assert.equal(answer.body.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://api.telegram.org/bot123456:test-token/sendMessage");
  const sentBody = sent[0]?.body ?? {};
  assert.equal(sentBody.chat_id, 476960829);
  assert.equal(sentBody.parse_mode, undefined);
  const text = String(sentBody.text);
  assert.match(text, /Test Visitor/);
  assert.match(text, /visitor@example\.com/);
  assert.match(text, /TEST message for Pagefold\./);
});

test("the reply email is optional and named as not given", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const answer = await call(tokenEnv, { name: "Visitor", email: "", message: "Hello" }, { ip: "203.0.113.11" });
  assert.equal(answer.status, 200);
  assert.match(String(sent[0]?.body.text), /Reply email: not given/);
});

test("bad input gets a clear error and sends nothing", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ name: "", message: "Hello" }, /Enter your name/],
    [{ name: "Visitor", email: "not-an-email", message: "Hello" }, /email address/],
    [{ name: "Visitor", message: "" }, /Enter your message/],
    [{ name: "Visitor", message: "a".repeat(4001) }, /4000 characters/],
  ];
  let index = 0;
  for (const [body, sentence] of cases) {
    index += 1;
    const answer = await call(tokenEnv, body, { ip: `203.0.113.${20 + index}` });
    assert.equal(answer.status, 400);
    assert.match(String(answer.body.error), sentence);
  }
  assert.equal(sent.length, 0);
});

test("the honeypot stops bots without sending", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const answer = await call(
    tokenEnv,
    { name: "Bot", email: "bot@example.com", message: "Buy things", website: "https://spam.example" },
    { ip: "203.0.113.30" },
  );
  assert.equal(answer.status, 200);
  assert.equal(sent.length, 0);
});

test("a Telegram failure is returned as a clear error", async (t) => {
  mockTelegram(() => Response.json({ ok: false, description: "Bad Request" }, { status: 400 }));
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const answer = await call(tokenEnv, { name: "Visitor", message: "Hello" }, { ip: "203.0.113.31" });
  assert.equal(answer.status, 502);
  assert.match(String(answer.body.error), /Telegram could not send the message/);
});

test("one address is rate limited and another address is not", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env: ApiEnv = {
    TELEGRAM_BOT_TOKEN: "123456:test-token",
    CONTACT_RATE_PER_MINUTE: "2",
    CONTACT_RATE_PER_HOUR: "5",
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = await call(env, { name: "Visitor", message: `Hello ${attempt}` }, { ip: "203.0.113.40" });
    assert.equal(answer.status, 200);
  }
  const third = await call(env, { name: "Visitor", message: "Hello again" }, { ip: "203.0.113.40" });
  assert.equal(third.status, 429);
  assert.match(String(third.body.error), /Too many messages/);
  assert.equal(sent.length, 2);

  const other = await call(env, { name: "Visitor", message: "Hello from another address" }, { ip: "203.0.113.41" });
  assert.equal(other.status, 200);
  assert.equal(sent.length, 3);
});

test("the proxy address is trusted only with the shared proof", async (t) => {
  const sent = mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env: ApiEnv = {
    TELEGRAM_BOT_TOKEN: "123456:test-token",
    PAGEFOLD_PROXY_SECRET: "proxy-secret-for-contact-test",
    CONTACT_RATE_PER_MINUTE: "1",
    CONTACT_RATE_PER_HOUR: "5",
  };
  const proof = { "x-pagefold-proxy": "proxy-secret-for-contact-test" };
  const first = await call(env, { name: "Visitor", message: "One" }, {
    headers: { ...proof, "x-pagefold-client-ip": "203.0.113.50" },
  });
  assert.equal(first.status, 200);
  const second = await call(env, { name: "Visitor", message: "Two" }, {
    headers: { ...proof, "x-pagefold-client-ip": "203.0.113.50" },
  });
  assert.equal(second.status, 429);
  // A forged header without the proof cannot choose another visitor's bucket.
  const forged = await call(env, { name: "Visitor", message: "Three" }, {
    headers: { "x-pagefold-client-ip": "203.0.113.50" },
    ip: "198.51.100.60",
  });
  assert.equal(forged.status, 200);
  assert.equal(sent.length, 2);
});

test("only POST is accepted on the Telegram route", async (t) => {
  mockTelegram();
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const answer = await call(tokenEnv, undefined, { method: "GET" });
  assert.equal(answer.status, 405);
});

const originalFetch = globalThis.fetch;
