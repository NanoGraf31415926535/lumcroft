// The voice of the reader.
//
// The web speech engine inside the window is the first choice. It uses the
// voices that macOS and iOS already have, with no network and no paid service.
// Only when that engine gives no voice does the window ask Rust for the macOS
// `say` voices. A reader with no voice at all still reads with the eyes.

import { api, errorMessage } from "./api";
import {
  clampPitch,
  clampRate,
  firstSentenceOnPage,
  stepBySeconds,
} from "./listen";
import type { SystemVoice } from "./types";

export type SpeechEngine = "web" | "rust" | "none";
export type SpeechState = "idle" | "playing" | "paused";

/// One voice of the system, with the id the reader keeps.
export interface Voice {
  id: string;
  name: string;
  lang: string;
}

export interface SpeechCallbacks {
  /// The voices that the system gave, and the engine that gave them.
  onVoices: (voices: Voice[], engine: SpeechEngine, notice: string | null) => void;
  /// The reader started, paused or stopped.
  onState: (state: SpeechState) => void;
  /// A sentence is about to be spoken. The reader may turn the page first.
  onSentence: (index: number) => void | Promise<void>;
  /// The reader moved to another sentence while the voice is paused.
  onSeek?: (index: number) => void | Promise<void>;
  /// The last sentence of the part has been spoken.
  onEnd: () => void;
  /// One line for the panel, such as a missing voice.
  onNotice: (text: string) => void;
}

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }
  return window.speechSynthesis ?? null;
}

/// The voices of the web engine that live on this computer.
///
/// A voice that says it is not local is left out, so the reader never sends a
/// word to a network service.
function readWebVoices(): Voice[] {
  const engine = synth();
  if (!engine) {
    return [];
  }
  const seen = new Set<string>();
  const voices: Voice[] = [];
  let list: SpeechSynthesisVoice[] = [];
  try {
    list = engine.getVoices();
  } catch {
    return [];
  }
  for (const voice of list) {
    if (voice.localService === false) {
      continue;
    }
    const id = voice.voiceURI || voice.name;
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    voices.push({ id, name: voice.name, lang: voice.lang });
  }
  return voices.sort(
    (first, second) =>
      first.lang.localeCompare(second.lang) || first.name.localeCompare(second.name),
  );
}

function waitForVoices(ms: number): Promise<void> {
  const engine = synth();
  if (!engine) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) {
        return;
      }
      done = true;
      engine.removeEventListener("voiceschanged", finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, ms);
    engine.addEventListener("voiceschanged", finish);
  });
}

/// One sentence at a time, so the reader knows exactly which words are spoken.
export class Speaker {
  private sentences: string[] = [];
  private pages: number[] = [];
  private indexValue = 0;
  private stateValue: SpeechState = "idle";
  private engineValue: SpeechEngine = "none";
  private voicesValue: Voice[] = [];
  private voiceValue = "";
  private rateValue = 1;
  private pitchValue = 1;
  private token = 0;
  private loading: Promise<void> | null = null;
  private voiceListener: (() => void) | null = null;

  constructor(
    saved: { voice: string; rate: number; pitch: number },
    private readonly callbacks: SpeechCallbacks,
  ) {
    this.voiceValue = saved.voice;
    this.rateValue = clampRate(saved.rate);
    this.pitchValue = clampPitch(saved.pitch);
  }

  get state(): SpeechState {
    return this.stateValue;
  }

  get index(): number {
    return this.indexValue;
  }

  get engine(): SpeechEngine {
    return this.engineValue;
  }

  get voices(): Voice[] {
    return this.voicesValue;
  }

  get voiceId(): string {
    return this.voiceValue;
  }

  get rate(): number {
    return this.rateValue;
  }

  get pitch(): number {
    return this.pitchValue;
  }

  /// Ask the system for its voices once. A second call waits for the first.
  loadVoices(): Promise<void> {
    if (this.loading) {
      return this.loading;
    }
    this.loading = this.load();
    return this.loading;
  }

