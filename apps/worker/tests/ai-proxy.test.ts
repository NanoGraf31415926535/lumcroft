// The AI proxy Worker, tested in-process with a fake Durable Object storage
// and a mocked Groq endpoint. No network and no real key are used.

import assert from "node:assert/strict";
import { test } from "node:test";

// @ts-expect-error the proxy source is plain JavaScript in tools/.
import proxyWorker, { AiRateLimiter } from "../../../tools/ai-proxy/worker.mjs";

const ALLOWED_ORIGIN = "https://pagefold-23p.pages.dev";
const proxySecret = "test-shared-secret-for-ai-proxy";
const groqKey = "test-groq-key";

interface Store {
  map: Map<string, unknown>;
  state: {
    storage: {
      get(key: string): Promise<unknown>;
      put(key: string, value: unknown): Promise<void>;
      transaction<T>(
        closure: (txn: {
          get(key: string): Promise<unknown>;
          put(key: string, value: unknown): Promise<void>;
        }) => Promise<T>,
      ): Promise<T>;
    };
  };
}

function makeStore(): Store {
  const map = new Map<string, unknown>();
  return {
    map,
    state: {
      storage: {
        async get(key) {
          return map.get(key);
        },
        async put(key, value) {
          map.set(key, value);
        },
        async transaction(closure) {
          return await closure({
            get: async (key) => map.get(key),
            put: async (key, value) => {
              map.set(key, value);
            },
          });
        },
      },
    },
  };
}

function makeEnv(
  store: Store,
  limits: Record<string, string> = {},
): {
  env: Record<string, unknown>;
  limiterCalls: number;
} {
  const limiter = new AiRateLimiter(store.state, {
    AI_PROXY_RATE_PER_MINUTE: "6",
    AI_PROXY_RATE_PER_HOUR: "40",
    AI_PROXY_DAILY_CAP: "300",
    ...limits,
  });
  const counter = { limiterCalls: 0 };
  const env = {
    AI_PROXY_SECRET: proxySecret,
    GROQ_API_KEY: groqKey,
    ALLOWED_ORIGIN,
    AI_LIMITER: {
      idFromName: () => "global",
      get: () => ({
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          counter.limiterCalls += 1;
          return await limiter.fetch(new Request(input, init));
        },
      }),
    },
    ...limits,
  };
  return { env, get limiterCalls() { return counter.limiterCalls; } };
}

function chatBody(): Record<string, unknown> {
  return {
    messages: [{ role: "user", content: "Say one sentence." }],
    temperature: 0.7,
    max_tokens: 1000,
  };
}

function proxyRequest(headers: Record<string, string> = {}): Request {
  return new Request("https://artem-ai-proxy.test/", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(chatBody()),
  });
}

const realFetch = globalThis.fetch;

function groqStub(): { calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] } {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ choices: [{ message: { content: "One answer." } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls };
}

test("the AI proxy rejects callers without the shared secret with 401", async () => {
  const store = makeStore();
  const { env } = makeEnv(store);
  const missing = await proxyWorker.fetch(proxyRequest(), env);
  assert.equal(missing.status, 401);
  const wrong = await proxyWorker.fetch(
    proxyRequest({ authorization: "Bearer not-the-right-secret" }),
    env,
  );
  assert.equal(wrong.status, 401);
  assert.equal(store.map.size, 0, "a rejected caller never reaches the limiter or model");
});

test("the AI proxy allows only the real site origin, and CORS names that origin", async () => {
  const store = makeStore();
  const { env } = makeEnv(store);
  const { calls } = groqStub();
  try {
    const evil = await proxyWorker.fetch(
      proxyRequest({ authorization: `Bearer ${proxySecret}`, origin: "https://evil.example" }),
      env,
    );
    assert.equal(evil.status, 403);
    assert.equal(calls.length, 0);

    const allowed = await proxyWorker.fetch(
      proxyRequest({ authorization: `Bearer ${proxySecret}`, origin: ALLOWED_ORIGIN }),
      env,
    );
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.equal((await allowed.json()).text, "One answer.");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(calls[0]?.headers.authorization, `Bearer ${groqKey}`);
    assert.equal(calls[0]?.body.model, "openai/gpt-oss-20b");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the AI proxy enforces a per-IP limit and a separate daily cap", async () => {
  const store = makeStore();
  const { env } = makeEnv(store, {
    AI_PROXY_RATE_PER_MINUTE: "2",
    AI_PROXY_RATE_PER_HOUR: "100",
    AI_PROXY_DAILY_CAP: "100",
  });
  groqStub();
  try {
    const ask = (clientIp: string) =>
      proxyWorker.fetch(
        proxyRequest({
          authorization: `Bearer ${proxySecret}`,
          "x-pagefold-client-ip": clientIp,
        }),
        env,
      );
    assert.equal((await ask("ip:203.0.113.1")).status, 200);
    assert.equal((await ask("ip:203.0.113.1")).status, 200);
    const third = await ask("ip:203.0.113.1");
    assert.equal(third.status, 429);
    assert.match(String(((await third.json()) as { error: string }).error), /Too many AI requests/);
    assert.equal((await ask("ip:203.0.113.2")).status, 200, "another IP is not blocked");

    const dailyStore = makeStore();
    const daily = makeEnv(dailyStore, {
      AI_PROXY_RATE_PER_MINUTE: "100",
      AI_PROXY_RATE_PER_HOUR: "100",
      AI_PROXY_DAILY_CAP: "2",
    });
    const askDaily = (clientIp: string) =>
      proxyWorker.fetch(
        proxyRequest({
          authorization: `Bearer ${proxySecret}`,
          "x-pagefold-client-ip": clientIp,
        }),
        daily.env,
      );
    assert.equal((await askDaily("ip:203.0.113.10")).status, 200);
    assert.equal((await askDaily("ip:203.0.113.11")).status, 200);
    const capped = await askDaily("ip:203.0.113.12");
    assert.equal(capped.status, 429);
    assert.match(String(((await capped.json()) as { error: string }).error), /today/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the AI proxy checks message shape and does not call Groq for bad input", async () => {
  const store = makeStore();
  const { env } = makeEnv(store);
  const { calls } = groqStub();
  try {
    const response = await proxyWorker.fetch(
      new Request("https://artem-ai-proxy.test/", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${proxySecret}`,
        },
        body: JSON.stringify({ messages: [{ role: "user", content: 42 }] }),
      }),
      env,
    );
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
