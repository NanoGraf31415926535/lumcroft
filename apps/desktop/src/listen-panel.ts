// The Listen panel: the voice, the speed, the pitch and the reading controls.
//
// It is built from the same kit as the Type panel. Every control is a plain
// button, list or line, so a keyboard and a phone use the same panel.

import { button, listBox, slider } from "./controls";
import type { ListBoxControl, SliderControl } from "./controls";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import {
  clampRate,
  formatPitch,
  formatRate,
  MAX_PITCH,
  MAX_RATE,
  MIN_PITCH,
  MIN_RATE,
} from "./listen";
import type { Voice, SpeechState } from "./speech";
import type { Settings } from "./types";

export interface ListenPanelOptions {
  settings: Settings;
  onPlay: () => void;
  onPause: () => void;
  onVoice: (id: string) => void;
  onRate: (rate: number) => void;
  onPitch: (pitch: number) => void;
  onBack: () => void;
  onForward: () => void;
  onReplay: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeek: (index: number) => void;
}

export interface ListenPanelControl {
  element: HTMLElement;
  setVoices(voices: Voice[], selected: string): void;
  setState(state: SpeechState): void;
  setNotice(text: string | null): void;
  setProgress(index: number, total: number): void;
  setRate(rate: number): void;
  setPitch(pitch: number): void;
  setVoice(id: string): void;
}

interface ControlButton {
  element: HTMLButtonElement;
  label: HTMLSpanElement;
}

function controlButton(
  label: string,
  name: IconName,
  onClick: () => void,
  className = "",
): ControlButton {
  const element = button(label, {
    className: `listen-control${className ? ` ${className}` : ""}`,
    onClick,
  });
  const text = document.createElement("span");
  text.className = "listen-control-label";
  text.textContent = label;
  element.replaceChildren(icon(name, { size: ICON_SIZE.rail }), text);
  element.setAttribute("aria-label", label);
  return { element, label: text };
}

function field(label: string): { element: HTMLElement; body: HTMLElement } {
  const element = document.createElement("div");
  element.className = "listen-field";
  const name = document.createElement("span");
  name.className = "listen-label";
  name.textContent = label;
  const body = document.createElement("div");
  body.className = "listen-field-body";
  element.append(name, body);
  return { element, body };
}

function head(label: string): { element: HTMLElement; value: HTMLElement } {
  const element = document.createElement("div");
  element.className = "listen-head";
  const name = document.createElement("span");
  name.className = "listen-label";
  name.textContent = label;
  const value = document.createElement("span");
  value.className = "listen-value";
  element.append(name, value);
  return { element, value };
}

