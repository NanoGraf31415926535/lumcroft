// The control check for the manual.
//
// It reads the manual's control list and the real controls gathered from the
// app. A manual entry must name a real control in the place the manual says,
// and it must point at a real manual section. No window is needed, so this
// runs in the tests and in the web build check.

import type { ManualControl } from "./manual";

/// Real controls, keyed by the place a reader sees them.
export type RealControls = Record<string, string[]>;

export interface ControlCheckInput {
  controls: ManualControl[];
  topics: Array<{ id: string; title: string; steps: string[]; why: string }>;
}

/// Check every control in the manual against the real app.
/// Returns one plain sentence for each problem; an empty list means honest.
export function checkManualControls(
  manual: ControlCheckInput,
  real: RealControls,
): string[] {
  const problems: string[] = [];
  const sections = new Set(manual.topics.map((topic) => topic.id));
  const seen = new Set<string>();

  for (const control of manual.controls) {
    const label = control.label.trim();
    const where = control.where.trim();
    const section = control.section.trim();
    const key = `${where}::${label}::${section}`;
    if (!label) {
      problems.push("A manual control has no label.");
      continue;
    }
    if (seen.has(key)) {
      problems.push(`"${label}" is listed twice for ${where} in section ${section}.`);
    }
    seen.add(key);
    if (!section || !sections.has(section)) {
      problems.push(`"${label}" is missing its section ("${section || "none"}").`);
    }
    if (!where) {
      problems.push(`"${label}" is missing the place where it sits.`);
      continue;
    }
    const place = real[where];
    if (!place) {
      problems.push(`"${label}" names a place that does not exist: ${where}.`);
      continue;
    }
    if (!place.some((name) => name.trim() === label)) {
      problems.push(`"${label}" does not exist in ${where}.`);
    }
  }

  return problems;
}
