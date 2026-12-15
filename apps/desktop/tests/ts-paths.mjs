// Let the Node test runner follow the app's extensionless TypeScript imports.
// The app is bundled by Vite, which writes ".ts" itself; Node needs the hook.

import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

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
  load(url, context, nextLoad) {
    if (url.includes("?raw")) {
      const file = fileURLToPath(url.split("?")[0]);
      return {
        format: "module",
        shortCircuit: true,
        source: `export default ${JSON.stringify(readFileSync(file, "utf8"))};`,
      };
    }
    if (url.endsWith(".css")) {
      return { format: "module", shortCircuit: true, source: "export default {};" };
    }
    return nextLoad(url, context);
  },
});
