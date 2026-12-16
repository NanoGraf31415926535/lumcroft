// The copies and languages line of a store book, in one place so the card and
// the details screen say the same words.

export function countsText(copies: number, languages: number): string {
  const copyCount = Number.isFinite(copies) && copies > 0 ? Math.floor(copies) : 1;
  const languageCount = Number.isFinite(languages) && languages > 0 ? Math.floor(languages) : 1;
  return `${copyCount} ${copyCount === 1 ? "copy" : "copies"}, ${languageCount} ${
    languageCount === 1 ? "language" : "languages"
  }`;
}
