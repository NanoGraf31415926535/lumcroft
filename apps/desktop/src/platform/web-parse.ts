// EPUB parsing in the browser, through the Rust parser in WebAssembly.
//
// The module is `crates/pagefold-wasm`. It builds `pagefold_wasm.js` and
// `pagefold_wasm_bg.wasm` into `public/wasm` before the web bundle is built.
// It is fetched the first time a book is opened, not on the first page load.

import type { Document } from "../types";

interface WasmModule {
  default: (input?: string | URL | Request | Response | BufferSource) => Promise<unknown>;
  parse_epub: (bytes: Uint8Array) => string;
}

const MAX_INPUT_BYTES = 64 * 1024 * 1024;

let loading: Promise<WasmModule> | null = null;

function load(): Promise<WasmModule> {
  loading ??= (async () => {
    const moduleUrl = new URL("wasm/pagefold_wasm.js", document.baseURI).href;
    const module = (await import(/* @vite-ignore */ moduleUrl)) as WasmModule;
    await module.default();
    return module;
  })();
  return loading;
}

/** Parse one EPUB with the same Rust parser that the desktop app uses. */
export async function parseEpub(bytes: Uint8Array): Promise<Document> {
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new Error("This file is larger than 64 MB, so it was not opened.");
  }
  const module = await load();
  const json = module.parse_epub(bytes);
  return JSON.parse(json) as Document;
}
