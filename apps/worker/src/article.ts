// Reading a web page as an article: parse the HTML into a small tree, pick the
// block that holds the article, clean the furniture around and inside it, and
// turn what is left into Lumcroft blocks. This follows the Rust reader in
// crates/lumcroft-web, with extra cleaning for MediaWiki pages.

export type Style =
  | { kind: "bold" }
  | { kind: "italic" }
  | { kind: "code" }
  | { kind: "link"; href: string };

export interface Span {
  start: number;
  end: number;
  style: Style;
}

export interface StyledText {
  text: string;
  spans: Span[];
}

export type Block =
  | { type: "heading"; level: number; content: StyledText }
  | { type: "paragraph"; content: StyledText }
  | { type: "list"; ordered: boolean; items: StyledText[] }
  | { type: "quote"; content: StyledText }
  | { type: "code"; language: string | null; text: string }
  | { type: "image"; src: string; alt: string | null; media_type: string | null; note?: string }
  | { type: "table"; header: StyledText[]; rows: StyledText[][] }
  | { type: "footnote"; label: string; content: StyledText }
  | { type: "divider" };

interface ElementNode {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
  parent: ElementNode | null;
}

interface TextNode {
  kind: "text";
  text: string;
  parent: ElementNode | null;
}

type HtmlNode = ElementNode | TextNode;

const MAX_TEXT_CHARS = 8 * 1024 * 1024;

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);

const INLINE_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "br", "cite", "code", "del", "dfn", "em", "i",
  "ins", "kbd", "mark", "q", "rp", "rt", "ruby", "s", "samp", "small", "span",
  "strong", "sub", "sup", "time", "u", "var",
]);

const P_CLOSERS = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "div", "dl",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "hgroup", "hr", "main", "menu", "nav", "ol", "p", "pre",
  "section", "table", "ul",
]);

const HARD_SKIP_TAGS = new Set([
  "nav", "aside", "footer", "form", "menu", "dialog", "button", "select",
  "textarea", "option", "input", "canvas", "video", "audio", "svg", "iframe",
  "object", "embed", "template",
]);

const PLAIN_SKIP_TAGS = new Set([
  "nav", "aside", "footer", "form", "menu", "dialog", "button", "select",
  "textarea", "option",
]);

/// MediaWiki class and id words that never hold the article. These are safe to
/// remove before the scorer runs, because MediaWiki uses them only for boxes,
/// navigation, edit controls and reference lists.
const WIKI_NOISE = new Set([
  "infobox", "navbox", "vertical-navbox", "mw-editsection", "references",
  "reflist", "mw-references-wrap", "mw-ref", "mw-cite-backlink", "toc",
  "mw-jump-link", "printfooter", "catlinks", "mw-hidden-catlinks",
  "mw-normal-catlinks", "mw-indicators", "shortdescription", "noprint",
  "ambox", "mbox", "hatnote", "dablink", "portal", "sistersitebox",
  "side-box", "mw-authority-control", "authority-control", "navbox-inner",
  "navbox-subgroup", "navbar", "mw-empty-elt",
]);

/// Words for a consent wall.
const COOKIE_WORDS = ["cookie", "cookies", "consent", "gdpr", "ccpa", "cookiebot"];
/// Words for a share bar or a row of social buttons.
const SHARE_WORDS = [
  "share", "shares", "sharing", "social", "socials", "sharebar", "sharetools",
  "addthis", "sharethrough",
];
/// Words for the comments under an article.
const COMMENT_WORDS = [
  "comment", "comments", "commentlist", "commentsarea", "disqus", "discussion",
  "replies", "reply", "responses",
];
/// Words for a related or recommended row.
const RELATED_WORDS = [
  "related", "recommend", "recommended", "recommendation", "recommendations",
  "popular", "trending", "mostread", "readnext", "morestories", "alsoread",
  "topstories", "outbrain", "taboola",
];
/// Words for an ad slot, a promo, or a newsletter box.
const AD_WORDS = [
  "ad", "ads", "advert", "adverts", "advertisement", "advertising", "adslot",
  "adunit", "dfp", "gpt", "sponsor", "sponsored", "promo", "promotion",
  "promoted", "affiliate", "newsletter", "subscribe", "subscription", "signup",
];
/// Words for the site chrome around the article.
const MENU_WORDS = [
  "menu", "menus", "sidebar", "footer", "header", "masthead", "topbar",
  "toolbar", "breadcrumb", "breadcrumbs", "pagination", "pager", "skip",
  "mainmenu", "submenu", "sitenav", "globalnav", "siteheader", "sitefooter",
  "search", "login", "signin", "account", "hamburger", "drawer", "modal",
  "popup", "overlay", "paywall", "feedback",
];
/// Words that always mean navigation.
const NAV_WORDS = ["nav", "navbar", "navigation", "navlinks", "navlist"];
/// Words for the line that names the writer and the date.
const BYLINE_WORDS = [
  "byline", "bylines", "dateline", "contributor", "contributors", "timestamp",
  "publishedat", "postedon",
];
/// Words that point at the article itself.
const ARTICLE_WORDS = [
  "article", "articles", "body", "content", "entry", "hentry", "main", "page",
  "post", "posts", "story", "text", "prose", "markdown", "blog", "chapter",
  "articlebody", "storybody", "entrycontent", "postcontent", "articletext",
];

const BACK_MATTER = new Set([
  "references", "reference", "external links", "external link", "see also",
  "further reading", "notes", "citations", "sources", "bibliography",
  "footnotes", "works cited", "general references", "explanatory notes",
  "literature",
]);

const BLOCK_DESCENDANT_TAGS = new Set([
  "p", "div", "section", "article", "main", "ul", "ol", "li", "dl", "dt", "dd",
  "table", "tr", "td", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6",
  "figure", "img", "form",
]);

const MEDIA_TAGS = new Set(["img", "picture", "video", "svg", "canvas", "source"]);

const SKIP_HIDDEN_CLASSES = new Set([
  "sr-only", "visually-hidden", "visuallyhidden", "screen-reader-text", "d-none",
  "is-hidden", "hidden",
]);

const BOILERPLATE_STARTS: Array<[string, string]> = [
  ["the views expressed in this article", "boilerplate"],
  ["views expressed are those of", "boilerplate"],
  ["from wikipedia, the free encyclopedia", "boilerplate"],
  ["for other uses, see", "boilerplate"],
  ["this article is about", "boilerplate"],
  ["main article:", "boilerplate"],
  ["all rights reserved", "menu"],
  ["copyright ", "menu"],
  ["follow us on", "ad"],
  ["sign up to", "ad"],
  ["sign up for", "ad"],
  ["subscribe to our", "ad"],
  ["listen to this article", "ad"],
  ["download the app", "ad"],
  ["share this", "share"],
  ["share on", "share"],
  ["read more:", "related"],
  ["related:", "related"],
  ["you may also like", "related"],
  ["back to top", "menu"],
  ["want to write?", "ad"],
  ["write an article and join", "ad"],
];

