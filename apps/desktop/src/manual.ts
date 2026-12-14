// The one manual. The Help page and `pagefold help` read this file.
//
// A topic is written for a reader: a short heading, one or two sentences of
// why, and numbered steps. A Go there target opens the page or the reader
// panel that the topic talks about.

import data from "./manual.json" with { type: "json" };

export type ManualPage =
  | "home"
  | "library"
  | "reading"
  | "store"
  | "settings"
  | "themes"
  | "reader";

export type ManualPanel = "type" | "contents" | "listen";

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

export interface ManualShortcut {
  keys: string;
  codes: string[];
  action: string;
  where: string;
  sources: string[];
}

export interface Manual {
  version: number;
  topics: ManualTopic[];
  shortcuts: ManualShortcut[];
}

export const MANUAL = data as Manual;

/** The topic with this id, or nothing. */
export function topicById(id: string): ManualTopic | undefined {
  return MANUAL.topics.find((topic) => topic.id === id);
}
