// The Chrome/Lumcroft AI proxy.
//
// Only the Lumcroft Worker may call this Worker. Every request must carry the
// shared secret in `Authorization: Bearer ...`; any other caller gets 401.
// Browser calls are accepted only from the real site origin. Limits are kept
// in one Durable Object: per visitor/address per minute and hour, plus one
// daily cap for everyone.

const DEFAULT_ALLOWED_ORIGIN = "https://lumcroft.pages.dev";
const PORTFOLIO_ORIGIN = "https://nanograf31415926535.github.io";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MODEL = "openai/gpt-oss-20b";
// Workers AI is the free fallback when Groq is rate limited, out of quota or
// returns a server error. The native AI binding needs no key.
const WORKERS_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const MAX_BODY_BYTES = 512 * 1024;
const MAX_MESSAGE_CHARS = 500_000;
const MAX_MESSAGES = 40;
const DAY_MS = 86_400_000;

function positive(value, fallback) {
  const found = Number(String(value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

async function sameText(first, second) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(first)),
    crypto.subtle.digest("SHA-256", encoder.encode(second)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let gap = 0;
  for (let index = 0; index < a.length; index += 1) {
    gap |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return gap === 0;
}

function allowedOriginsOf(env) {
  const configured = String(env.ALLOWED_ORIGIN ?? DEFAULT_ALLOWED_ORIGIN).trim().replace(/\/+$/, "");
  const origins = new Set([PORTFOLIO_ORIGIN]);
  if (configured) {
    origins.add(configured);
  }
  return origins;
}

function corsFor(origin, allowedOrigins) {
  if (!origin || !allowedOrigins.has(origin)) {
    return {};
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, x-pagefold-client-ip",
    "access-control-max-age": "86400",
    "access-control-expose-headers": "x-ai-provider",
    vary: "Origin",
  };
}

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function textFrom(data) {
  if (typeof data?.response === "string" && data.response.trim()) {
    return data.response.trim();
  }
  if (typeof data?.text === "string" && data.text.trim()) {
    return data.text.trim();
  }
  const first = data?.choices?.[0]?.message?.content;
  return typeof first === "string" ? first.trim() : "";
}

function isQuotaError(text) {
  return /quota|insufficient|rate.?limit|too many requests|exceeded/i.test(text);
}

async function askWorkersAi(ai, input) {
  try {
    const data = await ai.run(WORKERS_AI_MODEL, input);
    return textFrom(data);
  } catch {
    return "";
  }
}

async function authorized(request, env) {
  const secret = String(env.AI_PROXY_SECRET ?? "").trim();
  if (!secret) {
    return false;
  }
  const header = String(request.headers.get("authorization") ?? "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    return false;
  }
  return sameText(match[1].trim(), secret);
}

/// One global limiter for every caller. State is a single JSON object in
/// Durable Object storage, updated in a transaction so counts are atomic.
export class AiRateLimiter {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    let input;
    try {
      input = await request.json();
    } catch {
      return json(400, { error: "Bad limiter request." });
    }
    const now = Number(input?.now) || Date.now();
    const key = String(input?.key || "unknown").slice(0, 200);
    const perMinute = positive(this.env.AI_PROXY_RATE_PER_MINUTE, 6);
    const perHour = positive(this.env.AI_PROXY_RATE_PER_HOUR, 40);
    const dailyCap = positive(this.env.AI_PROXY_DAILY_CAP, 300);
    const day = Math.floor(now / DAY_MS);
    const hour = Math.floor(now / 3_600_000);
    const minute = Math.floor(now / 60_000);

    return await this.state.storage.transaction(async (txn) => {
      let data = (await txn.get("counters")) ?? { day, dayUsed: 0, ips: {} };
      if (!data || typeof data !== "object" || data.day !== day || !data.ips) {
        data = { day, dayUsed: 0, ips: {} };
      }
      const names = Object.keys(data.ips);
      if (names.length > 500) {
        for (const name of names) {
          const held = data.ips[name];
          if (!held || held.hour !== hour) {
            delete data.ips[name];
          }
        }
      }
      const held = data.ips[key] ?? { minute, minuteUsed: 0, hour, hourUsed: 0 };
      const entry = {
        minute: held.minute === minute ? held.minute : minute,
        minuteUsed: held.minute === minute ? held.minuteUsed : 0,
        hour: held.hour === hour ? held.hour : hour,
        hourUsed: held.hour === hour ? held.hourUsed : 0,
      };
      if (data.dayUsed >= dailyCap) {
        return json(200, {
          allowed: false,
          daily: true,
          retryAfter: Math.max(1, Math.ceil(((day + 1) * DAY_MS - now) / 1000)),
        });
      }
      if (entry.minuteUsed >= perMinute) {
        return json(200, {
          allowed: false,
          daily: false,
          retryAfter: Math.max(1, Math.ceil(((minute + 1) * 60_000 - now) / 1000)),
        });
      }
      if (entry.hourUsed >= perHour) {
        return json(200, {
          allowed: false,
          daily: false,
          retryAfter: Math.max(1, Math.ceil(((hour + 1) * 3_600_000 - now) / 1000)),
        });
      }
      entry.minuteUsed += 1;
      entry.hourUsed += 1;
      data.ips[key] = entry;
      data.dayUsed += 1;
      await txn.put("counters", data);
      return json(200, { allowed: true });
    });
  }
}

function limiterStub(env) {
  const namespace = env.AI_LIMITER;
  if (!namespace) {
    return null;
  }
  if (typeof namespace.idFromName === "function" && typeof namespace.get === "function") {
    return namespace.get(namespace.idFromName("global"));
  }
  return null;
}

export default {
  async fetch(request, env) {
    const allowedOrigins = allowedOriginsOf(env);
    const origin = (request.headers.get("origin") ?? "").trim();
    if (origin && !allowedOrigins.has(origin)) {
      return json(403, { error: "Origin not allowed." });
    }
    const cors = corsFor(origin, allowedOrigins);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    // The shared secret is required for every model call. The Origin header is
    // set by the caller, so it never replaces the secret; it only decides CORS.
    if (!(await authorized(request, env))) {
      return json(401, { error: "Unauthorized." }, cors);
    }
    if (request.method !== "POST") {
      return json(405, { error: "The AI proxy answers POST only." }, cors);
    }

    const stated = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(stated) && stated > MAX_BODY_BYTES) {
      return json(413, { error: "The request is too large." }, cors);
    }
    const raw = await request.text().catch(() => "");
    if (raw.length > MAX_BODY_BYTES) {
      return json(413, { error: "The request is too large." }, cors);
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: "The request is not JSON." }, cors);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json(400, { error: "The request must be a JSON object." }, cors);
    }
    const source = body.messages;
    if (!Array.isArray(source) || source.length === 0 || source.length > MAX_MESSAGES) {
      return json(400, { error: "Add one or more messages." }, cors);
    }
    const messages = [];
    let chars = 0;
    for (const item of source) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return json(400, { error: "That message is not valid." }, cors);
      }
      const role = item.role;
      const content = item.content;
      if (
        (role !== "system" && role !== "user" && role !== "assistant") ||
        typeof content !== "string"
      ) {
        return json(400, { error: "That message is not valid." }, cors);
      }
      chars += content.length;
      if (chars > MAX_MESSAGE_CHARS) {
        return json(413, { error: "The messages are too long." }, cors);
      }
      messages.push({ role, content });
    }

    const groqKey = String(env.GROQ_API_KEY ?? "").trim();
    const ai = env.AI && typeof env.AI.run === "function" ? env.AI : null;
    if (!groqKey && !ai) {
      return json(503, { error: "The AI service is not set up." }, cors);
    }

    const stub = limiterStub(env);
    if (!stub) {
      return json(503, { error: "The AI rate limiter is not set up." }, cors);
    }
    const visitor =
      (request.headers.get("x-pagefold-client-ip") ?? "").trim() ||
      (request.headers.get("cf-connecting-ip") ?? "").trim() ||
      "unknown";
    let gate;
    try {
      const reply = await stub.fetch("https://limiter/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: visitor.slice(0, 200), now: Date.now() }),
      });
      gate = reply.ok ? await reply.json() : null;
    } catch {
      gate = null;
    }
    if (!gate) {
      return json(503, { error: "The AI rate limiter could not answer." }, cors);
    }
    if (gate.allowed !== true) {
      return json(
        429,
        {
          error: gate.daily
            ? "The AI helper has reached its limit for today. Try again tomorrow."
            : "Too many AI requests. Try again in a moment.",
        },
        { ...cors, ...(gate.retryAfter ? { "retry-after": String(gate.retryAfter) } : {}) },
      );
    }

    const maxTokens = Number.isFinite(Number(body.max_tokens))
      ? Math.min(1200, Math.max(1, Math.floor(Number(body.max_tokens))))
      : 1000;
    const temperature = Number.isFinite(Number(body.temperature))
      ? Math.min(2, Math.max(0, Number(body.temperature)))
      : 0.7;
    const forceFallback = String(env.AI_PROXY_FORCE_FALLBACK ?? "").trim() === "1";
    const input = { messages, max_tokens: maxTokens, temperature };
    let fallback = forceFallback || !groqKey;
    if (!forceFallback && groqKey) {
      try {
        const upstream = await fetch(GROQ_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${groqKey}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ model: MODEL, ...input }),
          signal: AbortSignal.timeout(25_000),
        });
        const raw = await upstream.text().catch(() => "");
        if (upstream.ok) {
          const text = textFrom(parseJson(raw));
          if (text) {
            return json(200, { text }, { ...cors, "x-ai-provider": "groq" });
          }
          fallback = true;
        } else if (upstream.status === 429 || upstream.status >= 500 || isQuotaError(raw)) {
          fallback = true;
        } else {
          return json(
            upstream.status === 429 ? 429 : 502,
            { error: "The AI service answered with an error. Try again in a moment." },
            cors,
          );
        }
      } catch {
        fallback = true;
      }
    }
    if (fallback && ai) {
      const text = await askWorkersAi(ai, input);
      if (text) {
        return json(200, { text }, { ...cors, "x-ai-provider": "workers-ai" });
      }
    }
    return json(
      502,
      { error: "The AI helper is taking a short break. Try again in a moment." },
      cors,
    );
  },
};