const BOILERPLATE_MARKS: Array<[string, string]> = [
  ["follow us on", "ad"],
  ["sign up to our", "ad"],
  ["subscribe to our newsletter", "ad"],
  ["become a member", "ad"],
];

/// Decode the entities that a page uses in its text.
export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const named: Record<string, string> = {
      amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
      ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", minus: "\u2212",
      rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c",
      sbquo: "\u201a", bdquo: "\u201e", laquo: "\u00ab", raquo: "\u00bb",
      lsaquo: "\u2039", rsaquo: "\u203a", bull: "\u2022", middot: "\u00b7",
      copy: "\u00a9", reg: "\u00ae", trade: "\u2122", deg: "\u00b0",
      times: "\u00d7", divide: "\u00f7", plusmn: "\u00b1", para: "\u00b6",
      sect: "\u00a7", thinsp: "\u2009", ensp: "\u2002", emsp: "\u2003",
      prime: "\u2032", Prime: "\u2033", permil: "\u2030", frac12: "\u00bd",
      frac14: "\u00bc", frac34: "\u00be", sup2: "\u00b2", sup3: "\u00b3",
      micro: "\u00b5", alpha: "\u03b1", beta: "\u03b2", gamma: "\u03b3",
      delta: "\u03b4", epsilon: "\u03b5", pi: "\u03c0", sigma: "\u03c3",
      omega: "\u03c9", Delta: "\u0394", Omega: "\u03a9", Sigma: "\u03a3",
      eacute: "\u00e9", egrave: "\u00e8", aacute: "\u00e1", agrave: "\u00e0",
      oacute: "\u00f3", ograve: "\u00f2", uacute: "\u00fa", ugrave: "\u00f9",
      iacute: "\u00ed", igrave: "\u00ec", ntilde: "\u00f1", ccedil: "\u00e7",
      auml: "\u00e4", ouml: "\u00f6", uuml: "\u00fc", Auml: "\u00c4",
      Ouml: "\u00d6", Uuml: "\u00dc", szlig: "\u00df", aring: "\u00e5",
      oslash: "\u00f8", aelig: "\u00e6",
    };
    if (body in named) {
      return named[body] as string;
    }
    return named[body.toLowerCase()] ?? whole;
  });
}

/// Parse the body of one page into a small tree of elements and text.
function parseHtml(html: string): ElementNode {
  const root: ElementNode = { kind: "element", tag: "#document", attrs: {}, children: [], parent: null };
  let source = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const bodyOpen = /<body\b[^>]*>/i.exec(source);
  if (bodyOpen) {
    const start = bodyOpen.index + bodyOpen[0].length;
    const bodyClose = source.toLowerCase().lastIndexOf("</body>");
    source = bodyClose > start ? source.slice(start, bodyClose) : source.slice(start);
  } else {
    source = source.replace(/<head\b[\s\S]*?<\/head>/i, " ");
  }

  const stack: ElementNode[] = [root];
  const tagPattern = /<!--[\s\S]*?-->|<![^>]*>|<\?[\s\S]*?\?>|<\/\s*([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let last = 0;
  let match: RegExpExecArray | null;
  const appendText = (raw: string) => {
    if (!raw) {
      return;
    }
    const parent = stack[stack.length - 1] as ElementNode;
    parent.children.push({ kind: "text", text: decodeEntities(raw), parent });
  };

  while ((match = tagPattern.exec(source))) {
    appendText(source.slice(last, match.index));
    last = tagPattern.lastIndex;
    const closingName = match[1];
    if (closingName) {
      const name = closingName.toLowerCase();
      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (stack[index]?.tag === name) {
          stack.length = index;
          break;
        }
      }
      continue;
    }
    const rawName = match[2];
    if (!rawName) {
      continue;
    }
    const name = rawName.toLowerCase();
    const rest = match[3] ?? "";
    const selfClosing = /\/\s*$/.test(rest) || VOID_TAGS.has(name);

    // Close a paragraph or a table cell that the markup left open.
    let top = stack[stack.length - 1] as ElementNode;
    if (P_CLOSERS.has(name) && top.tag === "p") {
      stack.pop();
      top = stack[stack.length - 1] as ElementNode;
    }
    if (name === "li" && top.tag === "li") {
      stack.pop();
      top = stack[stack.length - 1] as ElementNode;
    }
    if ((name === "td" || name === "th") && (top.tag === "td" || top.tag === "th")) {
      stack.pop();
      top = stack[stack.length - 1] as ElementNode;
    }
    if (name === "tr" && (top.tag === "td" || top.tag === "th" || top.tag === "tr")) {
      while (stack.length > 1 && ["td", "th", "tr"].includes((stack[stack.length - 1] as ElementNode).tag)) {
        stack.pop();
      }
      top = stack[stack.length - 1] as ElementNode;
    }
    if ((name === "dt" || name === "dd") && (top.tag === "dt" || top.tag === "dd")) {
      stack.pop();
      top = stack[stack.length - 1] as ElementNode;
    }
    if (name === "option" && top.tag === "option") {
      stack.pop();
      top = stack[stack.length - 1] as ElementNode;
    }

    const attrs: Record<string, string> = {};
    const attrPattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrPattern.exec(rest))) {
      const key = (attrMatch[1] ?? "").toLowerCase();
      if (!key) {
        continue;
      }
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      attrs[key] = decodeEntities(value);
    }

    const node: ElementNode = { kind: "element", tag: name, attrs, children: [], parent: top };
    top.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }
  appendText(source.slice(last));
  return root;
}

function attr(node: ElementNode, name: string): string {
  return node.attrs[name] ?? "";
}

function words(node: ElementNode): string[] {
  const out: string[] = [];
  const pushWords = (value: string) => {
    let current = "";
    let previousLower = false;
    for (const character of value) {
      const code = character.charCodeAt(0);
      const alnum = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
      if (alnum) {
        const upper = code >= 65 && code <= 90;
        const lower = code >= 97 && code <= 122;
        const digit = code >= 48 && code <= 57;
        if (upper && previousLower && current) {
          out.push(current);
          current = "";
        }
        previousLower = lower || digit;
        current += character.toLowerCase();
      } else {
        if (current) {
          out.push(current);
          current = "";
        }
        previousLower = false;
      }
    }
    if (current) {
      out.push(current);
    }
  };
  if (node.attrs.id) {
    pushWords(node.attrs.id);
  }
  if (node.attrs.class) {
    for (const part of node.attrs.class.split(/\s+/)) {
      pushWords(part);
    }
  }
  return out;
}