export function listenPanel(options: ListenPanelOptions): ListenPanelControl {
  let state: SpeechState = "idle";
  let total = 0;

  const element = document.createElement("div");
  element.className = "listen";

  const status = document.createElement("p");
  status.className = "listen-status";
  status.textContent = "Ready";

  const voice = field("Voice");
  const voiceList: ListBoxControl = listBox({
    label: "Voice",
    options: [{ value: "", label: "System voice" }],
    value: options.settings.voice,
    onChange: (id) => options.onVoice(id),
  });
  voice.body.append(voiceList.element);

  const speed = head("Speed");
  speed.value.textContent = formatRate(options.settings.voice_speed);
  const speedRow = document.createElement("div");
  speedRow.className = "listen-speed-row";
  const slower = button("", {
    className: "listen-step",
    onClick: () => {
      const next = clampRate(speedSlider.value() - 0.1);
      speedSlider.set(next);
      speed.value.textContent = formatRate(next);
      options.onRate(next);
    },
  });
  slower.replaceChildren(icon("minus", { size: ICON_SIZE.inline }));
  slower.setAttribute("aria-label", "Slower");
  const speedSlider: SliderControl = slider({
    label: "Speed",
    value: options.settings.voice_speed,
    min: MIN_RATE,
    max: MAX_RATE,
    step: 0.1,
    format: formatRate,
    onInput: (value) => {
      speed.value.textContent = formatRate(value);
    },
    onCommit: (value) => options.onRate(value),
  });
  const faster = button("", {
    className: "listen-step",
    onClick: () => {
      const next = clampRate(speedSlider.value() + 0.1);
      speedSlider.set(next);
      speed.value.textContent = formatRate(next);
      options.onRate(next);
    },
  });
  faster.replaceChildren(icon("plus", { size: ICON_SIZE.inline }));
  faster.setAttribute("aria-label", "Faster");
  speedRow.append(slower, speedSlider.element, faster);
  const speedField = document.createElement("div");
  speedField.className = "listen-field";
  speedField.append(speed.element, speedRow);

  const pitch = head("Pitch");
  pitch.value.textContent = formatPitch(options.settings.voice_pitch);
  const pitchSlider: SliderControl = slider({
    label: "Pitch",
    value: options.settings.voice_pitch,
    min: MIN_PITCH,
    max: MAX_PITCH,
    step: 0.1,
    format: formatPitch,
    onInput: (value) => {
      pitch.value.textContent = formatPitch(value);
    },
    onCommit: (value) => options.onPitch(value),
  });
  const pitchField = document.createElement("div");
  pitchField.className = "listen-field";
  pitchField.append(pitch.element, pitchSlider.element);

  const controls = document.createElement("div");
  controls.className = "listen-controls";
  const previous = controlButton("Previous", "previous", options.onPrevious);
  const back = controlButton("Back 10", "rewind", options.onBack);
  const play = controlButton("Play", "play", () => {
    if (state === "playing") {
      options.onPause();
    } else {
      options.onPlay();
    }
  }, "listen-play");
  const forward = controlButton("Forward 10", "forwardTen", options.onForward);
  const next = controlButton("Next", "next", options.onNext);
  controls.append(previous.element, back.element, play.element, forward.element, next.element);

  const replay = controlButton("Replay page", "replay", options.onReplay, "listen-replay");

  const progress = document.createElement("div");
  progress.className = "listen-progress";
  const progressHead = head("Chapter");
  progressHead.value.textContent = "No sentences";
  const progressSlider: SliderControl = slider({
    label: "Sentence in this chapter",
    value: 0,
    min: 0,
    max: 0,
    step: 1,
    className: "is-line",
    onInput: (value) => {
      progressHead.value.textContent =
        total > 0 ? `Sentence ${value + 1} of ${total}` : "No sentences";
    },
    onCommit: (value) => options.onSeek(value),
  });
  progress.append(progressHead.element, progressSlider.element);

  const note = document.createElement("p");
  note.className = "listen-note";
  note.hidden = true;

  element.append(status, voice.element, speedField, pitchField, controls, replay.element, progress, note);

  const setState = (nextState: SpeechState) => {
    state = nextState;
    status.textContent =
      nextState === "playing" ? "Reading" : nextState === "paused" ? "Paused" : "Ready";
    play.label.textContent = nextState === "playing" ? "Pause" : "Play";
    play.element.setAttribute(
      "aria-label",
      nextState === "playing" ? "Pause reading" : "Play reading",
    );
    play.element.classList.toggle("is-playing", nextState === "playing");
    const old = play.element.querySelector("svg");
    if (old) {
      old.replaceWith(
        icon(nextState === "playing" ? "pause" : "play", { size: ICON_SIZE.rail }),
      );
    }
  };

  return {
    element,
    setVoices: (voices, selected) => {
      if (voices.length === 0) {
        voiceList.setOptions([{ value: "", label: "No system voices" }]);
        voiceList.setDisabled(true);
        voiceList.set("");
        return;
      }
      const chosen = voices.find(
        (candidate) => candidate.id === selected || candidate.name === selected,
      );
      voiceList.setOptions([
        { value: "", label: "System voice" },
        ...voices.map((candidate) => ({
          value: candidate.id,
          label: `${candidate.name} (${candidate.lang})`,
        })),
      ]);
      voiceList.setDisabled(false);
      voiceList.set(chosen?.id ?? "");
    },
    setState,
    setNotice: (text) => {
      note.textContent = text ?? "";
      note.hidden = !text;
    },
    setProgress: (index, count) => {
      total = Math.max(0, count);
      progressSlider.setMax(Math.max(0, total - 1));
      progressSlider.setDisabled(total <= 1);
      if (total > 0) {
        progressSlider.set(index);
      }
      progressHead.value.textContent =
        total > 0 ? `Sentence ${index + 1} of ${total}` : "No sentences";
    },
    setRate: (rate) => {
      speedSlider.set(rate);
      speed.value.textContent = formatRate(rate);
    },
    setPitch: (value) => {
      pitchSlider.set(value);
      pitch.value.textContent = formatPitch(value);
    },
    setVoice: (id) => {
      if (voiceList.options.some((option) => option.value === id)) {
        voiceList.set(id);
      }
    },
  };
}
