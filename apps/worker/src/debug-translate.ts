// Temporary diagnostic endpoint for translation upstream checks.
import { fetchWithTimeout } from "./translate.ts";

export async function handleTranslateDebug(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const target = url.searchParams.get("target") ?? "es";
  const text = url.searchParams.get("text") ?? "The quick brown fox jumps over the lazy dog.";
  const checks: Array<{ name: string; url: string; init?: RequestInit }> = [];
  for (const base of [
    "https://clients5.google.com/translate_a/t",
    "https://translate.googleapis.com/translate_a/t",
    "https://translate.google.com/translate_a/t",
  ]) {
    const params = new URLSearchParams({ client: "dict-chrome-ex", sl: "auto", tl: target, q: text });
    checks.push({ name: base, url: `${base}?${params.toString()}` });
  }
  {
    const params = new URLSearchParams({ client: "gtx", sl: "auto", tl: target, dt: "t", q: text });
    checks.push({
      name: "translate.googleapis.com/single",
      url: `https://translate.googleapis.com/translate_a/single?${params.toString()}`,
    });
  }
  {
    const params = new URLSearchParams({ q: text, langpair: `autodetect|${target}` });
    checks.push({ name: "mymemory", url: `https://api.mymemory.translated.net/get?${params.toString()}` });
  }
  const results = [];
  for (const check of checks) {
    const started = Date.now();
    try {
      const response = await fetchWithTimeout(
        check.url,
        { method: "GET", headers: { accept: "application/json" } },
        15_000,
      );
      const body = (await response.text()).slice(0, 300);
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