  private async load(): Promise<void> {
    const immediate = readWebVoices();
    if (immediate.length > 0) {
      this.useWeb(immediate);
      return;
    }
    await waitForVoices(900);
    const later = readWebVoices();
    if (later.length > 0) {
      this.useWeb(later);
      return;
    }
    try {
      const rust = await api.systemVoices();
      if (rust.length > 0) {
        this.engineValue = "rust";
        this.voicesValue = rust.map((voice: SystemVoice) => ({
          id: voice.name,
          name: voice.name,
          lang: voice.lang,
        }));
        this.emitVoices(null);
        this.watchWebVoices();
        return;
      }
    } catch {
      // A window without the fallback still has the web engine.
    }
    this.engineValue = "none";
    this.voicesValue = [];
    this.emitVoices("No system voices found. The book stays ready to read.");
    // A phone can give its voices only after a touch. Keep the door open for
    // a late list, and let Play ask again.
    this.watchWebVoices();
    this.loading = null;
  }

  private useWeb(voices: Voice[]): void {
    this.engineValue = "web";
    this.voicesValue = voices;
    this.emitVoices(null);
    this.watchWebVoices();
  }

  private emitVoices(notice: string | null): void {
    this.callbacks.onVoices(this.voicesValue, this.engineValue, notice);
  }

  /// A voice that arrives after the first look, such as a downloaded voice.
  private watchWebVoices(): void {
    const engine = synth();
    if (!engine || this.voiceListener) {
      return;
    }
    this.voiceListener = () => {
      const voices = readWebVoices();
      if (voices.length > 0 && this.engineValue !== "web") {
        this.useWeb(voices);
      }
    };
    engine.addEventListener("voiceschanged", this.voiceListener);
  }

  private selectedVoice(): Voice | null {
    if (!this.voiceValue) {
      return null;
    }
    return (
      this.voicesValue.find(
        (voice) => voice.id === this.voiceValue || voice.name === this.voiceValue,
      ) ?? null
    );
  }

  /// A new part of the book, with its sentences and the page of each one.
  setSentences(sentences: string[], pages: number[]): void {
    this.token += 1;
    this.cancelAudio();
    this.sentences = sentences;
    this.pages = pages;
    this.indexValue = 0;
    this.stateValue = "idle";
    this.callbacks.onState(this.stateValue);
  }

  play(index?: number): void {
    if (this.engineValue === "none") {
      // A touch can make the web engine give its voices on a phone.
      void this.loadVoices().then(() => {
        if (this.engineValue !== "none") {
          this.play(index);
        }
      });
      return;
    }
    if (this.sentences.length === 0) {
      this.callbacks.onNotice("No words to read here.");
      return;
    }
    if (index !== undefined) {
      this.indexValue = Math.min(Math.max(Math.round(index), 0), this.sentences.length - 1);
    }
    if (this.stateValue === "playing") {
      return;
    }
    this.stateValue = "playing";
    this.callbacks.onState(this.stateValue);
    void this.speakCurrent();
  }

  pause(): void {
    if (this.stateValue !== "playing") {
      return;
    }
    this.token += 1;
    this.cancelAudio();
    this.stateValue = "paused";
    this.callbacks.onState(this.stateValue);
  }

  resume(): void {
    if (this.stateValue !== "paused") {
      return;
    }
    this.stateValue = "playing";
    this.callbacks.onState(this.stateValue);
    void this.speakCurrent();
  }

  /// Stop the voice and keep the place, or go back to the first sentence.
  stop(reset = true): void {
    this.token += 1;
    this.cancelAudio();
    if (reset) {
      this.indexValue = 0;
    }
    this.stateValue = "idle";
    this.callbacks.onState(this.stateValue);
  }

  seek(index: number, play: boolean): void {
    this.token += 1;
    this.cancelAudio();
    const wasPaused = this.stateValue === "paused";
    this.indexValue = Math.min(Math.max(Math.round(index), 0), Math.max(this.sentences.length - 1, 0));
    if (play) {
      this.stateValue = "playing";
      this.callbacks.onState(this.stateValue);
      void this.speakCurrent();
      return;
    }
    if (this.stateValue === "playing") {
      this.stateValue = "paused";
    }
    this.callbacks.onState(this.stateValue);
    if (wasPaused) {
      void this.callbacks.onSeek?.(this.indexValue);
    }
  }

  rewind(seconds: number): void {
    const target = stepBySeconds(
      this.sentences,
      this.indexValue,
      -1,
      seconds,
      this.rateValue,
    );
    this.seek(target, this.stateValue !== "paused");
  }

