// The rows of the one menu that a book opens, on a card and on a row.
//
// The rows are plain data so the order, the keys and the disabled state can be
// tested without a window. The library draws them with the control kit.

export type BookAction = "open" | "read" | "details" | "bookmark" | "rate" | "remove";

export interface BookMenuRow {
  action: BookAction;
  label: string;
  key: string;
  disabled?: boolean;
  danger?: boolean;
}

/**
 * The rows of the book menu. "Add a bookmark" needs an open book, so it is
 * greyed in the library, where no book is open yet.
 */
export function bookMenuRows(options: { bookmark: boolean }): BookMenuRow[] {
  return [
    { action: "open", label: "Open", key: "O" },
    { action: "read", label: "Read", key: "R" },
    { action: "details", label: "Book details", key: "D" },
    {
      action: "bookmark",
      label: "Add a bookmark",
      key: "B",
      disabled: !options.bookmark,
    },
    { action: "rate", label: "Rate", key: "T" },
    { action: "remove", label: "Remove", key: "Del", danger: true },
  ];
}