function matchesWord(token: string, word: string): boolean {
  if (token === word) {
    return true;
  }
  if (token.endsWith("ies") && `${token.slice(0, -3)}y` === word) {
    return true;
  }
  if (token.endsWith("es") && token.slice(0, -2) === word) {
    return true;
  }
  if (token.endsWith("s") && token.slice(0, -1) === word) {
    return true;
  }
  return false;
}

function inTable(token: string, table: string[]): boolean {
  return table.some((word) => matchesWord(token, word));
}

function reasonOfWord(token: string): string | null {
  if (inTable(token, COOKIE_WORDS)) return "cookie";
  if (inTable(token, SHARE_WORDS)) return "share";
  if (inTable(token, COMMENT_WORDS)) return "comments";
  if (inTable(token, RELATED_WORDS)) return "related";
  if (inTable(token, AD_WORDS)) return "ad";
  if (inTable(token, NAV_WORDS)) return "nav";
  if (inTable(token, MENU_WORDS)) return "menu";
  if (inTable(token, BYLINE_WORDS)) return "byline";
  return null;
}

function classReason(node: ElementNode): string | null {
  for (const word of words(node)) {
    const reason = reasonOfWord(word);
    if (reason) {
      return reason;
    }
  }
  return null;
}

function classWeight(node: ElementNode): number {
  const tokens = words(node);
  if (tokens.some((token) => reasonOfWord(token) !== null)) {
    return -25;
  }
  if (tokens.some((token) => ARTICLE_WORDS.some((word) => matchesWord(token, word)))) {
    return 25;
  }
  return 0;
}

function isHidden(node: ElementNode): boolean {
  if ("hidden" in node.attrs) {
    return true;
  }
  if ((node.attrs["aria-hidden"] ?? "").trim().toLowerCase() === "true") {
    return true;
  }
  const style = (node.attrs.style ?? "").toLowerCase().replace(/\s+/g, "");
  if (style.includes("display:none") || style.includes("visibility:hidden")) {
    return true;
  }
  const names = `${node.attrs.id ?? ""} ${node.attrs.class ?? ""}`.toLowerCase().split(/\s+/).filter(Boolean);
  return names.some((name) => SKIP_HIDDEN_CLASSES.has(name));
}

function isWikiNoise(node: ElementNode): boolean {
  const tokens = words(node);
  if (tokens.some((token) => WIKI_NOISE.has(token))) {
    return true;
  }
  // A citation marker on a Wikipedia page is a small sup with the class
  // "reference". The same word is a normal class elsewhere, so it is only
  // noise on a sup or a marker link.
  if (node.tag === "sup" && tokens.includes("reference")) {
    return true;
  }
  if (node.tag === "a" && tokens.includes("reference")) {
    return true;
  }
  const id = (node.attrs.id ?? "").toLowerCase();
  return id.startsWith("cite_note") || id.startsWith("cite_ref");
}

function hardReason(node: ElementNode): string | null {
  const tag = node.tag;
  if (tag === "nav") return "nav";
  if (tag === "aside") return "related";
  if (tag === "footer" || tag === "form") return "menu";
  if (HARD_SKIP_TAGS.has(tag)) return "hidden";
  if (tag === "header") {
    const parent = node.parent?.tag;
    if (!parent || parent === "body" || parent === "html" || parent === "#document") {
      return "menu";
    }
  }
  const role = (node.attrs.role ?? "").trim().toLowerCase();
  if (role === "navigation" || role === "menubar" || role === "menu" || role === "search") return "nav";
  if (role === "banner" || role === "contentinfo" || role === "toolbar") return "menu";
  if (role === "complementary" || role === "related") return "related";
  if (role === "dialog" || role === "alert") return "hidden";
  return null;
}

function baseScore(tag: string): number {
  if (tag === "article" || tag === "main") return 10;
  if (tag === "div" || tag === "section") return 5;
  if (["pre", "td", "blockquote", "address", "ol", "ul", "dl", "dd"].includes(tag)) return 3;
  if (tag === "li" || tag === "form" || tag === "th") return -3;
  if (/^h[1-6]$/.test(tag)) return -5;
  return 0;
}

function getTextLengths(node: ElementNode, skip: Set<ElementNode>, out: Set<ElementNode>): number {
  if (skip.has(node)) {
    return 0;
  }
  let length = 0;
  for (const child of node.children) {
    if (child.kind === "text") {
      length += child.text.replace(/\s+/g, " ").length;
    } else if (!skip.has(child)) {
      length += getTextLengths(child, skip, out);
    }
  }
  out.add(node);
  return length;
}

function addSubtree(node: ElementNode, set: Set<ElementNode>): void {
  if (set.has(node)) {
    return;
  }
  set.add(node);
  for (const child of node.children) {
    if (child.kind === "element") {
      addSubtree(child, set);
    }
  }
}

function markNoise(node: ElementNode, set: Set<ElementNode>, plain: boolean): void {
  if (!plain && (isHidden(node) || isWikiNoise(node) || hardReason(node) !== null)) {
    addSubtree(node, set);
    return;
  }
  if (plain && (isHidden(node) || PLAIN_SKIP_TAGS.has(node.tag))) {
    addSubtree(node, set);
    return;
  }
  for (const child of node.children) {
    if (child.kind === "element") {
      markNoise(child, set, plain);
    }
  }
}

interface Metrics {
  textLen: Map<ElementNode, number>;
  linkLen: Map<ElementNode, number>;
  commas: Map<ElementNode, number>;
  hasBlockDesc: Map<ElementNode, boolean>;
  order: Map<ElementNode, number>;
  all: ElementNode[];
}

