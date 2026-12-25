// The desktop downloads: one stable file name for each installer, and the
// release addresses that always point at the newest tag.
//
// The release workflow attaches the files to the release of a v* tag. The
// /releases/latest/download/<name> address follows the latest release, so the
// page needs no edit when a new version ships. The sizes are a first paint
// value; `download.ts` asks the GitHub API for the live sizes and replaces
// them when the request succeeds.

export const RELEASES = {
  latestPage: "https://github.com/NanoGraf31415926535/lumcroft/releases/latest",
  latestApi: "https://api.github.com/repos/NanoGraf31415926535/lumcroft/releases/latest",
  downloadBase: "https://github.com/NanoGraf31415926535/lumcroft/releases/latest/download",
  assets: {
    macos: {
      file: "Lumcroft-macOS-universal.dmg",
      size: "18.6 MB",
    },
    windows: {
      file: "Lumcroft-Windows-x64-setup.exe",
      size: "7.0 MB",
    },
    windowsPortable: {
      file: "Lumcroft-Windows-X64-portable.zip",
      size: "See GitHub",
    },
    linuxAppImage: {
      file: "Lumcroft-Linux-x86_64.AppImage",
      size: "90.5 MB",
    },
    linuxDeb: {
      file: "Lumcroft-Linux-amd64.deb",
      size: "11.7 MB",
    },
    cliMacos: {
      file: "Lumcroft-CLI-macOS-universal",
      size: "See GitHub",
    },
    cliWindows: {
      file: "Lumcroft-CLI-Windows-x64.exe",
      size: "See GitHub",
    },
    cliLinux: {
      file: "Lumcroft-CLI-Linux-x86_64",
      size: "See GitHub",
    },
  },
} as const;

export type ReleaseAssetKey = keyof typeof RELEASES.assets;

/// The direct address of one installer on the latest release.
export function assetUrl(key: ReleaseAssetKey): string {
  return `${RELEASES.downloadBase}/${RELEASES.assets[key].file}`;
}

/// A readable size for one file, in megabytes with one decimal.
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "See GitHub";
  }
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1) {
    return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
  }
  return `${megabytes.toFixed(1)} MB`;
}
