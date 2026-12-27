// The Download page: the three unsigned desktop apps, their file sizes and
// the install steps for each system, and the Telegram mini app next to them.
//
// The apps are free downloads from GitHub Releases. There is no App Store or
// Play Store listing and no phone app. The page sends each download link to
// /releases/latest/download/<stable name>, and asks the GitHub API for the
// live file sizes. When the request fails, the baked sizes stay on the page.

import { SITE } from "./frame";
import { RELEASES, assetUrl, formatBytes } from "./releases";
import type { ReleaseAssetKey } from "./releases";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function downloadLink(key: ReleaseAssetKey, label: string, quiet = false): HTMLAnchorElement {
  const link = el("a", `site-button download-link${quiet ? " quiet" : " site-button-large"}`, label);
  link.href = assetUrl(key);
  link.target = "_blank";
  link.rel = "noreferrer";
  return link;
}

function telegramLink(label: string, quiet = false): HTMLAnchorElement {
  const link = el("a", `site-button download-link${quiet ? " quiet" : " site-button-large"}`, label);
  link.href = SITE.telegram;
  link.target = "_blank";
  link.rel = "noreferrer";
  return link;
}

function sizeLine(key: ReleaseAssetKey, detail: string): HTMLElement {
  const asset = RELEASES.assets[key];
  const line = el("p", "download-meta");
  const size = el("span", "download-size", asset.size);
  size.setAttribute("data-asset-size", asset.file);
  line.append(document.createTextNode(`${detail} · ${asset.file} · `), size);
  return line;
}

function stepList(steps: string[], tip?: string): HTMLElement {
  const details = el("details", "download-steps");
  details.append(el("summary", "download-steps-title", "Install steps"));
  const list = el("ol", "download-steps-list");
  for (const step of steps) {
    list.append(el("li", undefined, step));
  }
  details.append(list);
  if (tip) {
    details.append(el("p", "download-tip", tip));
  }
  return details;
}

function card(
  platform: string,
  summary: string,
  links: HTMLElement[],
  meta: HTMLElement[],
  steps: string[] = [],
  tip?: string,
): HTMLElement {
  const box = el("article", "site-card download-card");
  box.append(el("h2", "download-platform", platform), el("p", "download-summary", summary));
  for (const line of meta) {
    box.append(line);
  }
  const actions = el("div", "download-actions");
  for (const link of links) {
    actions.append(link);
  }
  box.append(actions);
  if (steps.length > 0) {
    box.append(stepList(steps, tip));
  }
  return box;
}