function computeMetrics(root: ElementNode, skip: Set<ElementNode>): Metrics {
  const textLen = new Map<ElementNode, number>();
  const linkLen = new Map<ElementNode, number>();
  const commas = new Map<ElementNode, number>();
  const hasBlockDesc = new Map<ElementNode, boolean>();
  const order = new Map<ElementNode, number>();

  const all: ElementNode[] = [];
  const orderStack: ElementNode[] = [root];
  while (orderStack.length > 0) {
    const node = orderStack.pop() as ElementNode;
    order.set(node, all.length);
    all.push(node);
    const children = node.children;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index] as HtmlNode;
      if (child.kind === "element") {
        orderStack.push(child);
      }
    }
  }

  const work: Array<{ node: ElementNode; done: boolean }> = [{ node: root, done: false }];
  while (work.length > 0) {
    const item = work.pop() as { node: ElementNode; done: boolean };
    const node = item.node;
    if (!item.done) {
      work.push({ node, done: true });
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        const child = node.children[index] as HtmlNode;
        if (child.kind === "element" && !skip.has(child)) {
          work.push({ node: child, done: false });
        }
      }
      continue;
    }
    if (skip.has(node)) {
      textLen.set(node, 0);
      linkLen.set(node, 0);
      commas.set(node, 0);
      hasBlockDesc.set(node, false);
      continue;
    }
    let ownText = 0;
    let ownCommas = 0;
    let childText = 0;
    let childLinks = 0;
    let childCommas = 0;
    let hasBlock = false;
    let parts = 0;
    for (const child of node.children) {
      if (child.kind === "text") {
        const collapsed = child.text.replace(/\s+/g, " ").trim();
        ownText += collapsed.length;
        if (collapsed) {
          parts += 1;
        }
        for (const character of collapsed) {
          if (character === ",") {
            ownCommas += 1;
          }
        }
      } else if (!skip.has(child)) {
        const childLength = textLen.get(child) ?? 0;
        childText += childLength;
        childLinks += linkLen.get(child) ?? 0;
        childCommas += commas.get(child) ?? 0;
        if (childLength > 0) {
          parts += 1;
        }
        if (BLOCK_DESCENDANT_TAGS.has(child.tag) || hasBlockDesc.get(child)) {
          hasBlock = true;
        }
      }
    }
    const total = ownText + childText + (parts > 1 ? parts - 1 : 0);
    textLen.set(node, total);
    commas.set(node, ownCommas + childCommas);
    linkLen.set(node, node.tag === "a" ? total : childLinks);
    hasBlockDesc.set(node, hasBlock);
  }
  return { textLen, linkLen, commas, hasBlockDesc, order, all };
}

function densityOf(node: ElementNode, metrics: Metrics): number {
  const total = metrics.textLen.get(node) ?? 0;
  if (total === 0) {
    return 0;
  }
  return Math.min(1, (metrics.linkLen.get(node) ?? 0) / total);
}

interface Pick {
  roots: ElementNode[];
  keepNamed: boolean;
}

function namedComments(element: ElementNode, metrics: Metrics): boolean {
  let current: ElementNode | null = element;
  for (let step = 0; step < 6 && current; step += 1) {
    if (classReason(current) === "comments") {
      return true;
    }
    current = current.parent;
  }
  const total = metrics.textLen.get(element) ?? 0;
  if (total === 0) {
    return false;
  }
  let named = 0;
  const stack: ElementNode[] = [];
  for (const child of element.children) {
    if (child.kind === "element") {
      stack.push(child);
    }
  }
  while (stack.length > 0) {
    const item = stack.pop() as ElementNode;
    if (classReason(item) === "comments") {
      named += metrics.textLen.get(item) ?? 0;
      continue;
    }
    for (const child of item.children) {
      if (child.kind === "element") {
        stack.push(child);
      }
    }
  }
  return named * 2 > total;
}

function fallbackPick(root: ElementNode, skip: Set<ElementNode>, metrics: Metrics): Pick | null {
  const body = findFirst(root, "body") ?? root;
  let best: ElementNode | null = null;
  let bestLength = 0;
  for (const child of body.children) {
    if (child.kind !== "element" || skip.has(child)) {
      continue;
    }
    const length = metrics.textLen.get(child) ?? 0;
    if (length >= 80 && length > bestLength) {
      best = child;
      bestLength = length;
    }
  }
  if (best) {
    return { roots: [best], keepNamed: false };
  }
  if ((metrics.textLen.get(body) ?? 0) >= 80) {
    return { roots: [body], keepNamed: false };
  }
  return null;
}

function findFirst(node: ElementNode, tag: string): ElementNode | null {
  for (const child of node.children) {
    if (child.kind !== "element") {
      continue;
    }
    if (child.tag === tag) {
      return child;
    }
    const found = findFirst(child, tag);
    if (found) {
      return found;
    }
  }
  return null;
}

function pickArticle(root: ElementNode, skip: Set<ElementNode>, metrics: Metrics): Pick | null {
  const { textLen, linkLen, commas, hasBlockDesc, order, all } = metrics;
  const scores = new Map<ElementNode, number>();
  const isRoot = (node: ElementNode) => node.tag === "#document" || node.tag === "html";
  const addScore = (element: ElementNode, value: number) => {
    if (isRoot(element)) {
      return;
    }
    let current = scores.get(element);
    if (current === undefined) {
      current = baseScore(element.tag) + classWeight(element);
    }
    scores.set(element, current + value);
  };

  for (const node of all) {
    if (skip.has(node) || isRoot(node)) {
      continue;
    }
    const tag = node.tag;
    if (!["p", "pre", "td", "div", "section", "article", "blockquote"].includes(tag)) {
      continue;
    }
    if (["div", "section", "article", "blockquote"].includes(tag) && hasBlockDesc.get(node)) {
      continue;
    }
    const length = textLen.get(node) ?? 0;
    if (length < 25) {
      continue;
    }
    const total = length;
    const linked = linkLen.get(node) ?? 0;
    if (total > 0 && linked / total > 0.6) {
      continue;
    }
    const score = 1 + (commas.get(node) ?? 0) + Math.min(3, Math.floor(length / 100));
    const parent = node.parent;
    if (!parent || isRoot(parent)) {
      continue;
    }
    addScore(parent, score);
    const grandparent = parent.parent;
    if (grandparent && !isRoot(grandparent)) {
      addScore(grandparent, score / 2);
      const above = grandparent.parent;
      if (above && !isRoot(above)) {
        addScore(above, score / 3);
      }
    }
  }

  const snapshot = [...scores.entries()];
  for (const [element, value] of snapshot) {
    let share = (value * (1 - densityOf(element, metrics))) / 2;
    let ancestor = element.parent;
    for (let step = 0; step < 3 && ancestor; step += 1) {
      if (isRoot(ancestor)) {
        break;
      }
      addScore(ancestor, share);
      ancestor = ancestor.parent;
      share /= 2;
    }
  }

  let top: ElementNode | null = null;
  let topValue = -Infinity;
  let topOrder = -1;
  for (const [element, score] of scores.entries()) {
    if (["body", "html"].includes(element.tag) || isRoot(element)) {
      continue;
    }
    const value = score * (1 - densityOf(element, metrics));
    const at = order.get(element) ?? 0;
    if (value > topValue || (value === topValue && at >= topOrder)) {
      top = element;
      topValue = value;
      topOrder = at;
    }
  }
  if (!top) {
    return fallbackPick(root, skip, metrics);
  }

  // Step up while the parent holds at least a third of the score.
  let chosen = top;
  let last = scores.get(top) ?? 0;
  const threshold = last / 3;
  let parent = chosen.parent;
  while (parent && !isRoot(parent)) {
    if (parent.tag === "body") {
      break;
    }
    const value = scores.get(parent) ?? 0;
    if (value < threshold) {
      break;
    }
    if (value > last) {
      chosen = parent;
      break;
    }
    last = value;
    parent = parent.parent;
  }

  // Climb while the parent adds little more text than the root.
  const namedRoot = namedComments(chosen, metrics);
  let articleRoot = chosen;
  let rootText = textLen.get(chosen) ?? 0;
  for (let step = 0; step < 3; step += 1) {
    const next = articleRoot.parent;
    if (!next || isRoot(next) || next.tag === "body" || hardReason(next) !== null) {
      break;
    }
    const parentText = textLen.get(next) ?? 0;
    if (parentText > rootText * 1.2 + 200) {
      break;
    }
    articleRoot = next;
    rootText = parentText;
  }

  const roots: ElementNode[] = [articleRoot];
  if (rootText < 100) {
    const fallbackResult = fallbackPick(root, skip, metrics);
    if (fallbackResult) {
      return { roots: fallbackResult.roots, keepNamed: namedRoot };
    }
    return { roots, keepNamed: namedRoot };
  }

  // Join neighbours that look like more of the same article.
  const parentOfRoot = articleRoot.parent;
  if (parentOfRoot && !isRoot(parentOfRoot)) {
    const neighbourThreshold = Math.max((scores.get(articleRoot) ?? 0) * 0.2, 10);
    const cap = Math.max(rootText * 3, 2000);
    let extra = 0;
    let extraChars = 0;
    const siblings = parentOfRoot.children
      .filter((child): child is ElementNode => child.kind === "element" && !skip.has(child))
      .sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
    for (const sibling of siblings) {
      if (sibling === articleRoot) {
        continue;
      }
      // A neighbour named like a newsletter box, share bar or menu is never
      // part of the article, even when its words are long and calm.
      if (classReason(sibling) !== null) {
        continue;
      }
      const length = textLen.get(sibling) ?? 0;
      if (length < 25) {
        continue;
      }
      const density = densityOf(sibling, metrics);
      const score = scores.get(sibling) ?? 0;
      let accepted = false;
      if (score > neighbourThreshold) {
        accepted = density < 0.4;
      } else if (sibling.tag === "p") {
        accepted = density < 0.25 && length > 80;
      } else {
        accepted = density === 0 && length > 80 && ["div", "section", "blockquote"].includes(sibling.tag);
      }
      if (!accepted) {
        continue;
      }
      if (extra >= 8 || extraChars + length > cap) {
        break;
      }
      extra += 1;
      extraChars += length;
      roots.push(sibling);
    }
    roots.sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
  }
  return { roots, keepNamed: namedRoot };
}