  forward(seconds: number): void {
    const target = stepBySeconds(
      this.sentences,
      this.indexValue,
      1,
      seconds,
      this.rateValue,
    );
    this.seek(target, this.stateValue !== "paused");
  }

  /// Start at the first sentence of the page on the screen.
  replayPage(page: number): void {
    this.seek(firstSentenceOnPage(this.pages, page), true);
  }

  setVoice(id: string): void {
    if (this.voiceValue === id) {
      return;
    }
    this.voiceValue = id;
    if (this.stateValue === "playing") {
      this.restart();
    }
  }

  setRate(rate: number): void {
    const next = clampRate(rate);
    if (this.rateValue === next) {
      return;
    }
    this.rateValue = next;
    if (this.stateValue === "playing") {
      this.restart();
    }
  }

  setPitch(pitch: number): void {
    const next = clampPitch(pitch);
    if (this.pitchValue === next) {
      return;
    }
    this.pitchValue = next;
    if (this.stateValue === "playing") {
      this.restart();
    }
  }

  /// Speak the current sentence again with the new voice or speed.
  private restart(): void {
    this.token += 1;
    this.cancelAudio();
    this.stateValue = "playing";
    this.callbacks.onState(this.stateValue);
    void this.speakCurrent();
  }

  private async speakCurrent(): Promise<void> {
    const token = ++this.token;
    const text = this.sentences[this.indexValue];
    if (text === undefined) {
      this.finish();
      return;
    }
    try {
      await this.callbacks.onSentence(this.indexValue);
    } catch {
      // A page that cannot turn still speaks the sentence.
    }
    if (token !== this.token || this.stateValue !== "playing") {
      return;
    }
    if (this.engineValue === "web") {
      this.speakWeb(text, token);
      return;
    }
    if (this.engineValue === "rust") {
      this.speakRust(text, token);
      return;
    }
    this.finish();
  }

  private speakWeb(text: string, token: number): void {
    const engine = synth();
    if (!engine || typeof SpeechSynthesisUtterance === "undefined") {
      this.fail("The system voice engine is not available.");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = this.selectedVoice();
    if (voice) {
      const match = engine
        .getVoices()
        .find((candidate) => candidate.voiceURI === voice.id || candidate.name === voice.name);
      if (match) {
        utterance.voice = match;
        utterance.lang = match.lang;
      } else {
        utterance.lang = voice.lang;
      }
    }
    utterance.rate = this.rateValue;
    utterance.pitch = this.pitchValue;
    utterance.onend = () => {
      if (token === this.token && this.stateValue === "playing") {
        this.advance();
      }
    };
    utterance.onerror = (event) => {
      if (token !== this.token) {
        return;
      }
      if (event.error === "canceled" || event.error === "interrupted") {
        return;
      }
      this.fail("The system voice stopped.");
    };
    try {
      engine.speak(utterance);
    } catch {
      this.fail("The system voice could not start.");
    }
  }

  private speakRust(text: string, token: number): void {
    const voice = this.selectedVoice();
    void api
      .speakText(text, voice?.name ?? null, this.rateValue)
      .then(() => {
        if (token === this.token && this.stateValue === "playing") {
          this.advance();
        }
      })
      .catch((error: unknown) => {
        if (token !== this.token) {
          return;
        }
        this.fail(errorMessage(error));
      });
  }

  private advance(): void {
    if (this.indexValue + 1 >= this.sentences.length) {
      this.finish();
      return;
    }
    this.indexValue += 1;
    void this.speakCurrent();
  }

  private finish(): void {
    this.stateValue = "idle";
    this.callbacks.onState(this.stateValue);
    this.callbacks.onEnd();
  }

  private fail(message: string): void {
    this.token += 1;
    this.cancelAudio();
    this.stateValue = "idle";
    this.callbacks.onState(this.stateValue);
    this.callbacks.onNotice(message);
  }

  private cancelAudio(): void {
    try {
      synth()?.cancel();
    } catch {
      // A voice that is already gone needs no cancel.
    }
    void api.stopSpeech().catch(() => undefined);
  }

  destroy(): void {
    this.stop();
    const engine = synth();
    if (engine && this.voiceListener) {
      engine.removeEventListener("voiceschanged", this.voiceListener);
      this.voiceListener = null;
    }
  }
}
