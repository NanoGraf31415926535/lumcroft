// The one manual. The Help page and `pagefold help` read this file.
//
// A topic is written for a reader: a short heading, one or two sentences of
// why, and no more than four numbered steps. A Go button opens the page or the
// reader panel that the topic talks about.
//
// The `controls` list names every fixed control the manual talks about. The
// control check compares it to the real app, so a renamed or removed button
// cannot leave the manual out of date.

import data from "./manual.json" with { type: "json" };

export type ManualPage =
  | "home"
  | "library"
  | "reading"
  | "stats"
  | "store"
  | "settings"
  | "themes"
  | "notifications"
  | "folders"
  | "browser"
  | "account"
  | "help"
  | "reader";

export type ManualPanel = "type" | "contents" | "listen" | "ai" | "search";

export interface ManualGo {
  page: ManualPage;
  panel?: ManualPanel;
  label: string;
}

export interface ManualLimit {
  key: string;
  label: string;
  value: string;
}

export interface ManualTopic {
  id: string;
  title: string;
  why: string;
  steps: string[];
  limits?: ManualLimit[];
  go: ManualGo;
}

/// One known failed state and the one thing to choose to put it right.
export interface ManualFailure {
  state: string;
  fix: string;
}

/// One plain fact about what the app keeps and where.
export interface ManualNote {
  label: string;
  value: string;
}

/// One fixed control the manual names, and the place and section it belongs to.
export interface ManualControl {
  label: string;
  where: string;
  section: string;
}

export interface ManualShortcut {
  keys: string;
  codes: string[];
  action: string;
  where: string;
  sources: string[];
}

export interface Manual {
  version: number;
  title: string;
  intro: string;
  topics: ManualTopic[];
  failures: ManualFailure[];
  limits: ManualNote[];
  shortcuts: ManualShortcut[];
  controls: ManualControl[];
}

export const MANUAL = data as Manual;

/** The topic with this id, or nothing. */
export function topicById(id: string): ManualTopic | undefined {
  return MANUAL.topics.find((topic) => topic.id === id);
}