function startsWithAny(text: string, table: Array<[string, string]>): string | null {
  for (const [start, reason] of table) {
    if (text.startsWith(start)) {
      return reason;
    }
  }
  return null;
}

function containsAny(text: string, table: Array<[string, string]>): string | null {
  for (const [mark, reason] of table) {
    if (text.includes(mark)) {
      return reason;
    }
  }
  return null;
}

function boilerplateReason(text: string): string | null {
  const lower = text.trimStart().toLowerCase();
  const starts = startsWithAny(lower, BOILERPLATE_STARTS);
  if (starts) {
    return starts;
  }
  return containsAny(lower, BOILERPLATE_MARKS);
}

function isCredit(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower || lower.length > 160) {
    return false;
  }
  const starts = [
    "photo:", "photo by", "photograph:", "photograph by", "photography:",
    "image:", "image source", "image credit", "picture:", "credit:", "source:",
    "illustration:", "illustration by", "getty images", "shutterstock",
    "ap photo", "afp", "reuters", "(photo",
  ];
  if (starts.some((start) => lower.startsWith(start))) {
    return true;
  }
  const creditWord = ["getty", "shutterstock", "reuters", "afp", "ap photo", "credit"].some((word) => lower.includes(word));
  return creditWord && lower.length < 90;
}

function hasAlnum(node: ElementNode, blocked: Set<ElementNode>): boolean {
  if (blocked.has(node)) {
    return false;
  }
  for (const child of node.children) {
    if (child.kind === "text") {
      if (/[\p{L}\p{N}]/u.test(child.text)) {
        return true;
      }
    } else if (hasAlnum(child, blocked)) {
      return true;
    }
  }
  return false;
}

function hasMediaDescendant(node: ElementNode): boolean {
  for (const child of node.children) {
    if (child.kind !== "element") {
      continue;
    }
    if (MEDIA_TAGS.has(child.tag) || hasMediaDescendant(child)) {
      return true;
    }
  }
  return false;
}

function holdsOnlyLinks(node: ElementNode, blocked: Set<ElementNode>): boolean {
  let sawElement = false;
  for (const child of node.children) {
    if (child.kind === "text") {
      if (child.text.trim()) {
        return false;
      }
      continue;
    }
    if (blocked.has(child)) {
      continue;
    }
    sawElement = true;
    if (child.tag === "a") {
      continue;
    }
    if (child.tag === "li" && linkOnlyItem(child, blocked)) {
      continue;
    }
    return false;
  }
  return sawElement;
}

function linkOnlyItem(item: ElementNode, blocked: Set<ElementNode>): boolean {
  let sawLink = false;
  for (const child of item.children) {
    if (child.kind === "text") {
      if (child.text.trim()) {
        return false;
      }
      continue;
    }
    if (blocked.has(child)) {
      continue;
    }
    if (child.tag === "a") {
      sawLink = true;
    } else {
      return false;
    }
  }
  return sawLink;
}

