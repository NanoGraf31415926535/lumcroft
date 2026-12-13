# The Pagefold look

One rail, one page, one grid. Every screen uses the numbers below, so a new
screen looks like the others without new decisions.

Colours are not here. Every colour comes from `apps/desktop/src/themes.json`
through `theme.ts`, and a test fails on a colour literal anywhere else.

## Space

| Step | Value | Used for |
| --- | --- | --- |
| `--space-xs` | 4 | icon and label gaps, dot gaps |
| `--space-sm` | 8 | inside a control, rows of buttons |
| `--space-md` | 12 | control padding, small blocks |
| `--space-lg` | 16 | card padding, gaps in a row |
| `--space-xl` | 24 | page gutter on a phone, card and grid gaps |
| `--space-2xl` | 32 | space under a page head, between sections |
| `--space-3xl` | 48 | page gutter on a desktop, large empty states |

The content column is 1120 wide with a 48 gutter on a desktop and a 24 gutter on
a phone. The page is centred, so the title, the toolbar and the grid share one
left edge. A heading is never indented from the content under it.

## Type

| Step | Size | Line | Used for |
| --- | --- | --- | --- |
| `--text-title` | 32 (26 on a phone) | 1.15 | the page title |
| `--text-section` | 20 (18 on a phone) | 1.3 | a card heading, a book title in the continue card |
| `--text-body` | 15 | 1.6 | paragraphs, inputs, buttons |
| `--text-label` | 13 | 1.35 | a book title in a card, a field label, a button |
| `--text-meta` | 12 | 1.4 | author, count, note, an eyebrow |

Titles use the serif. Everything else uses the system sans. An eyebrow is meta
in upper case with 0.12em letter spacing. No other size is allowed: 9px is only
the small tag on a cover, which is a mark, not text.

## The reading page

The book text has its own type, chosen in the Type panel and kept in the
settings: a face from `apps/desktop/src/fonts.json` (16 free faces: serif,
sans, slab, mono and OpenDyslexic), weight, size, line height, paragraph space,
first line indent, left and right margins, text width and alignment. The face
list is one file, and the licence of each face is next to its files.

The page holds 52 to 74 characters on a line, so a wide window makes a second
page before it makes a longer line. Justified text is hyphenated, and a page
never leaves one line of a paragraph alone at its edge.

## Radius

| Token | Value | Used for |
| --- | --- | --- |
| `--radius-xs` | 6 | a tag, a menu item's inner radius |
| `--radius-sm` | 10 | a cover, a list row, a notice |
| `--radius-md` | 14 | a card, a panel, a menu, the continue card |
| `--radius-lg` | 20 | the command palette |
| `--radius-pill` | 999 | buttons, chips, fields |

## Shadow

| Token | Used for |
| --- | --- |
| `--shadow-1` | a card on hover |
| `--shadow-2` | a menu, the chapter panel |
| `--shadow-3` | the command palette |
| `--shadow` | the book on the reader desk |

A card at rest has a hairline border and no shadow. Hover adds one step.

## Icons

One set in `apps/desktop/src/icons.ts`. Every icon is one path on a 24 by 24
grid, drawn with a 1.5 stroke, round caps and round joins. The sizes are fixed:

- 16 in a button, a field or a list (`ICON_SIZE.inline`)
- 20 in the rail (`ICON_SIZE.rail`)
- 24 in a page header (`ICON_SIZE.header`)
- 32 in an empty state (`ICON_SIZE.feature`)

The same set is used by the rail, the page headers, the buttons and the empty
states. A test fails on a second `viewBox`, a second stroke width, a path that
leaves the grid or a size that is not one of the four.

## States

- Rest: hairline border, surface fill, ink text.
- Hover: the border darkens to ink or muted. A cover gets `--shadow-1`. A rail
  item and a row get `--accent-soft`.
- Focus: a 2px ring in `--focus` with a 2px offset, on every control.
- Pressed: `filter: brightness(0.97)`, no movement.
- Selected: `--accent` border and `--accent-soft` fill. The theme card also gets
  a 1px accent ring.
- Disabled: 55% opacity, default cursor.
- Empty: a dashed box with a 32 icon, a section title, one line and at most two
  actions. A search miss uses the same box with a solid border, in the grid.
- Loading: a 20 spinner in the accent, the place, and one line about the work.
- Error: a page notice with a 3 accent left edge, or a small danger line inside
  the card that failed.

The accent appears once per screen: the current rail item, the primary action,
or the selected chip. Everything else is ink, muted or line.

## The book

The shelf shows a 2 by 3 cover, a two line title, the author and a 2px progress
bar with the percent. All cards in a row are the same height, because the title
holds two lines and the meta row is always there.

Opening a book fades the paper in over 240ms. The header and the footer keep
their own hairline, the paper sits on the desk with one shadow, and the controls
fold away on a phone while reading. The reader keeps the page margin from the
settings, but never more than 24 on a phone.

The page count and the percent in the footer belong to the whole book, and the
chapter name with its own page count sits beside them. The reader measures the
whole book once, before the first page is drawn, so the count does not change
while it is read. The contents panel is a list of every chapter with its page
count; the chapter that is open is marked, and a click on a chapter opens its
first page. A book with no chapter names is listed by the headings in its text,
or by page range when it has none.

## Screens

`docs/screens` holds every screen at 1280 and at 390: home, library, store,
settings, themes, the reader, the type panel and the contents panel. It also
holds the two search empty states at 1280 and the loading screen at both widths.

The reader shots come from a local page with a made up book, because the browser
build has no book to open. The colours, the type and the paper are the real
ones.
