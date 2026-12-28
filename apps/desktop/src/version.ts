import pkg from "../package.json" with { type: "json" };

export const APP_VERSION: string = pkg.version;

export function versionLine(): string {
  return `Lumcroft ${APP_VERSION}`;
}