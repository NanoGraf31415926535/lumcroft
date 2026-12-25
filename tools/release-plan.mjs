#!/usr/bin/env node
// Decide whether a CI run on main needs a new desktop release.
//
// Rule: release when commits since the last v* tag change desktop app inputs
// (the Tauri window, its frontend, Rust crates, bundled locales or build
// configuration). Website-only pages, docs, tests, the Worker, CI files and
// helper tools do not bump the app version.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nextPatch, normalizeVersion } from "./release-version.mjs";

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

/// True when a changed path is an input to the desktop app bundle.
export function isAppChange(path) {
  const file = path.replace(/^\.\//, "");
  if (/^apps\/desktop\/(?:[^/]+\.html)$/.test(file) && file !== "apps/desktop/index.html") {
    return false;
  }
  if (
    /^apps\/desktop\/src\/site\//.test(file) ||
    /^apps\/desktop\/tests\//.test(file) ||
    /^apps\/desktop\/tools\//.test(file) ||
    /^apps\/desktop\/dist-web\//.test(file)
  ) {
    return false;
  }
  return [
    /^apps\/desktop\/src-tauri\//,
    /^apps\/desktop\/src\//,
    /^apps\/desktop\/index\.html$/,
    /^apps\/desktop\/package(?:-lock)?\.json$/,
    /^apps\/desktop\/tsconfig\.json$/,
    /^apps\/desktop\/vite\.config\.ts$/,
    /^apps\/desktop\/public\//,
    /^crates\//,
    /^locales\//,
    /^docs\/themes\.csv$/,
    /^Cargo\.toml$/,
    /^Cargo\.lock$/,
  ].some((pattern) => pattern.test(file));
}

function latestTag(root, source) {
  try {
    return git(root, [
      "describe",
      "--tags",
      "--abbrev=0",
      "--match",
      "v[0-9]*",
      source,
    ]);
  } catch {
    try {
      const tags = git(root, ["tag", "--merged", source, "--list", "v[0-9]*", "--sort=-version:refname"])
        .split("\n")
        .filter(Boolean);
      return tags[0] ?? "";
    } catch {
      return "";
    }
  }
}

function readSourceVersion(root, source) {
  try {
    const text = git(root, ["show", `${source}:apps/desktop/package.json`]);
    return normalizeVersion(JSON.parse(text).version);
  } catch {
    return "0.1.0";
  }
}

export function planRelease({ root = process.cwd(), source = "HEAD", tag = "" } = {}) {
  const sourceSha = git(root, ["rev-parse", source]);
  const explicitTag = tag.trim();
  const baseTag = latestTag(root, source);
  let version;
  let releaseTag;
  let shouldRelease = true;
  let changedFiles = [];

  if (explicitTag) {
    releaseTag = explicitTag.startsWith("v") ? explicitTag : `v${explicitTag}`;
    version = normalizeVersion(releaseTag);
  } else {
    version = baseTag ? nextPatch(baseTag) : nextPatch(readSourceVersion(root, sourceSha));
    releaseTag = `v${version}`;
    if (baseTag) {
      changedFiles = git(root, ["diff", "--name-only", `${baseTag}..${sourceSha}`])
        .split("\n")
        .filter(Boolean);
    } else {
      changedFiles = git(root, ["ls-tree", "-r", "--name-only", sourceSha])
        .split("\n")
        .filter(Boolean);
    }
    shouldRelease = changedFiles.some(isAppChange);
  }

  let notes = "";
  try {
    const range = baseTag && !explicitTag ? `${baseTag}..${sourceSha}` : sourceSha;
    notes = git(root, ["log", "--no-merges", "-25", "--pretty=format:- %s", range]);
  } catch {
    notes = "";
  }
  if (!notes.trim()) {
    notes = "- Bug fixes and improvements.";
  }

  return {
    should_release: shouldRelease,
    version,
    tag: releaseTag,
    base_tag: baseTag,
    source_sha: sourceSha,
    changed_files: changedFiles,
    app_changes: changedFiles.filter(isAppChange),
    notes: notes.trim(),
  };
}

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? "" : (process.argv[index + 1] ?? "");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const tag = arg("--tag");
  const source = arg("--source") || "HEAD";
  const out = arg("--out");
  const githubOutput = arg("--github-output");
  const meta = planRelease({ root: process.cwd(), source, tag });
  if (out) {
    writeFileSync(out, `${JSON.stringify(meta, null, 2)}\n`);
  }
  if (githubOutput) {
    const lines = [
      `should_release=${meta.should_release}`,
      `version=${meta.version}`,
      `tag=${meta.tag}`,
      `base_tag=${meta.base_tag}`,
      `source_sha=${meta.source_sha}`,
    ];
    writeFileSync(githubOutput, `${lines.join("\n")}\n`, { flag: "a" });
  }
  console.log(JSON.stringify(meta, null, 2));
}
