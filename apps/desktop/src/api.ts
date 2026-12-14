// The one door to the shelf, the store and the system.
//
// The pages call `api` and do not know which shell answers. In the Tauri
// window the desktop file is loaded; in a browser the web file is used. The
// desktop file is loaded only when it is needed, so the web build carries no
// Tauri code.

import type * as Desktop from "./desktop-api";
import { OPENABLE_EXTENSIONS } from "./openable";
import { demoMode, live } from "./platform";
import { webApi } from "./platform/web-api";

export { OPENABLE_EXTENSIONS, live };

type Api = typeof Desktop.desktopApi;

/// The desktop answer, loaded on the first call. A browser never loads it.
const desktop: Promise<Api> | null =
  live || demoMode ? import("@desktop-api").then((module) => module.desktopApi) : null;

function method<Name extends keyof Api>(name: Name): Api[Name] {
  if (desktop) {
    return ((...args: unknown[]) =>
      desktop.then((api) =>
        (api[name] as unknown as (...values: unknown[]) => unknown)(...args),
      )) as Api[Name];
  }
  return webApi[name];
}

export const api = new Proxy({} as Api, {
  get(_target, property) {
    if (typeof property !== "string") {
      return undefined;
    }
    return method(property as keyof Api);
  },
});

export function errorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong.";
}
