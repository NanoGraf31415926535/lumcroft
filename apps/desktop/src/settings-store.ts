// One copy of the reader settings for the whole window.
//
// The Settings page, the app shell and the reader all read and write this
// copy, so a font chosen in one place is the font in the other. The shelf,
// through the Rust side, stays the one place the settings are kept.

import { api } from "./api";
import { adoptAccountLanguage, chosenLocalLanguage, currentLanguage, validLanguage } from "./i18n";
import { defaultSettings, sameSettings } from "./settings-defaults";
import type { Settings } from "./types";

export { defaultSettings, sameSettings };

let current: Settings | null = null;
let loading: Promise<Settings> | null = null;
let saving: Promise<unknown> = Promise.resolve();
let generation = 0;
const listeners = new Set<(settings: Settings) => void>();

function announce(settings: Settings): void {
  current = settings;
  for (const listener of listeners) {
    listener(settings);
  }
}

/** The settings of the shelf, read once and then kept. */
export async function loadSettings(): Promise<Settings> {
  if (current) {
    return current;
  }
  loading ??= api.loadSettings().then(async (stored) => {
    let settings = stored;
    const adopted = await adoptAccountLanguage(settings.language);
    // A choice made while signed out belongs to the account once signed in.
    if (!adopted && !validLanguage(settings.language) && chosenLocalLanguage()) {
      const synced = { ...settings, language: currentLanguage() };
      try {
        settings = await api.saveSettings(synced);
      } catch {
        settings = synced;
      }
    }
    announce(settings);
    return settings;
  });
  return loading;
}

/** The settings as they are now, or nothing before the first read. */
export function currentSettings(): Settings | null {
  return current;
}

/** Save settings, and show them at once in every view that is open. */
export function saveSettings(next: Settings): Promise<Settings> {
  const mine = ++generation;
  announce(next);
  // Saves run one after another, so a slow answer cannot put an older font
  // back after a newer one.
  const job = saving.then(() => api.saveSettings(next)).then((saved) => {
    if (mine === generation) {
      announce(saved);
    }
    return saved;
  });
  saving = job.catch(() => undefined);
  return job;
}

/** Hear about a change of settings, from any view. */
export function onSettings(listener: (settings: Settings) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
