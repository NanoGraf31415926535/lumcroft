// Comment filter for Funbase.
//
// The filter is a small interface so the built-in word list can be swapped for
// another provider later without touching the routes or Postgres. It blocks a
// comment before it is stored when the text holds spam, a slur or nudity, and
// it counts links so the route can limit and flag them.

/// The answer of the filter for one comment.
export interface CommentFilterResult {
  /// False when the comment must not be posted at all.
  ok: boolean;
  /// A short sentence for the reader when the comment is blocked.
  reason?: string;
  /// True when the comment may post but should wait for review.
  flagged?: boolean;
}

/// A text filter for reader comments.
export interface CommentFilter {
  check(text: string): CommentFilterResult;
}

/// Spam phrases and sales talk. Matching is case and leet insensitive.
const SPAM_PHRASES = [
  "buy now",
  "buy followers",
  "cheap followers",
  "click here",
  "free money",
  "make money fast",
  "earn money online",
  "work from home",
  "crypto giveaway",
  "double your bitcoin",
  "casino bonus",
  "viagra",
  "onlyfans",
  "telegram promo",
  "dm me for",
  "whatsapp me",
];

/// Nudity and sexual content words that have no place in a fanbase.
const NUDITY_WORDS = [
  "porn",
  "porno",
  "pornography",
  "nudes",
  "nude pics",
  "naked pics",
  "sex chat",
  "sexting",
  "xxx",
  "nsfw",
  "hentai",
  "erotic",
  "escort",
  "camgirl",
];

/// A small built-in list of slurs. It is short on purpose; the filter can be
/// replaced by a full provider behind the same interface.
const SLUR_WORDS = [
  "nigger",
  "nigga",
  "faggot",
  "kike",
  "spic",
  "chink",
  "tranny",
  "wetback",
  "raghead",
  "towelhead",
  "retard",
];

/// Normalised words with common leet substitutions, used only for matching.
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasWord(haystack: string, word: string): boolean {
  if (word.includes(" ")) {
    return haystack.includes(word);
  }
  // Collapse runs of the same letter, so "poooorn" still matches.
  const squash = (value: string): string => value.replace(/(.)\1+/g, "$1");
  const pattern = new RegExp(`(^|\\s)${squash(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`);
  return pattern.test(squash(haystack));
}

/// Count the links in a comment: full addresses, www addresses and common
/// bare domains. The route limits the count and flags any comment with links.
const LINK_PATTERN =
  /https?:\/\/[^\s]+|www\.[a-z0-9-]+\.[a-z]{2,}[^\s]*|(?:^|[\s(])[a-z0-9-]+\.(?:com|net|org|io|ru|xyz|info|biz|site|online|shop|app|dev|co|me|link|club)(?:[/?#][^\s]*)?(?=$|[\s).,!?])/gi;

export function countLinks(text: string): number {
  const matches = text.match(LINK_PATTERN);
  return matches ? matches.length : 0;
}

/// The built-in filter: a small spam, slur and nudity list with a clean
/// interface. Replace it with another CommentFilter when a provider is ready.
export class BuiltInCommentFilter implements CommentFilter {
  check(text: string): CommentFilterResult {
    const plain = normalise(text);
    for (const word of spamSet) {
      if (hasWord(plain, word)) {
        return { ok: false, reason: "This comment looks like spam, so it was not posted." };
      }
    }
    for (const word of slurSet) {
      if (hasWord(plain, word)) {
        return { ok: false, reason: "This comment uses words that are not allowed in fanbases, so it was not posted." };
      }
    }
    for (const word of nudeSet) {
      if (hasWord(plain, word)) {
        return { ok: false, reason: "Fanbases do not allow nudity or sexual content, so this comment was not posted." };
      }
    }
    return { ok: true };
  }
}

const spamSet = SPAM_PHRASES.map(normalise);
const slurSet = SLUR_WORDS.map(normalise);
const nudeSet = NUDITY_WORDS.map(normalise);

/// The filter the routes use today.
export const commentFilter: CommentFilter = new BuiltInCommentFilter();

/// The most links one comment may hold. Any link flags the comment for review.
export const MAX_COMMENT_LINKS = 2;
