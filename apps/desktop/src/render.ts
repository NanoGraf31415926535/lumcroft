// Turn model blocks into the elements of a book page.

import { styledTextNode } from "./text";
import type { Block, Chapter, ImageAsset } from "./types";

function imageElement(image: ImageAsset): HTMLElement {
  const figure = document.createElement("figure");
  figure.className = "figure";

  if (image.data_base64) {
    const source = image.media_type
      ? `data:${image.media_type};base64,${image.data_base64}`
      : `data:image/png;base64,${image.data_base64}`;
    const element = document.createElement("img");
    element.src = source;
    element.alt = image.alt ?? "";
    element.loading = "lazy";
    figure.append(element);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "figure-missing";
    placeholder.textContent = image.alt ?? "Image";
    figure.append(placeholder);
  }

  const caption = image.alt ?? image.note ?? null;
  if (caption) {
    const element = document.createElement("figcaption");
    element.textContent = caption;
    figure.append(element);
  }
  return figure;
}

/** Build one block of the book. */
export function blockElement(block: Block): HTMLElement {
  switch (block.type) {
    case "heading": {
      const level = Math.min(Math.max(block.level, 1), 6);
      const element = document.createElement(`h${level}`);
      element.className = "block-heading";
      element.append(styledTextNode(block.content));
      return element;
    }
    case "paragraph": {
      const element = document.createElement("p");
      element.className = "block-paragraph";
      element.append(styledTextNode(block.content));
      return element;
    }
    case "list": {
      const element = document.createElement(block.ordered ? "ol" : "ul");
      element.className = "block-list";
      for (const item of block.items) {
        const line = document.createElement("li");
        line.append(styledTextNode(item));
        element.append(line);
      }
      return element;
    }
    case "quote": {
      const element = document.createElement("blockquote");
      element.className = "block-quote";
      element.append(styledTextNode(block.content));
      return element;
    }
    case "code": {
      const wrapper = document.createElement("div");
      wrapper.className = "block-code";
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      if (block.language) {
        code.className = `language-${block.language}`;
      }
      code.textContent = block.text;
      pre.append(code);
      wrapper.append(pre);
      return wrapper;
    }
    case "image":
      return imageElement(block);
    case "table": {
      const wrapper = document.createElement("div");
      wrapper.className = "table-scroll";
      const table = document.createElement("table");
      if (block.header.length > 0) {
        const head = document.createElement("thead");
        const row = document.createElement("tr");
        for (const cell of block.header) {
          const element = document.createElement("th");
          element.append(styledTextNode(cell));
          row.append(element);
        }
        head.append(row);
        table.append(head);
      }
      const body = document.createElement("tbody");
      for (const row of block.rows) {
        const line = document.createElement("tr");
        for (const cell of row) {
          const element = document.createElement("td");
          element.append(styledTextNode(cell));
          line.append(element);
        }
        body.append(line);
      }
      table.append(body);
      wrapper.append(table);
      return wrapper;
    }
    case "footnote": {
      const element = document.createElement("p");
      element.className = "block-footnote";
      const label = document.createElement("span");
      label.className = "footnote-label";
      label.textContent = block.label;
      element.append(label, styledTextNode(block.content));
      return element;
    }
    case "divider": {
      const element = document.createElement("hr");
      element.className = "block-divider";
      return element;
    }
  }
}

/** Build one chapter, without the running header the view adds. */
export function chapterElement(chapter: Chapter, withTitle: boolean): HTMLElement {
  const section = document.createElement("section");
  section.className = "chapter";
  if (chapter.title && withTitle) {
    const heading = document.createElement("h1");
    heading.className = "chapter-heading";
    heading.textContent = chapter.title;
    section.append(heading);
  }
  for (const block of chapter.blocks) {
    section.append(blockElement(block));
  }
  return section;
}
