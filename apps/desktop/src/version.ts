// The one version number the app and the web build show.
//
// The release tool writes the version to `apps/desktop/package.json` and
// `apps/desktop/src-taurid/tauri.conf.json` together. Settings reads it from
// here, so the About card never drifts from the installed build.

import packageInfo from "../package.json" with { type: "json" };

export const APP_VERSION: string =
  typeof packageInfo.version === "string" && packageInfo.version.trim()
    ? packageInfo.version.trim()
    : "0.0.0";

export function versionLine(): string {
  return `Lumcroft ${APP_VERSION}`;
}
