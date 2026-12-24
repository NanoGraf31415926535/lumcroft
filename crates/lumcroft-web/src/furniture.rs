//! Word tables for page furniture, and the small tests that keep them honest.
//!
//! The tables work on whole words, never on raw substrings: the id and the
//! class names of an element are split at every character that is not a letter
//! or a digit, and camelCase is split too. A class called `navia` is then the
//! word `navia` and does not match `nav`, while `articles-list` holds the word
//! `articles`, which does match `article` through the plural rule.

use scraper::ElementRef;

/// Why a block was left out of the article. One word, for the report.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reason {
    Menu,
    Nav,
    Ad,
    Share,
    Comments,
    Related,
    Cookie,
    Hidden,
    LinkDensity,
    Empty,
    Caption,
    Byline,
    Boilerplate,
}

impl Reason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Reason::Menu => "menu",
            Reason::Nav => "nav",
            Reason::Ad => "ad",
            Reason::Share => "share",
            Reason::Comments => "comments",
            Reason::Related => "related",
            Reason::Cookie => "cookie",
            Reason::Hidden => "hidden",
            Reason::LinkDensity => "link-density",
            Reason::Empty => "empty",
            Reason::Caption => "caption",
            Reason::Byline => "byline",
            Reason::Boilerplate => "boilerplate",
        }
    }
}

/// Words for a consent wall.
const COOKIE: &[&str] = &["cookie", "cookies", "consent", "gdpr", "ccpa", "cookiebot"];

/// Words for a share bar or a row of social buttons.
const SHARE: &[&str] = &[
    "share",
    "shares",
    "sharing",
    "social",
    "socials",
    "sharebar",
    "sharetools",
    "addthis",
    "sharethrough",
];

/// Words for the comments under an article.
const COMMENTS: &[&str] = &[
    "comment",
    "comments",
    "commentlist",
    "commentsarea",
    "disqus",
    "discussion",
    "replies",
    "reply",
    "responses",
];

/// Words for a related or recommended row.
const RELATED: &[&str] = &[
    "related",
    "recommend",
    "recommended",
    "recommendation",
    "recommendations",
    "popular",
    "trending",
    "mostread",
    "readnext",
    "morestories",
    "alsoread",
    "topstories",
    "outbrain",
    "taboola",
];

/// Words for an ad slot, a promo, or a newsletter box.
const AD: &[&str] = &[
    "ad",
    "ads",
    "advert",
    "adverts",
    "advertisement",
    "advertising",
    "adslot",
    "adunit",
    "dfp",
    "gpt",
    "sponsor",
    "sponsored",
    "promo",
    "promotion",
    "promoted",
    "affiliate",
    "newsletter",
    "subscribe",
    "subscription",
    "signup",
];

/// Words for the site chrome around the article.
const MENU: &[&str] = &[
    "menu",
    "menus",
    "sidebar",
    "footer",
    "header",
    "masthead",
    "topbar",
    "toolbar",
    "breadcrumb",
    "breadcrumbs",
    "pagination",
    "pager",
    "skip",
    "mainmenu",
    "submenu",
    "sitenav",
    "globalnav",
    "siteheader",
    "sitefooter",
    "search",
    "login",
    "signin",
    "account",
    "hamburger",
    "drawer",
    "modal",
    "popup",
    "overlay",
    "paywall",
    "feedback",
];

/// Words that always mean navigation.
const NAV: &[&str] = &["nav", "navbar", "navigation", "navlinks", "navlist"];

/// Words for the line that names the writer and the date.
const BYLINE: &[&str] = &[
    "byline",
    "bylines",
    "dateline",
    "contributor",
    "contributors",
    "timestamp",
    "publishedat",
    "postedon",
];

/// Words that point at the article itself.
const ARTICLE_WORDS: &[&str] = &[
    "article",
    "articles",
    "body",
    "content",
    "entry",
    "hentry",
    "main",
    "page",
    "post",
    "posts",
    "story",
    "text",
    "prose",
    "markdown",
    "blog",
    "chapter",
    "articlebody",
    "storybody",
    "entrycontent",
    "postcontent",
    "articletext",
];

/// True when the word equals the table word, allowing a plural suffix.
fn matches_word(token: &str, word: &str) -> bool {
    if token == word {
        return true;
    }
    if let Some(stem) = token.strip_suffix("ies") {
        if format!("{stem}y") == word {
            return true;
        }
    }
    if let Some(stem) = token.strip_suffix("es") {
        if stem == word {
            return true;
        }
    }
    if let Some(stem) = token.strip_suffix('s') {
        if stem == word {
            return true;
        }
    }
    false
}