function insideFigure(node: ElementNode): boolean {
  let current: ElementNode | null = node.parent;
  for (let step = 0; step < 3 && current; step += 1) {
    if (current.tag === "figure") {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function flatText(node: HtmlNode, blocked?: Set<ElementNode>, skip?: Set<ElementNode>): string {
  if (node.kind === "text") {
    return node.text;
  }
  if (blocked?.has(node)) {
    return "";
  }
  let out = "";
  for (const child of node.children) {
    if (child.kind === "text") {
      out += child.text;
    } else if (!blocked?.has(child) && !skip?.has(child)) {
      const block = BLOCK_DESCENDANT_TAGS.has(child.tag) || child.tag === "br";
      out += (block ? " " : "") + flatText(child, blocked, skip) + (block ? " " : "");
    }
  }
  return out;
}

function collapsedText(node: HtmlNode, blocked?: Set<ElementNode>, skip?: Set<ElementNode>): string {
  return flatText(node, blocked, skip).replace(/\s+/g, " ").trim();
}

/// Mark the elements that are dropped inside the chosen roots.
function cleanRoots(
  roots: ElementNode[],
  skip: Set<ElementNode>,
  metrics: Metrics,
): { dropped: Set<ElementNode>; keepNamed: boolean } {
  const dropped = new Set<ElementNode>();
  const keepNamed = roots.some((root) => namedComments(root, metrics));
  const rootChars = roots.reduce((sum, root) => sum + (metrics.textLen.get(root) ?? 0), 0);

  const reasonFor = (node: ElementNode): string | null => {
    if (isHidden(node) || hardReason(node) !== null || isWikiNoise(node)) {
      return "hidden";
    }
    const dataTable = node.tag === "table" && isDataTable(node, metrics, dropped);
    if (!keepNamed && !dataTable) {
      const reason = classReason(node);
      if (reason) {
        const chars = metrics.textLen.get(node) ?? 0;
        const share = rootChars === 0 ? 1 : chars / rootChars;
        if (share < 0.25 || chars < 400) {
          return reason;
        }
      }
    }
    // Inline markup belongs to the sentence around it. It is kept even when
    // its text is a link, so a sentence never loses its words.
    if (INLINE_TAGS.has(node.tag)) {
      return null;
    }
    // A picture is content, even when it holds no words of its own.
    if (MEDIA_TAGS.has(node.tag)) {
      return null;
    }
    const chars = metrics.textLen.get(node) ?? 0;
    if (chars === 0) {
      return hasMediaDescendant(node) ? null : "empty";
    }
    if (!hasAlnum(node, dropped)) {
      return "empty";
    }
    if (chars <= 160) {
      const text = collapsedText(node, dropped);
      if (isCredit(text) && (node.tag === "figcaption" || insideFigure(node))) {
        return "caption";
      }
    }
    if (chars <= 300) {
      const boiler = boilerplateReason(collapsedText(node, dropped));
      if (boiler) {
        return boiler;
      }
    }
    if (!dataTable && ["ul", "ol", "div", "section", "li"].includes(node.tag) && holdsOnlyLinks(node, dropped)) {
      return "link-density";
    }
    const limit = ["p", "h1", "h2", "h3", "h4", "h5", "h6"].includes(node.tag) ? 0.6 : 0.5;
    if (!dataTable && densityOf(node, metrics) > limit) {
      return "link-density";
    }
    return null;
  };

  const walk = (node: ElementNode) => {
    for (const child of node.children) {
      if (child.kind !== "element" || skip.has(child)) {
        continue;
      }
      if (reasonFor(child) !== null) {
        addSubtree(child, dropped);
        continue;
      }
      // Inside a real data table the cells are the data. Keep them even when
      // one cell is only a link, such as an element name.
      if (child.tag === "table" && isDataTable(child, metrics, dropped)) {
        continue;
      }
      walk(child);
    }
  };
  for (const root of roots) {
    walk(root);
  }
  return { dropped, keepNamed };
}

class Collector {
  text = "";
  spans: Span[] = [];
  private pendingSpace = false;
  private bytes = 0;

  push(value: string, styles: Style[]): void {
    const cleaned = stripCitationMarkers(value);
    for (const character of cleaned) {
      if (/\s/.test(character)) {
        this.pendingSpace = true;
        continue;
      }
      if (this.pendingSpace && this.text.length > 0 && !/[.,;:!?%)\]}»”’]/.test(character)) {
        this.text += " ";
        this.bytes += 1;
      }
      this.pendingSpace = false;
      const start = this.bytes;
      this.text += character;
      this.bytes += utf8Length(character);
      const end = this.bytes;
      for (const style of styles) {
        this.spans.push({ start, end, style });
      }
    }
  }

  finish(): StyledText {
    return { text: this.text.trim(), spans: this.spans };
  }
}

