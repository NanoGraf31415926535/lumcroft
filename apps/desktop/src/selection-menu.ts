// The selection menu: what it holds and where it sits.
//
// The menu is drawn by the app, never by the system. It sits above the
// selected words when there is room and below them when there is not, so the
// words that were selected stay visible. The rules are plain functions so a
// test can check the items and the place without a window.

import { HIGHLIGHT_COLOURS } from "./highlight-anchors";

export const SELECTION_ACTIONS = ["Dictionary", "Ask AI", "Copy", "Highlight", "Share"] as const;

/// The named items of the selection menu, in the order the phone shows them.
export function selectionMenuItems(): string[] {
  return [...SELECTION_ACTIONS];
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface PopupPlacement {
  left: number;
  top: number;
  placement: "above" | "below";
}

const EDGE = 8;
const GAP = 10;

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), Math.max(low, high));
}

/// Place a popup beside a selection without covering it.
export function placePopup(
  anchor: Box,
  popup: { width: number; height: number },
  viewport: Viewport,
  gap = GAP,
  edge = EDGE,
): PopupPlacement {
  const above = anchor.top - popup.height - gap;
  const below = anchor.top + anchor.height + gap;
  const roomAbove = above >= edge;
  const roomBelow = below + popup.height <= viewport.height - edge;
  let placement: "above" | "below";
  let top: number;
  if (roomAbove) {
    placement = "above";
    top = above;
  } else if (roomBelow) {
    placement = "below";
    top = below;
  } else {
    const spaceAbove = anchor.top - edge;
    const spaceBelow = viewport.height - edge - (anchor.top + anchor.height);
    placement = spaceAbove >= spaceBelow ? "above" : "below";
    top =
      placement === "above"
        ? Math.max(edge, anchor.top - Math.min(popup.height, Math.max(0, spaceAbove - gap)) - gap)
        : Math.min(anchor.top + anchor.height + gap, viewport.height - edge - popup.height);
    if (placement === "below" && top < anchor.top + anchor.height + gap) {
      top = anchor.top + anchor.height + gap;
    }
  }
  const left = clamp(
    anchor.left + anchor.width / 2 - popup.width / 2,
    edge,
    viewport.width - popup.width - edge,
  );
  return { left: Math.round(left), top: Math.round(top), placement };
}

export function popupOverlaps(anchor: Box, placement: PopupPlacement, popup: { width: number; height: number }): boolean {
  const horizontal = placement.left < anchor.left + anchor.width && placement.left + popup.width > anchor.left;
  const vertical = placement.top < anchor.top + anchor.height && placement.top + popup.height > anchor.top;
  return horizontal && vertical;
}

export interface SelectionMenuModel {
  items: string[];
  colours: readonly string[];
  placement: PopupPlacement;
}

/// The menu that the reader draws for one selection.
export function selectionMenuModel(
  _text: string,
  anchor: Box,
  viewport: Viewport,
  popup: { width: number; height: number } = { width: 320, height: 124 },
): SelectionMenuModel {
  return {
    items: selectionMenuItems(),
    colours: HIGHLIGHT_COLOURS,
    placement: placePopup(anchor, popup, viewport),
  };
}