fn in_table(token: &str, table: &[&str]) -> bool {
    table.iter().any(|word| matches_word(token, word))
}

/// True when the word is known page furniture.
fn reason_of_word(token: &str) -> Option<Reason> {
    if in_table(token, COOKIE) {
        return Some(Reason::Cookie);
    }
    if in_table(token, SHARE) {
        return Some(Reason::Share);
    }
    if in_table(token, COMMENTS) {
        return Some(Reason::Comments);
    }
    if in_table(token, RELATED) {
        return Some(Reason::Related);
    }
    if in_table(token, AD) {
        return Some(Reason::Ad);
    }
    if in_table(token, NAV) {
        return Some(Reason::Nav);
    }
    if in_table(token, MENU) {
        return Some(Reason::Menu);
    }
    if in_table(token, BYLINE) {
        return Some(Reason::Byline);
    }
    None
}

/// Split a word or an attribute value into whole lowercase words.
fn push_words(out: &mut Vec<String>, value: &str) {
    let mut current = String::new();
    let mut previous_lower = false;
    for character in value.chars() {
        if character.is_ascii_alphanumeric() {
            if character.is_ascii_uppercase() && previous_lower && !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
            previous_lower = character.is_ascii_lowercase() || character.is_ascii_digit();
            current.push(character.to_ascii_lowercase());
        } else {
            if !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
            previous_lower = false;
        }
    }
    if !current.is_empty() {
        out.push(current.to_ascii_lowercase());
    }
}

/// The words of the id and the class names of an element.
pub(crate) fn words(element: &ElementRef<'_>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(id) = element.value().id() {
        push_words(&mut out, id);
    }
    for class in element.value().classes() {
        push_words(&mut out, class);
    }
    out
}

/// Readability's class weight: a known furniture word lowers the score, an
/// article word raises it. Whole words only.
pub(crate) fn class_weight(element: &ElementRef<'_>) -> f64 {
    let words = words(element);
    if words.iter().any(|word| reason_of_word(word).is_some()) {
        return -25.0;
    }
    if words
        .iter()
        .any(|word| ARTICLE_WORDS.iter().any(|name| matches_word(word, name)))
    {
        return 25.0;
    }
    0.0
}

/// True when a style or a class hides the element from the reader.
pub(crate) fn is_hidden(element: &ElementRef<'_>) -> bool {
    if element.value().attr("hidden").is_some() {
        return true;
    }
    if element
        .value()
        .attr("aria-hidden")
        .map(|value| value.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        return true;
    }
    if let Some(style) = element.value().attr("style") {
        let style = style.to_ascii_lowercase().replace(' ', "");
        if style.contains("display:none") || style.contains("visibility:hidden") {
            return true;
        }
    }
    // The class names that hide an element are written with a dash, so the
    // whole name is checked, not its words.
    let names = format!(
        "{} {}",
        element.value().id().unwrap_or(""),
        element.value().classes().collect::<Vec<_>>().join(" ")
    )
    .to_ascii_lowercase();
    names.split_whitespace().any(|name| {
        matches!(
            name,
            "sr-only"
                | "visually-hidden"
                | "visuallyhidden"
                | "screen-reader-text"
                | "d-none"
                | "is-hidden"
                | "hidden"
        )
    })
}

/// The reason that only the id and the class names give.
pub(crate) fn class_reason(element: &ElementRef<'_>) -> Option<Reason> {
    for word in words(element) {
        if let Some(reason) = reason_of_word(&word) {
            return Some(reason);
        }
    }
    None
}

/// The reason that only the tag and the role give. These are always furniture,
/// whatever the class says.
pub(crate) fn hard_reason(element: &ElementRef<'_>) -> Option<Reason> {
    let tag = element.value().name();
    match tag {
        "nav" => return Some(Reason::Nav),
        "aside" => return Some(Reason::Related),
        "footer" => return Some(Reason::Menu),
        "form" => return Some(Reason::Menu),
        "script" | "style" | "noscript" | "iframe" | "object" | "embed" | "template" | "canvas"
        | "video" | "audio" | "svg" | "button" | "select" | "textarea" | "input" | "dialog"
        | "link" | "meta" => return Some(Reason::Hidden),
        "header" => {
            let at_top = element
                .parent()
                .and_then(ElementRef::wrap)
                .map(|parent| matches!(parent.value().name(), "body" | "html"))
                .unwrap_or(true);
            if at_top {
                return Some(Reason::Menu);
            }
        }
        _ => {}
    }
    if let Some(role) = element.value().attr("role") {
        let role = role.trim().to_ascii_lowercase();
        match role.as_str() {
            "navigation" | "menubar" | "menu" | "search" => return Some(Reason::Nav),
            "banner" | "contentinfo" | "toolbar" => return Some(Reason::Menu),
            "complementary" | "related" => return Some(Reason::Related),
            "dialog" | "alert" => return Some(Reason::Hidden),
            _ => {}
        }
    }
    None
}