function utf8Length(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/// Remove the citation markers that pages leave in their prose, such as [1],
/// [a] or [citation needed].
function stripCitationMarkers(value: string): string {
  return value.replace(
    /\s*\[\s*(?:\d{1,3}|[a-z]|note\s+\d+|citation needed|clarification needed|page needed|volume needed|title missing|when\?)\s*\]/gi,
    "",
  );
}

function resolveHref(base: URL, raw: string): string | null {
  const href = raw.trim();
  if (!href || href.startsWith("#")) {
    return null;
  }
  const lower = href.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("mailto:") || lower.startsWith("tel:")) {
    return null;
  }
  try {
    const url = new URL(href, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function isEditLink(node: ElementNode): boolean {
  if (node.tag !== "a") {
    return false;
  }
  if (/(?:^|\s)(?:edit|edit-section|mw-editsection)(?:\s|$)/i.test(node.attrs.class ?? "")) {
    return true;
  }
  const href = node.attrs.href ?? "";
  if (!/action=edit|veaction=edit/i.test(href)) {
    return false;
  }
  const text = collapsedText(node).toLowerCase();
  return text === "edit" || text === "edit source" || text === "[edit]";
}

function styleForTag(tag: string, styles: Style[], node: ElementNode, base: URL): Style[] {
  if (tag === "strong" || tag === "b") {
    return [...styles, { kind: "bold" }];
  }
  if (tag === "em" || tag === "i") {
    return [...styles, { kind: "italic" }];
  }
  if (tag === "code" || tag === "kbd" || tag === "samp") {
    return [...styles, { kind: "code" }];
  }
  if (tag === "a") {
    const href = resolveHref(base, node.attrs.href ?? "");
    return href ? [...styles, { kind: "link", href }] : styles;
  }
  return styles;
}

function collectStyled(
  node: ElementNode,
  base: URL,
  styles: Style[],
  collector: Collector,
  blocked: Set<ElementNode>,
): void {
  for (const child of node.children) {
    if (child.kind === "text") {
      collector.push(child.text, styles);
      continue;
    }
    if (blocked.has(child)) {
      continue;
    }
    if (isEditLink(child)) {
      continue;
    }
    if (child.tag === "br") {
      collector.push(" ", styles);
      continue;
    }
    collectStyled(child, base, styleForTag(child.tag, styles, child, base), collector, blocked);
  }
}

function styledText(node: ElementNode, base: URL, blocked: Set<ElementNode>): StyledText {
  const collector = new Collector();
  collectStyled(node, base, [], collector, blocked);
  return collector.finish();
}

function imageBlock(
  node: ElementNode,
  base: URL,
  caption: string | null,
  blocked: Set<ElementNode>,
): Block | null {
  if (blocked.has(node)) {
    return null;
  }
  const candidates: string[] = [];
  for (const name of ["src", "data-src", "data-lazy-src", "data-original"]) {
    if (node.attrs[name]) {
      candidates.push(node.attrs[name].trim());
    }
  }
  if (node.attrs.srcset) {
    for (const entry of node.attrs.srcset.split(",")) {
      const first = entry.trim().split(/\s+/)[0];
      if (first) {
        candidates.push(first);
      }
    }
  }
  const width = Number.parseInt(node.attrs.width ?? "", 10);
  const height = Number.parseInt(node.attrs.height ?? "", 10);
  if (
    (Number.isFinite(width) && width > 0 && width <= 40) ||
    (Number.isFinite(height) && height > 0 && height <= 40) ||
    width === 1 || height === 1
  ) {
    return null;
  }
  const alt = (node.attrs.alt ?? "").trim() || (caption && !isCredit(caption) ? caption : null);
  for (const source of candidates) {
    if (!source || source.startsWith("data:")) {
      continue;
    }
    let resolved: URL;
    try {
      resolved = new URL(source, base);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      continue;
    }
    const href = resolved.href;
    if (
      /(?:placeholder|spacer|pixel|tracking|1x1|grey-placeholder|logo-wordmark|favicon|sprite|avatar|emoji)/i.test(href) ||
      /\/(?:icons?|logos?|avatars?|sprites?)\//i.test(resolved.pathname)
    ) {
      continue;
    }
    const extension = resolved.pathname.split(".").pop()?.toLowerCase() ?? "";
    const media = extension === "jpg" || extension === "jpeg" ? "image/jpeg"
      : extension === "png" ? "image/png"
      : extension === "gif" ? "image/gif"
      : extension === "webp" ? "image/webp"
      : extension === "svg" ? "image/svg+xml"
      : extension === "bmp" ? "image/bmp"
      : null;
    return { type: "image", src: href, alt, media_type: media };
  }
  return null;
}

function isDataTable(node: ElementNode, metrics: Metrics, blocked: Set<ElementNode>): boolean {
  const tokens = words(node);
  if (tokens.some((token) => WIKI_NOISE.has(token))) {
    return false;
  }
  const role = (node.attrs.role ?? "").toLowerCase();
  if (role === "presentation" || role === "none") {
    return false;
  }
  if (tokens.includes("wikitable")) {
    return true;
  }
  if (tokens.some((token) => ["layout", "menu", "nav", "sidebar", "footer"].includes(token))) {
    return false;
  }
  for (const child of node.children) {
    if (child.kind === "element" && child.tag === "table" && !blocked.has(child)) {
      return false;
    }
  }
  let rows = 0;
  let headerCells = 0;
  let hasLongParagraph = false;
  const stack: ElementNode[] = [node];
  while (stack.length > 0) {
    const item = stack.pop() as ElementNode;
    if (item !== node && blocked.has(item)) {
      continue;
    }
    if (item.tag === "tr") {
      rows += 1;
    }
    if (item.tag === "th") {
      headerCells += 1;
    }
    if (item.tag === "table" && item !== node) {
      return false;
    }
    if (["p", "div", "section", "article"].includes(item.tag) && (metrics.textLen.get(item) ?? 0) > 160) {
      hasLongParagraph = true;
    }
    if ((item.tag === "td" || item.tag === "th") && (metrics.textLen.get(item) ?? 0) > 500) {
      hasLongParagraph = true;
    }
    for (const child of item.children) {
      if (child.kind === "element") {
        stack.push(child);
      }
    }
  }
  if (rows < 2 || hasLongParagraph) {
    return false;
  }
  if (headerCells === 0) {
    const length = metrics.textLen.get(node) ?? 0;
    if (length < 20 || densityOf(node, metrics) > 0.8) {
      return false;
    }
  }
  return true;
}

function tableBlock(node: ElementNode, base: URL, blocked: Set<ElementNode>): Block | null {
  let header: StyledText[] = [];
  const rows: StyledText[][] = [];
  const rowNodes: ElementNode[] = [];
  const collectRows = (item: ElementNode) => {
    for (const child of item.children) {
      if (child.kind !== "element" || blocked.has(child)) {
        continue;
      }
      if (child.tag === "table" && child !== node) {
        continue;
      }
      if (child.tag === "tr") {
        rowNodes.push(child);
        continue;
      }
      collectRows(child);
    }
  };
  collectRows(node);

  for (const rowNode of rowNodes) {
    const cells = rowNode.children.filter(
      (child): child is ElementNode =>
        child.kind === "element" && !blocked.has(child) && (child.tag === "td" || child.tag === "th"),
    );
    if (cells.length === 0) {
      continue;
    }
    const allTh = cells.every((cell) => cell.tag === "th");
    const texts = cells.map((cell) => styledText(cell, base, blocked));
    if (!texts.some((text) => text.text.trim())) {
      continue;
    }
    if (allTh && header.length === 0 && cells.length > 1) {
      header = texts;
    } else {
      rows.push(texts);
    }
  }
  if (header.length === 0 && rows.length === 0) {
    return null;
  }
  return { type: "table", header, rows };
}

function codeLanguage(node: ElementNode): string | null {
  const classes = `${node.attrs.class ?? ""} ${findFirst(node, "code")?.attrs.class ?? ""}`;
  for (const token of classes.split(/\s+/)) {
    if (token.startsWith("language-")) {
      return token.slice("language-".length);
    }
  }
  for (const token of classes.split(/\s+/)) {
    if (["rust", "python", "javascript", "json"].includes(token)) {
      return token;
    }
  }
  return null;
}

function rawCodeText(node: ElementNode, blocked: Set<ElementNode>): string {
  let out = "";
  for (const child of node.children) {
    if (child.kind === "text") {
      out += child.text;
    } else if (!blocked.has(child)) {
      out += rawCodeText(child, blocked);
    }
  }
  return out.replace(/\n+$/, "");
}

function buildBlocks(
  roots: ElementNode[],
  base: URL,
  blocked: Set<ElementNode>,
  minInline: number,
  metrics: Metrics,
): Block[] {
  const blocks: Block[] = [];
  let textChars = 0;

  const pushBlock = (block: Block) => {
    textChars += blockText(block).length;
    if (textChars > MAX_TEXT_CHARS) {
      return;
    }
    blocks.push(block);
  };

  const inlineText = (node: ElementNode): StyledText | null => {
    let found = false;
    const collector = new Collector();
    for (const child of node.children) {
      if (child.kind === "text") {
        if (child.text.trim()) {
          found = true;
        }
        collector.push(child.text, []);
        continue;
      }
      if (blocked.has(child) || !INLINE_TAGS.has(child.tag) || isEditLink(child)) {
        continue;
      }
      found = true;
      if (child.tag === "br") {
        collector.push(" ", []);
        continue;
      }
      collectStyled(child, base, styleForTag(child.tag, [], child, base), collector, blocked);
    }
    if (!found) {
      return null;
    }
    const content = collector.finish();
    if (content.text.length < minInline) {
      return null;
    }
    return content;
  };

  const figure = (node: ElementNode) => {
    let caption: string | null = null;
    const images: ElementNode[] = [];
    const find = (item: ElementNode) => {
      for (const child of item.children) {
        if (child.kind !== "element" || blocked.has(child)) {
          continue;
        }
        if (child.tag === "figcaption" && caption === null) {
          caption = collapsedText(child, blocked) || null;
        }
        if (child.tag === "img") {
          images.push(child);
        }
        find(child);
      }
    };
    find(node);
    const cleanCaption = caption && !isCredit(caption) ? caption : null;
    for (const image of images) {
      const block = imageBlock(image, base, cleanCaption, blocked);
      if (block) {
        pushBlock(block);
        return;
      }
    }
    if (cleanCaption) {
      pushBlock({ type: "paragraph", content: { text: cleanCaption, spans: [] } });
    }
  };

  const handle = (node: ElementNode) => {
    if (blocked.has(node)) {
      return;
    }
    const tag = node.tag;
    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6") {
      const content = styledText(node, base, blocked);
      if (content.text) {
        pushBlock({ type: "heading", level: Number(tag.slice(1)), content });
      }
      return;
    }
    if (tag === "p") {
      const content = styledText(node, base, blocked);
      if (content.text) {
        pushBlock({ type: "paragraph", content });
      }
      return;
    }
    if (tag === "ul" || tag === "ol") {
      const ordered = tag === "ol";
      const items: StyledText[] = [];
      for (const child of node.children) {
        if (child.kind !== "element" || blocked.has(child) || child.tag !== "li") {
          continue;
        }
        const item = styledText(child, base, blocked);
        if (item.text) {
          items.push(item);
        }
      }
      if (items.length > 0) {
        pushBlock({ type: "list", ordered, items });
      }
      return;
    }
    if (tag === "blockquote") {
      const content = styledText(node, base, blocked);
      if (content.text) {
        pushBlock({ type: "quote", content });
      }
      return;
    }
    if (tag === "pre") {
      const text = rawCodeText(node, blocked);
      if (text.trim()) {
        pushBlock({ type: "code", language: codeLanguage(node), text });
      }
      return;
    }
    if (tag === "img") {
      const block = imageBlock(node, base, null, blocked);
      if (block) {
        pushBlock(block);
      }
      return;
    }
    if (tag === "figure") {
      figure(node);
      return;
    }
    if (tag === "table") {
      if (isDataTable(node, metrics, blocked)) {
        const block = tableBlock(node, base, blocked);
        if (block) {
          pushBlock(block);
        }
        return;
      }
      // A layout table: read the blocks inside it as text.
    }
    if (tag === "hr") {
      if (blocks.length > 0 && blocks[blocks.length - 1]?.type !== "divider") {
        pushBlock({ type: "divider" });
      }
      return;
    }
    if (INLINE_TAGS.has(tag)) {
      return;
    }
    const inline = inlineText(node);
    if (inline) {
      pushBlock({ type: "paragraph", content: inline });
    }
    for (const child of node.children) {
      if (child.kind === "element" && !blocked.has(child) && !INLINE_TAGS.has(child.tag)) {
        handle(child);
      }
    }
  };

  for (const root of roots) {
    if (blocked.has(root)) {
      continue;
    }
    // A root is usually a container (div, article, main); read its children.
    const inline = inlineText(root);
    if (inline) {
      pushBlock({ type: "paragraph", content: inline });
    }
    for (const child of root.children) {
      if (child.kind === "element" && !blocked.has(child) && !INLINE_TAGS.has(child.tag)) {
        handle(child);
      }
    }
  }
  return trimBlocks(blocks);
}

function trimBlocks(blocks: Block[]): Block[] {
  while (blocks.length > 0 && blocks[blocks.length - 1]?.type === "divider") {
    blocks.pop();
  }
  while (blocks.length > 0 && blocks[0]?.type === "divider") {
    blocks.shift();
  }
  return blocks;
}

function normalizeHeading(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function cutBackMatter(blocks: Block[]): Block[] {
  const headingIndices: number[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    if (blocks[index]?.type === "heading") {
      headingIndices.push(index);
    }
  }
  for (let position = 0; position < headingIndices.length; position += 1) {
    const index = headingIndices[position] as number;
    const block = blocks[index];
    if (!block || block.type !== "heading") {
      continue;
    }
    if (!BACK_MATTER.has(normalizeHeading(block.content.text))) {
      continue;
    }
    const later = headingIndices.slice(position + 1);
    const allBackMatter = later.every((laterIndex) => {
      const laterBlock = blocks[laterIndex];
      return laterBlock?.type === "heading" && BACK_MATTER.has(normalizeHeading(laterBlock.content.text));
    });
    if (allBackMatter) {
      return trimBlocks(blocks.slice(0, index));
    }
  }
  return blocks;
}

export function blockText(block: Block): string {
  if (block.type === "heading" || block.type === "paragraph" || block.type === "quote" || block.type === "footnote") {
    return block.content.text;
  }
  if (block.type === "list") {
    return block.items.map((item) => item.text).join(" ");
  }
  if (block.type === "image") {
    return block.alt ?? "";
  }
  if (block.type === "code") {
    return block.text;
  }
  if (block.type === "table") {
    return (
      block.header.map((cell) => cell.text).join(" ") +
      " " +
      block.rows.flatMap((row) => row.map((cell) => cell.text)).join(" ")
    );
  }
  return "";
}

export function hasMainText(blocks: Block[]): boolean {
  const words = blocks.map(blockText).join(" ").trim();
  if (words.length >= 200) {
    return true;
  }
  return blocks.some(
    (block) =>
      (block.type === "paragraph" || block.type === "quote") &&
      block.content.text.length >= 50,
  );
}

/// Extract the readable article blocks from one page.
export function extractReadable(html: string, base: URL): { blocks: Block[]; readerFound: boolean } {
  const root = parseHtml(html);
  const skip = new Set<ElementNode>();
  markNoise(root, skip, false);
  const metrics = computeMetrics(root, skip);
  const pick = pickArticle(root, skip, metrics);
  if (!pick) {
    return { blocks: [], readerFound: false };
  }
  const cleaned = cleanRoots(pick.roots, skip, metrics);
  const blocked = new Set<ElementNode>([...skip, ...cleaned.dropped]);
  let blocks = buildBlocks(pick.roots, base, blocked, 40, metrics);
  blocks = cutBackMatter(blocks);
  return { blocks, readerFound: hasMainText(blocks) };
}

/// Read the whole body as simple blocks, for the plain page fallback.
export function plainBlocks(html: string, base: URL): Block[] {
  const root = parseHtml(html);
  const skip = new Set<ElementNode>();
  markNoise(root, skip, true);
  const metrics = computeMetrics(root, skip);
  const blocks = buildBlocks([root], base, skip, 10, metrics);
  return trimBlocks(blocks);
}
