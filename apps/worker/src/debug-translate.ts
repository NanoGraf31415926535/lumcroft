// Temporary diagnostic endpoint for translation upstream checks.
import { fetchWithTimeout } from "./translate.ts";

export async function handleTranslateDebug(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const target = url.searchParams.get("target") ?? "es";
  const text = url.searchParams.get("text") ?? "The quick brown fox jumps over the lazy dog.";
  const browser = {
    accept: "application/json",
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };
  const checks: Array<{ name: string; url: string; init: RequestInit }> = [];
  const google = new URLSearchParams({ client: "dict-chrome-ex", sl: "auto", tl: target, q: text });
  checks.push({
    name: "google clients5 + browser headers",
    url: `https://clients5.google.com/translate_a/t?${google.toString()}`,
    init: { method: "GET", headers: { ...browser, referer: "https://translate.google.com/" } },
  });
  const single = new URLSearchParams({ client: "gtx", sl: "auto", tl: target, dt: "t", q: text });
  checks.push({
    name: "google single + browser headers",
    url: `https://translate.googleapis.com/translate_a/single?${single.toString()}`,
    init: { method: "GET", headers: { ...browser, referer: "https://translate.google.com/" } },
  });
  const mm = new URLSearchParams({ q: text, langpair: `autodetect|${target}` });
  checks.push({
    name: "mymemory + browser headers",
    url: `https://api.mymemory.translated.net/get?${mm.toString()}`,
    init: { method: "GET", headers: { ...browser, referer: "https://mymemory.translated.net/" } },
  });
  const mmEmail = new URLSearchParams({
    q: text,
    langpair: `autodetect|${target}`,
    de: "reader@pagefold.app",
  });
  checks.push({
    name: "mymemory + email",
    url: `https://api.mymemory.translated.net/get?${mmEmail.toString()}`,
    init: { method: "GET", headers: { ...browser, referer: "https://mymemory.translated.net/" } },
  });
  checks.push({
    name: "deepl oneshot",
    url: "https://oneshot-free.www.deepl.com/v1/translate",
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "None",
        "user-agent":
          "DeepL-iOS/26.42 CFNetwork/3826.500.131 Darwin/24.5.0",
      },
      body: JSON.stringify({ text: [text], target_lang: target.toUpperCase() }),
    },
  });
  checks.push({
    name: "libretranslate cutie",
    url: "https://translate.cutie.dating/translate",
    init: {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ q: text, source: "auto", target, format: "text" }),
    },
  });
  checks.push({
    name: "libretranslate fedilab",
    url: "https://translate.fedilab.app/translate",
    init: {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ q: text, source: "auto", target, format: "text" }),
    },
  });
  checks.push({
    name: "mozhi",
    url: `https://mozhi.aryak.me/api/translate?from=auto&to=${target}&engine=google&text=${encodeURIComponent(text)}`,
    init: { method: "GET", headers: browser },
  });
  checks.push({
    name: "simplytranslate",
    url: `https://simplytranslate.org/api/translate/?engine=google&from=auto&to=${target}&text=${encodeURIComponent(text)}`,
    init: { method: "GET", headers: browser },
  });
  checks.push({
    name: "lingva.ml",
    url: `https://lingva.ml/api/v1/auto/${target}/${encodeURIComponent(text)}`,
    init: { method: "GET", headers: browser },
  });
  const results = [];
  for (const check of checks) {
    const started = Date.now();
    try {
      const response = await fetchWithTimeout(check.url, check.init, 15_000);
      const body = (await response.text()).slice(0, 240);
      results.push({ name: check.name, status: response.status, ms: Date.now() - started, body });
    } catch (error) {
      results.push({
        name: check.name,
        error: error instanceof Error ? error.message : String(error),
        ms: Date.now() - started,
      });
    }
  }
  return new Response(JSON.stringify({ target, results }, null, 2), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
