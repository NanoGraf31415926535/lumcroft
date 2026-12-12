// What the reader says about the page count, and when it may say it.
//
// A count is true only for the text that is on the screen. Before the fonts are
// ready, or while the page area has no size, the measure reads a layout that is
// not the one the reader sees, so the footer shows the page and no count.

/// The smallest page area the reader lays out. A page area below it is the
/// window before its first layout, not a page.
export const MIN_PAGE_WIDTH = 200;
export const MIN_PAGE_HEIGHT = 160;

/// True when a count was taken against settled text: the fonts are in and the
/// page area has a real size.
export function countIsFinal(fontsReady: boolean, width: number, height: number): boolean {
  return fontsReady && width >= MIN_PAGE_WIDTH && height >= MIN_PAGE_HEIGHT;
}

/// One page of the reader, as the footer sees it.
export interface PageLabel {
  /// The page that is open, from 0.
  page: number;
  /// How many pages the chapter has.
  count: number;
  /// True when the count was measured against settled text.
  final: boolean;
  /// True when two pages sit side by side.
  spread: boolean;
}

/// The footer text. A count that is not final is left out.
export function pageLabelText(label: PageLabel): string {
  const step = label.spread ? 2 : 1;
  const last = Math.min(label.page + step, label.count);
  const range =
    step > 1 && last > label.page + 1 ? `${label.page + 1}-${last}` : `${label.page + 1}`;
  return label.final ? `Page ${range} of ${label.count}` : `Page ${label.page + 1}`;
}
