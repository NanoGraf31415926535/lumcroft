// How the reading area becomes one page or two.
//
// The window and the Two-page spread switch decide, not the name of a screen.
// The width of one character is measured in the real font, so the number of
// characters on a line is known before the text is set. Two pages appear only
// when the switch is on and two columns of a comfortable width fit next to
// each other. A narrow window keeps one page.
//
// Every rule here is a plain function, so a test can check the decision
// without a window.

/// The space between two pages, in pixels.
export const GUTTER = 40;
/// The fewest characters on a line that still reads well.
export const MIN_CHARS = 52;
/// The most characters on a line that still reads well.
export const MAX_CHARS = 74;

export interface PageMetrics {
  /// The width of the page area, after the stage margin.
  width: number;
  /// The height of the page area, after the stage margin.
  height: number;
  font_size: number;
  line_height: number;
  /// The average width of one character of the text font, in pixels.
  advance: number;
  /// The measure that the type panel asks for, in pixels.
  preferred: number;
  /// A phone or a small window keeps one page.
  compact: boolean;
  /// False keeps one page at a time. True or omitted allows two pages when
  /// two comfortable columns fit next to each other.
  spread?: boolean;
}

export interface PageLayout {
  /// One page, or two pages side by side.
  pages: 1 | 2;
  /// The width of one text column.
  column: number;
  /// The space between the two columns.
  gap: number;
  /// The width of the page window: one column, or two and the gutter.
  window: number;
  /// The space to each side of the window. The two sides are the same.
  side: number;
  /// About how many characters fit on one line.
  chars: number;
  /// About how many lines fit on one page.
  lines: number;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Decide the pages, the column and the space around them. */
export function layoutPages(metrics: PageMetrics): PageLayout {
  const advance = Math.max(4, metrics.advance);
  const width = Math.max(1, metrics.width);
  const minColumn = Math.ceil(MIN_CHARS * advance);
  const maxColumn = Math.floor(MAX_CHARS * advance);
  const preferred = clamp(metrics.preferred, minColumn, maxColumn);
  // Two pages need the switch on, two columns and one gutter. Below that the
  // reader keeps one page, even on a window that is wide: a narrow column is
  // not a page.
  const twoPages =
    metrics.spread !== false && !metrics.compact && width >= minColumn * 2 + GUTTER;
  const column = twoPages
    ? clamp(Math.floor((width - GUTTER) / 2), minColumn, maxColumn)
    : Math.min(width, preferred);
  const window = twoPages ? column * 2 + GUTTER : column;
  const side = Math.max(0, (width - window) / 2);
  const lineHeight = Math.max(1, metrics.font_size * metrics.line_height);
  return {
    pages: twoPages ? 2 : 1,
    column,
    gap: GUTTER,
    window,
    side,
    chars: column / advance,
    lines: Math.max(1, Math.floor(metrics.height / lineHeight)),
  };
}

/**
 * The width of the flow box that holds every column of one part.
 *
 * The measure runs over every part in turn and sets the box width for each.
 * The box must fit the part that is on the screen, not the last part that was
 * measured, or a later page sits outside the box and is clipped to blank paper.
 */
export function flowWidthFor(
  columns: number[],
  pageWidth: number,
  gap: number,
  window: number,
): number {
  const last = columns[columns.length - 1] ?? 0;
  const needed = last * (pageWidth + gap) + pageWidth;
  return Math.max(window, needed);
}

/**
 * The columns that hold a page, in order.
 *
 * The flow is as wide as the whole page window, so its width is not the page
 * count: a short part fills the first column and leaves the second empty. Only
 * a column with words or a picture is a page. When nothing was measured at all,
 * the part still needs one page for the note that says so.
 */
export function pageColumns(found: number[], columns: number): number[] {
  const limit = Math.max(1, Math.floor(columns));
  const pages = [...new Set(found)]
    .filter((column) => Number.isFinite(column) && column >= 0 && column < limit)
    .sort((first, second) => first - second);
  return pages.length > 0 ? pages : [0];
}

/**
 * How many pages the window shows for a part.
 *
 * A part with one page takes the whole window: two pages side by side would
 * show a blank page beside the text.
 */
export function pagesInSpread(count: number, spread: boolean): 1 | 2 {
  return spread && count > 1 ? 2 : 1;
}

/**
 * The left page of every spread, in order.
 *
 * A page is never shown on its own at the right of a spread: when a chapter
 * ends on an odd page, the last spread moves back by one page, so both pages
 * carry text. Two spreads can then share a page, and no page is blank.
 */
export function spreadStarts(count: number, pages: number): number[] {
  const total = Math.max(1, Math.floor(count));
  if (pages < 2) {
    return Array.from({ length: total }, (_, index) => index);
  }
  const starts: number[] = [];
  for (let start = 0; start < total; start += 2) {
    const last = start === total - 1 && total > 1;
    starts.push(last ? start - 1 : start);
  }
  return starts;
}

/**
 * The left page of the spread that shows `page`.
 *
 * The page that was saved or asked for stays on the screen, on the left or the
 * right of the pair.
 */
export function spreadOfPage(starts: number[], page: number): number {
  let left = starts[0] ?? 0;
  for (const start of starts) {
    if (start > page) {
      break;
    }
    left = start;
  }
  return left;
}
