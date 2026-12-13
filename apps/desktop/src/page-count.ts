// What the reader says about the page count, and when it may say it.
//
// The count is the page count of the whole book, not of the chapter on the
// screen. It is true only after the book was measured with the fonts in and a
// page area with a size. Before that, the measure reads a layout that is not
// the one the reader sees, so the footer shows no count at all.

/// The smallest page area the reader lays out. A page area below it is the
/// window before its first layout, not a page.
export const MIN_PAGE_WIDTH = 200;
export const MIN_PAGE_HEIGHT = 160;

/// True when a count was taken against settled text: every font of the pages is
/// in and the page area has a real size.
///
/// A face that the book asks for can load after the chosen face. A measure in
/// that moment lays out a fallback, and its count is not the count of the page
/// that the reader will see. So the fonts of the whole document must be done.
export function countIsFinal(
  fontsReady: boolean,
  width: number,
  height: number,
  fontsSettled = true,
): boolean {
  return (
    fontsReady &&
    fontsSettled &&
    width >= MIN_PAGE_WIDTH &&
    height >= MIN_PAGE_HEIGHT
  );
}

/// One page of the reader, as the footer sees it.
export interface PageLabel {
  /// The page that is open, counted from 0 in the whole book.
  page: number;
  /// How many pages the whole book has.
  count: number;
  /// True when the count was measured against settled text.
  final: boolean;
  /// True when two pages sit side by side.
  spread: boolean;
}

/// The footer text. A count that is not final is left out, and the footer says
/// that it is counting pages instead of showing a number that is not a page.
export function pageLabelText(label: PageLabel): string {
  if (!label.final) {
    return "Counting pages";
  }
  const step = label.spread ? 2 : 1;
  const last = Math.min(label.page + step, label.count);
  const range =
    step > 1 && last > label.page + 1 ? `${label.page + 1}-${last}` : `${label.page + 1}`;
  return `Page ${range} of ${label.count}`;
}
