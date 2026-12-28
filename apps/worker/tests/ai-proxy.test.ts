// The AI proxy Worker, tested in-process with a fake Durable Object storage,
// a mocked Groq endpoint and a mocked Workers AI binding. No network and no
// real key are used.

import assert from "node:assert/strict";
import { test } from "node:test";

// @ts-expect-error the proxy source is plain JavaScript in tools/.
import proxyWorker, { AiRateLimiter } from "../../../tools/ai-proxy/worker.mjs";

const ALLOWED_ORIGIN = "https://lumcroft.pages.dev";
const PORTFOLIO_ORIGIN = "https://nanograf31415926535.github.io";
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
  aiRun?: (model: string, input: Record<string, unknown>) => Promise<unknown>,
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
    ...(aiRun ? { AI: { run: aiRun } } : {}),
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

function groqStatusStub(
  status: number,
  body: Record<string, unknown> = { error: { message: "rate limit reached" } },
): { calls: number } {
  const counter = { calls: 0 };
  globalThis.fetch = (async () => {
    counter.calls += 1;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return counter;
}

function aiStub(answer = "Fallback answer."): {
  calls: { model: string; input: Record<string, unknown> }[];
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
} {
  const calls: { model: string; input: Record<string, unknown> }[] = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      return { response: answer };
    },
  };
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

test("the AI proxy rejects an unknown origin and keeps the site origin working", async () => {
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
    assert.equal(allowed.headers.get("x-ai-provider"), "groq");
    assert.equal((await allowed.json()).text, "One answer.");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(calls[0]?.headers.authorization, `Bearer ${groqKey}`);
    assert.equal(calls[0]?.body.model, "openai/gpt-oss-20b");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a spoofed portfolio origin without the shared secret gets 401", async () => {
  const store = makeStore();
  const { env } = makeEnv(store);
  const { calls } = groqStub();
  try {
    const spoofed = await proxyWorker.fetch(
      proxyRequest({ origin: PORTFOLIO_ORIGIN }),
      env,
    );
    assert.equal(spoofed.status, 401, "Origin is client controlled and never replaces the secret");
    assert.equal(spoofed.headers.get("access-control-allow-origin"), PORTFOLIO_ORIGIN);
    assert.equal(calls.length, 0, "a rejected caller never reaches the model");
    assert.equal(store.map.size, 0, "a rejected caller never reaches the limiter");

    const portfolioWithSecret = await proxyWorker.fetch(
      proxyRequest({ origin: PORTFOLIO_ORIGIN, authorization: `Bearer ${proxySecret}` }),
      env,
    );
    assert.equal(portfolioWithSecret.status, 200);
    assert.equal(portfolioWithSecret.headers.get("access-control-allow-origin"), PORTFOLIO_ORIGIN);
    assert.equal(portfolioWithSecret.headers.get("x-ai-provider"), "groq");
    assert.equal(((await portfolioWithSecret.json()) as { text: string }).text, "One answer.");
    assert.equal(calls.length, 1);

    const lumcroftNoKey = await proxyWorker.fetch(
      proxyRequest({ origin: ALLOWED_ORIGIN }),
      env,
    );
    assert.equal(lumcroftNoKey.status, 401);
    assert.equal(lumcroftNoKey.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);

    const unknown = await proxyWorker.fetch(
      proxyRequest({ origin: "https://evil.example" }),
      env,
    );
    assert.equal(unknown.status, 403);
    assert.equal(calls.length, 1, "a rejected caller never reaches the model");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the portfolio origin gets a CORS preflight without a secret", async () => {
  const store = makeStore();
  const { env } = makeEnv(store);
  const response = await proxyWorker.fetch(
    new Request("https://artem-ai-proxy.test/", {
      method: "OPTIONS",
      headers: {
        origin: PORTFOLIO_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    }),
    env,
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), PORTFOLIO_ORIGIN);
  assert.match(response.headers.get("access-control-allow-methods") ?? "", /POST/);
  assert.match(response.headers.get("access-control-allow-headers") ?? "", /content-type/);
  assert.equal(response.headers.get("access-control-expose-headers"), "x-ai-provider");
});

test("the portfolio origin keeps the per-IP limit and Workers AI fallback with the secret", async () => {
  const store = makeStore();
  const ai = aiStub("Portfolio fallback.");
  const { env } = makeEnv(
    store,
    {
      AI_PROXY_RATE_PER_MINUTE: "2",
      AI_PROXY_RATE_PER_HOUR: "100",
      AI_PROXY_DAILY_CAP: "100",
    },
    ai.run,
  );
  groqStatusStub(429);
  try {
    const ask = () =>
      proxyWorker.fetch(
        proxyRequest({
          origin: PORTFOLIO_ORIGIN,
          authorization: `Bearer ${proxySecret}`,
          "x-pagefold-client-ip": "ip:198.51.100.9",
        }),
        env,
      );
    const first = await ask();
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("access-control-allow-origin"), PORTFOLIO_ORIGIN);
    assert.equal(first.headers.get("x-ai-provider"), "workers-ai");
    assert.equal(((await first.json()) as { text: string }).text, "Portfolio fallback.");
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 429);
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

test("the AI proxy uses Workers AI when Groq returns 429, a quota error or a 5xx", async () => {
  const cases: [number, Record<string, unknown>][] = [
    [429, { error: { message: "rate limit reached" } }],
    [503, { error: { message: "service unavailable" } }],
    [403, { error: { message: "quota exceeded" } }],
  ];
  for (const [status, body] of cases) {
    const store = makeStore();
    const ai = aiStub();
    const { env } = makeEnv(store, {}, ai.run);
    groqStatusStub(status, body);
    try {
      const response = await proxyWorker.fetch(
        proxyRequest({ authorization: `Bearer ${proxySecret}` }),
        env,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("x-ai-provider"), "workers-ai");
      assert.equal(((await response.json()) as { text: string }).text, "Fallback answer.");
      assert.equal(ai.calls.length, 1);
      assert.equal(ai.calls[0]?.model, "@cf/meta/llama-3.1-8b-instruct-fast");
      assert.deepEqual(ai.calls[0]?.input.messages, chatBody().messages);
      assert.equal(ai.calls[0]?.input.max_tokens, 1000);
      assert.equal(ai.calls[0]?.input.temperature, 0.7);
    } finally {
      globalThis.fetch = realFetch;
    }
  }
});

test("the AI proxy uses Workers AI when there is no Groq key", async () => {
  const store = makeStore();
  const ai = aiStub("Free answer.");
  const { env } = makeEnv(store, {}, ai.run);
  delete env.GROQ_API_KEY;
  const response = await proxyWorker.fetch(
    proxyRequest({ authorization: `Bearer ${proxySecret}` }),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-ai-provider"), "workers-ai");
  assert.equal(((await response.json()) as { text: string }).text, "Free answer.");
  assert.equal(ai.calls.length, 1);
});

test("the AI proxy answers a calm JSON error when both providers fail and exposes no key", async () => {
  const store = makeStore();
  const ai = aiStub("");
  const { env } = makeEnv(store, {}, ai.run);
  groqStatusStub(429);
  try {
    const response = await proxyWorker.fetch(
      proxyRequest({ authorization: `Bearer ${proxySecret}` }),
      env,
    );
    assert.equal(response.status, 502);
    const raw = await response.text();
    assert.match(raw, /taking a short break/i);
    assert.ok(!raw.includes(groqKey), "the Groq key must not leak");
    assert.ok(!raw.includes(proxySecret), "the shared secret must not leak");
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