/// A readable UTC date for the latest release.
export function formatReleaseDate(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/// The Download page.
export function downloadPage(): HTMLElement {
  const page = el("main", "site-main download-main");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("p", "hero-kicker", "Desktop apps"),
    el("h1", "page-title", "Download Lumcroft"),
    el(
      "p",
      "page-lead",
      "Read your books on the desktop. Free apps for macOS, Windows and Linux, with the same account, Worker and shelf as the website. On Telegram, @lumcroft_shelf_bot opens the same shelf with no install.",
    ),
  );
  const release = el("p", "download-release");
  const releaseVersion = el("span", "download-version", "Latest release");
  releaseVersion.setAttribute("data-release-version", "");
  const releaseDate = el("time", "download-date", "date on GitHub");
  releaseDate.setAttribute("data-release-date", "");
  release.append(
    document.createTextNode("Current version: "),
    releaseVersion,
    document.createTextNode(" · Released "),
    releaseDate,
  );
  head.append(release);
  page.append(head);

  const warning = el("div", "site-card download-warning");
  warning.append(
    el(
      "p",
      "download-warning-title",
      "These apps are unsigned free downloads, not app store installs.",
    ),
    el(
      "p",
      "download-warning-line",
      "They are not signed by Apple or Microsoft, so the system shows a warning the first time you open one. The install steps below show how to open the app safely. There is no App Store or Play Store listing, and there is no phone app to download: on a phone, open Lumcroft in the browser.",
    ),
  );
  page.append(warning);

  const grid = el("div", "download-grid");

  grid.append(
    card(
      "macOS",
      "For Mac with Apple silicon or Intel.",
      [downloadLink("macos", "Download for macOS")],
      [sizeLine("macos", "Universal · Apple silicon and Intel · .dmg")],
      [
        "Open the .dmg file.",
        "Drag Lumcroft to the Applications folder.",
        "In Applications, press and hold the Control key and click Lumcroft (or right-click it), then choose Open.",
        "Click Open in the dialog. macOS remembers this choice for the next time.",
      ],
      "The app is unsigned. If the dialog has no Open button, open System Settings, then Privacy & Security, and choose Open Anyway for Lumcroft.",
    ),
  );

  grid.append(
    card(
      "Windows",
      "For Windows 10 and Windows 11, 64-bit.",
      [
        downloadLink("windows", "Download for Windows"),
        downloadLink("windowsPortable", "Download portable zip", true),
      ],
      [
        sizeLine("windows", "64-bit · .exe"),
        sizeLine("windowsPortable", "Portable · .zip"),
        el("p", "download-meta", "The portable zip needs no installation: unzip it and run Lumcroft.exe."),
      ],
      [
        "Run the .exe file you downloaded.",
        "If Microsoft Defender SmartScreen appears, click More info.",
        "Click Run anyway.",
      ],
      "The installer adds Lumcroft to your Start menu and your desktop.",
    ),
  );

  const linuxMeta = el("div", "download-meta-group");
  linuxMeta.append(
    sizeLine("linuxAppImage", "AppImage · x86_64 · .AppImage"),
    sizeLine("linuxDeb", "Debian package · amd64 · .deb"),
  );
  grid.append(
    card(
      "Linux",
      "For Linux desktops, as a portable AppImage or a .deb package.",
      [
        downloadLink("linuxAppImage", "Download AppImage"),
        downloadLink("linuxDeb", "Download .deb", true),
      ],
      [linuxMeta],
      [
        "AppImage: make the file executable. In a terminal, run chmod +x Lumcroft-Linux-x86_64.AppImage. Or open Files, then Properties, then Permissions, and turn on Allow executing file as a program.",
        "Double-click the AppImage to run it.",
        "Or install the .deb package: in a terminal, run sudo apt install ./Lumcroft-Linux-amd64.deb, or open the file with your package manager.",
        "Open Lumcroft from your applications menu.",
      ],
    ),
  );

  grid.append(
    card(
      "Telegram mini app",
      "Read your shelf inside Telegram with @lumcroft_shelf_bot. It needs no install.",
      [telegramLink("Open @lumcroft_shelf_bot")],
      [],
    ),
  );

  page.append(grid);

  const cli = el("section", "site-card download-cli");
  cli.append(
    el("h2", "download-platform", "The terminal app comes with the app"),
    el(
      "p",
      "download-summary",
      "Installing Lumcroft also installs the lumcroft command line tool. It uses the same Lumcroft account and shelf as the desktop app and the web reader: sign in once in the app, then run lumcroft in a terminal. A reading position or a mark made in one shows in the other.",
    ),
  );
  const cliGrid = el("div", "download-cli-grid");

  const macCli = el("div", "download-cli-item");
  macCli.append(
    el("h3", "download-cli-name", "macOS"),
    el("pre", "download-command", "lumcroft read book.epub\nlumcroft shelf list"),
    el(
      "p",
      "download-meta",
      "The tool is inside the app at /Applications/Lumcroft.app/Contents/Resources/lumcroft. To put it on your PATH, run ln -sf /Applications/Lumcroft.app/Contents/Resources/lumcroft ~/.local/bin/lumcroft in Terminal. The app and the tool are unsigned: press and hold Control, click Lumcroft in Applications, and choose Open. If macOS blocks lumcroft, open System Settings, then Privacy and Security, and choose Open Anyway for lumcroft.",
    ),
    downloadLink("cliMacos", "Download the macOS CLI", true),
  );

  const winCli = el("div", "download-cli-item");
  winCli.append(
    el("h3", "download-cli-name", "Windows"),
    el("pre", "download-command", "lumcroft read book.epub\nlumcroft shelf list"),
    el(
      "p",
      "download-meta",
      "The installer puts lumcroft.exe next to Lumcroft and adds that folder to your PATH. Open a new terminal, then run the command.",
    ),
    downloadLink("cliWindows", "Download the Windows CLI", true),
  );

  const linuxCli = el("div", "download-cli-item");
  linuxCli.append(
    el("h3", "download-cli-name", "Linux"),
    el("pre", "download-command", "lumcroft read book.epub\nlumcroft shelf list"),
    el(
      "p",
      "download-meta",
      "The .deb installs lumcroft at /usr/bin/lumcroft, so it is on your PATH. The AppImage carries it too: run ./Lumcroft-Linux-x86_64.AppImage --appimage-extract, then ./squashfs-root/usr/bin/lumcroft read book.epub.",
    ),
    downloadLink("cliLinux", "Download the Linux CLI", true),
  );

  cliGrid.append(macCli, winCli, linuxCli);
  cli.append(
    cliGrid,
    el(
      "p",
      "download-tip",
      "The Help page inside the app has a Command line tool topic with the same commands and the Gatekeeper step.",
    ),
  );
  page.append(cli);

  const more = el("p", "download-more");
  const releaseLink = el("a", undefined, "All releases, file sizes and older versions on GitHub");
  releaseLink.href = RELEASES.latestPage;
  releaseLink.target = "_blank";
  releaseLink.rel = "noreferrer";
  more.append(releaseLink, document.createTextNode("."));
  page.append(more);

  const account = el("p", "download-more");
  const helpLink = el("a", undefined, "Read the Help page");
  helpLink.href = SITE.help;
  account.append(
    document.createTextNode(
      "The desktop app signs in to the same Lumcroft account as the website. Your shelf, reading positions, notes and settings are the same on the web and on the desktop. ",
    ),
    helpLink,
    document.createTextNode(" for the keys."),
  );
  page.append(account);

  return page;
}

/// Replace the first paint sizes with the live sizes from the latest release.
export async function refreshDownloadSizes(): Promise<void> {
  if (typeof fetch !== "function") {
    return;
  }
  try {
    const answer = await fetch(RELEASES.latestApi, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!answer.ok) {
      return;
    }
    const release = (await answer.json()) as {
      tag_name?: string;
      published_at?: string;
      assets?: { name?: string; size?: number }[];
    };
    if (release.tag_name) {
      for (const node of document.querySelectorAll<HTMLElement>("[data-release-version]")) {
        node.textContent = release.tag_name;
      }
    }
    if (release.published_at) {
      const readable = formatReleaseDate(release.published_at);
      for (const node of document.querySelectorAll<HTMLTimeElement>("[data-release-date]")) {
        node.dateTime = release.published_at;
        node.textContent = readable || release.published_at;
      }
    }
    for (const asset of release.assets ?? []) {
      if (!asset.name || typeof asset.size !== "number") {
        continue;
      }
      for (const node of document.querySelectorAll<HTMLElement>("[data-asset-size]")) {
        if (node.dataset.assetSize === asset.name) {
          node.textContent = formatBytes(asset.size);
        }
      }
    }
  } catch {
    // The baked sizes stay when GitHub cannot be reached.
  }
}
