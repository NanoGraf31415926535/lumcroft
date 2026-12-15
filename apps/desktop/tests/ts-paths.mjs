// Let the Node test runner follow the app's extensionless TypeScript imports.
// The app is bundled by Vite, which writes ".ts" itself; Node needs the hook.

import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      !/\.[cm]?[jt]sx?$/.test(specifier)
    ) {
      for (const ext of [".ts", ".tsx", ".js", ".mjs"]) {
        try {
          return nextResolve(`${specifier}${ext}`, context);
        } catch {
          // try the next ending
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
