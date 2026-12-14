// The web build never loads the Tauri answer. This file lets the shared
// `api.ts` name the same module without pulling `@tauri-apps` into the web
// bundle. If a Tauri call ever reaches it, the page hears why.

import type * as Desktop from "../desktop-api";

type Api = typeof Desktop.desktopApi;

const missing = () => {
  throw new Error("The Tauri side is not part of the web build.");
};

export const desktopApi = new Proxy({} as Api, {
  get() {
    return missing;
  },
});