/// True when the text is a picture credit and nothing more.
pub(crate) fn is_credit(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.chars().count() > 160 {
        return false;
    }
    const STARTS: &[&str] = &[
        "photo:",
        "photo by",
        "photograph:",
        "photograph by",
        "photography:",
        "image:",
        "image source",
        "image credit",
        "picture:",
        "credit:",
        "source:",
        "illustration:",
        "illustration by",
        "getty images",
        "shutterstock",
        "ap photo",
        "afp",
        "reuters",
        "(photo",
    ];
    if STARTS.iter().any(|start| lower.starts_with(start)) {
        return true;
    }
    let credit_word = [
        "getty",
        "shutterstock",
        "reuters",
        "afp",
        "ap photo",
        "credit",
    ]
    .iter()
    .any(|word| lower.contains(word));
    credit_word && lower.chars().count() < 90
}

#[cfg(test)]
mod tests {
    use super::*;
    use scraper::Html;

    fn element(html: &str) -> Html {
        Html::parse_fragment(html)
    }

    fn first(html: &Html) -> ElementRef<'_> {
        let root = html.root_element();
        root.children()
            .filter_map(ElementRef::wrap)
            .next()
            .unwrap_or(root)
    }

    #[test]
    fn words_split_at_punctuation_and_camel_case() {
        let mut out = Vec::new();
        push_words(&mut out, "articleBody");
        push_words(&mut out, "articles-list");
        assert_eq!(out, vec!["article", "body", "articles", "list"]);
    }

    #[test]
    fn a_word_boundary_beats_a_substring() {
        // "navia" holds the letters of "nav" but is not the word "nav".
        let html = element(r#"<div class="navia">text</div>"#);
        let element = first(&html);
        assert_eq!(class_reason(&element), None);
        assert_eq!(class_weight(&element), 0.0);
    }

    #[test]
    fn a_plural_still_matches_the_singular_word() {
        let html = element(r#"<div class="articles-list">text</div>"#);
        let element = first(&html);
        assert_eq!(class_reason(&element), None);
        assert_eq!(class_weight(&element), 25.0);
    }

    #[test]
    fn furniture_words_get_a_negative_weight() {
        for (name, expected) in [
            ("comments", Reason::Comments),
            ("cookie-banner", Reason::Cookie),
            ("share-bar", Reason::Share),
            ("related-posts", Reason::Related),
            ("advert-slot", Reason::Ad),
            ("site-nav", Reason::Nav),
            ("masthead", Reason::Menu),
            ("byline", Reason::Byline),
        ] {
            let html = element(&format!(r#"<div class="{name}">text</div>"#));
            let element = first(&html);
            assert_eq!(class_reason(&element), Some(expected), "{name}");
            assert_eq!(class_weight(&element), -25.0, "{name}");
        }
    }

    #[test]
    fn article_words_get_a_positive_weight() {
        for name in ["article-body", "entry-content", "post", "story", "main"] {
            let html = element(&format!(r#"<div class="{name}">text</div>"#));
            let element = first(&html);
            assert_eq!(class_weight(&element), 25.0, "{name}");
        }
    }

    #[test]
    fn hidden_elements_are_found_by_style_and_attributes() {
        for markup in [
            r#"<div style="display:none">x</div>"#,
            r#"<div style="visibility: hidden">x</div>"#,
            r#"<div hidden>x</div>"#,
            r#"<div aria-hidden="true">x</div>"#,
            r#"<div class="sr-only">x</div>"#,
            r#"<div class="visually-hidden">x</div>"#,
        ] {
            let document = element(markup);
            assert!(is_hidden(&first(&document)), "{markup}");
        }
    }

    #[test]
    fn a_visible_element_is_not_hidden() {
        let html = element(r#"<div class="paragraph" style="display:block">x</div>"#);
        assert!(!is_hidden(&first(&html)));
    }

    #[test]
    fn a_photo_credit_is_recognized() {
        assert!(is_credit("Image source, Getty Images"));
        assert!(is_credit("Photograph: Sarah Lee/The Guardian"));
        assert!(is_credit("(Photo by Jane Doe)"));
        assert!(!is_credit("The photograph shows the harbour at dawn."));
        assert!(!is_credit("A long caption about the market and the people who work there, which is part of the story."));
    }
}
