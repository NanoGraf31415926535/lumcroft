// Turn StyledText with byte offsets into safe DOM nodes.

import { safeExternalUrl } from "./external-link";
import type { Span, Style, StyledText } from "./types";

/**
 * Map byte offsets of a UTF-8 string to indices of the JavaScript string.
 * The model reports byte offsets; the DOM counts UTF-16 code units.
 */
function byteIndexMap(text: string): number[] {
  const map: number[] = new Array(text.length * 4 + 1).fill(0);
  const encoder = new TextEncoder();
  let bytes = 0;
  let index = 0;
  for (const character of text) {
    const size = encoder.encode(character).length;
    for (let step = 0; step < size; step += 1) {
      map[bytes + step] = index;
    }
    bytes += size;
    index += character.length;
  }
  map[bytes] = text.length;
  return map;
}

function wrap(text: string, styles: Style[], onLink?: (href: string) => void): Node {
  let node: Node = document.createTextNode(text);

  const link = styles.find(
    (style): style is Extract<Style, { kind: "link" }> => style.kind === "link",
  );
  const href = link ? safeExternalUrl(link.href) : null;
  if (href) {
    const anchor = document.createElement("a");
    anchor.className = "text-link";
    anchor.href = href;
    anchor.rel = "noreferrer";
    if (onLink) {
      anchor.addEventListener("click", (event) => {
        event.preventDefault();
        onLink(href);
      });
    }
    anchor.append(node);
    node = anchor;
  }
  if (styles.some((style) => style.kind === "code")) {
    const code = document.createElement("code");
    code.className = "inline-code";
    code.append(node);
    node = code;
  }
  if (styles.some((style) => style.kind === "bold")) {
    const bold = document.createElement("strong");
    bold.append(node);
    node = bold;
  }
  if (styles.some((style) => style.kind === "italic")) {
    const italic = document.createElement("em");
    italic.append(node);
    node = italic;
  }
  return node;
}

/** Build the text of one block, with bold, italic, code and links. */
export function styledTextNode(
  content: StyledText,
  onLink?: (href: string) => void,
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  if (!content.text) {
    return fragment;
  }
  if (content.spans.length === 0) {
    fragment.append(document.createTextNode(content.text));
    return fragment;
  }

  const byteToIndex = byteIndexMap(content.text);
  const toIndex = (byte: number): number => {
    const bounded = Math.max(0, Math.min(byte, byteToIndex.length - 1));
    const found = byteToIndex[bounded];
    return found === undefined ? content.text.length : Math.min(found, content.text.length);
  };

  const spans: Span[] = content.spans
    .map((span) => ({ start: toIndex(span.start), end: toIndex(span.end), style: span.style }))
    .filter((span) => span.end > span.start);

  const boundaries = new Set<number>([0, content.text.length]);
  for (const span of spans) {
    boundaries.add(span.start);
    boundaries.add(span.end);
  }
  const points = [...boundaries].sort((left, right) => left - right);

  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (start === undefined || end === undefined || end <= start) {
      continue;
    }
    const piece = content.text.slice(start, end);
    const active = spans
      .filter((span) => span.start <= start && span.end >= end)
      .map((span) => span.style);
    fragment.append(wrap(piece, active, onLink));
  }
  return fragment;
}
