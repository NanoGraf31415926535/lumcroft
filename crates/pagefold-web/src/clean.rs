//! Cleaning the chosen article: every block that is not the article is
//! marked, with the one word that says why.

use std::collections::HashSet;

use ego_tree::NodeId;
use scraper::{ElementRef, Node, Selector};

use crate::furniture::{self, Reason};
use crate::score::link_density;
use crate::text::flat_text;

/// One block that was left out of the article.
#[derive(Debug, Clone)]
pub(crate) struct Dropped {
    /// One word: menu, nav, ad, share, comments, related, cookie, hidden,
    /// link-density, empty, caption or byline.
    pub(crate) reason: &'static str,
    /// The tag of the block, such as `div` or `aside`.
    pub(crate) tag: String,
    /// How many characters the block held.
    pub(crate) characters: usize,
    /// The first words of the block, for the report.
    pub(crate) text: String,
}

fn selector(query: &str) -> Selector {
    Selector::parse(query).expect("static selector is valid")
}

/// The elements to leave out, and why.
pub(crate) fn clean(roots: &[ElementRef<'_>], keep_named: bool) -> (HashSet<NodeId>, Vec<Dropped>) {
    let mut marked: HashSet<NodeId> = HashSet::new();
    let mut dropped: Vec<Dropped> = Vec::new();
    // A page whose whole article sits in a block that its names call comments,
    // such as a forum thread, must keep that block: the comments are the page.
    let keep_named = keep_named || roots.iter().any(sits_in_named_block);
    let root_chars: usize = roots
        .iter()
        .map(|root| flat_text(root).chars().count())
        .sum();
    for root in roots {
        walk(root, &mut marked, &mut dropped, keep_named, root_chars);
    }
    (marked, dropped)
}

/// True when the block, or one of its close ancestors, is named like a
/// comments section.
fn sits_in_named_block(element: &ElementRef<'_>) -> bool {
    let mut current = Some(*element);
    for _ in 0..6 {
        let Some(candidate) = current else {
            return false;
        };
        if matches!(furniture::class_reason(&candidate), Some(Reason::Comments)) {
            return true;
        }
        current = candidate.parent().and_then(ElementRef::wrap);
    }
    false
}

fn walk(
    element: &ElementRef<'_>,
    marked: &mut HashSet<NodeId>,
    dropped: &mut Vec<Dropped>,
    keep_named: bool,
    root_chars: usize,
) {
    for child in element.children().filter_map(ElementRef::wrap) {
        if let Some(reason) = reason_for(&child, keep_named, root_chars) {
            marked.insert(child.id());
            record(&child, reason, dropped);
            continue;
        }
        walk(&child, marked, dropped, keep_named, root_chars);
    }
}

fn record(element: &ElementRef<'_>, reason: Reason, dropped: &mut Vec<Dropped>) {
    let text = flat_text(element);
    let characters = text.chars().count();
    if characters == 0 && matches!(reason, Reason::Empty) {
        return;
    }
    let mut short: String = text.chars().take(90).collect();
    if characters > 90 {
        short.push_str("...");
    }
    dropped.push(Dropped {
        reason: reason.as_str(),
        tag: element.value().name().to_string(),
        characters,
        text: short,
    });
}

/// Why one element is not part of the article.
fn reason_for(element: &ElementRef<'_>, keep_named: bool, root_chars: usize) -> Option<Reason> {
    if furniture::is_hidden(element) {
        return Some(Reason::Hidden);
    }
    if let Some(reason) = furniture::hard_reason(element) {
        return Some(reason);
    }
    // The class names are a hint, not a fact: they are ignored when the whole
    // article sits in a block that they call comments, and they are ignored
    // for a block that holds a large part of the article, because a name such
    // as `inline-promos` must not delete the body itself.
    if !keep_named {
        if let Some(reason) = furniture::class_reason(element) {
            let characters = flat_text(element).chars().count();
            let share = if root_chars == 0 {
                1.0
            } else {
                characters as f64 / root_chars as f64
            };
            if share < 0.25 || characters < 400 {
                return Some(reason);
            }
        }
    }
    let tag = element.value().name();
    let text = flat_text(element);
    let has_media = matches!(
        tag,
        "img" | "picture" | "video" | "svg" | "canvas" | "source"
    ) || element
        .select(&selector("img, picture, video, svg, canvas, source"))
        .next()
        .is_some();
    if text.is_empty() {
        return if has_media { None } else { Some(Reason::Empty) };
    }
    if punctuation_only(&text) {
        return Some(Reason::Empty);
    }
    if furniture::is_credit(&text) && (tag == "figcaption" || inside_figure(element)) {
        return Some(Reason::Caption);
    }
    if let Some(reason) = boilerplate_reason(&text) {
        return Some(reason);
    }
    if matches!(tag, "ul" | "ol" | "div" | "section" | "li") && holds_only_links(element) {
        return Some(Reason::LinkDensity);
    }
    let limit = if matches!(tag, "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
        0.6
    } else {
        0.5
    };
    if link_density(element) > limit {
        return Some(Reason::LinkDensity);
    }
    None
}

/// Site wording that is never part of the article, whatever its tag or name.
fn boilerplate_reason(text: &str) -> Option<Reason> {
    if text.chars().count() > 300 {
        return None;
    }
    let lower = text.trim_start().to_ascii_lowercase();
    const TABLE: &[(&str, Reason)] = &[
        ("the views expressed in this article", Reason::Boilerplate),
        ("views expressed are those of", Reason::Boilerplate),
        ("all rights reserved", Reason::Menu),
        ("copyright ", Reason::Menu),
        ("follow us on", Reason::Ad),
        ("sign up to", Reason::Ad),
        ("sign up for", Reason::Ad),
        ("subscribe to our", Reason::Ad),
        ("listen to this article", Reason::Ad),
        ("download the app", Reason::Ad),
        ("share this", Reason::Share),
        ("share on", Reason::Share),
        ("read more:", Reason::Related),
        ("related:", Reason::Related),
        ("you may also like", Reason::Related),
        ("back to top", Reason::Menu),
        ("want to write?", Reason::Ad),
        ("write an article and join", Reason::Ad),
    ];
    if let Some((_, reason)) = TABLE.iter().find(|(start, _)| lower.starts_with(start)) {
        return Some(*reason);
    }
    const MARKS: &[(&str, Reason)] = &[
        ("follow us on", Reason::Ad),
        ("sign up to our", Reason::Ad),
        ("subscribe to our newsletter", Reason::Ad),
        ("become a member", Reason::Ad),
    ];
    MARKS
        .iter()
        .find(|(mark, _)| lower.contains(mark))
        .map(|(_, reason)| *reason)
}

fn punctuation_only(text: &str) -> bool {
    !text.chars().any(|character| character.is_alphanumeric())
}

fn inside_figure(element: &ElementRef<'_>) -> bool {
    let mut current = element.parent().and_then(ElementRef::wrap);
    for _ in 0..3 {
        let Some(parent) = current else {
            return false;
        };
        if parent.value().name() == "figure" {
            return true;
        }
        current = parent.parent().and_then(ElementRef::wrap);
    }
    false
}

/// True when every child of the block is a link, or a list item that only
/// holds a link.
fn holds_only_links(element: &ElementRef<'_>) -> bool {
    let mut saw_element = false;
    for child in element.children() {
        match child.value() {
            Node::Text(text) => {
                if !text.text.trim().is_empty() {
                    return false;
                }
            }
            Node::Element(_) => {
                let Some(child) = ElementRef::wrap(child) else {
                    continue;
                };
                let tag = child.value().name();
                if matches!(tag, "script" | "style" | "noscript" | "template") {
                    continue;
                }
                saw_element = true;
                let linked = match tag {
                    "a" => true,
                    "li" => link_only_item(&child),
                    _ => false,
                };
                if !linked {
                    return false;
                }
            }
            _ => {}
        }
    }
    saw_element
}

fn link_only_item(item: &ElementRef<'_>) -> bool {
    let mut saw_link = false;
    for child in item.children() {
        match child.value() {
            Node::Text(text) => {
                if !text.text.trim().is_empty() {
                    return false;
                }
            }
            Node::Element(_) => {
                let Some(child) = ElementRef::wrap(child) else {
                    continue;
                };
                if child.value().name() == "a" {
                    saw_link = true;
                } else if !child.value().name().is_empty() {
                    return false;
                }
            }
            _ => {}
        }
    }
    saw_link
}

#[cfg(test)]
mod tests {
    use super::*;
    use scraper::Html;

    fn clean_fragment(html: &str) -> (HashSet<NodeId>, Vec<Dropped>, Html) {
        let document = Html::parse_fragment(html);
        let root = document.root_element();
        let (marked, dropped) = clean(&[root], false);
        (marked, dropped, document)
    }

    #[test]
    fn a_cookie_wall_and_a_share_bar_are_marked() {
        let (_, dropped, _) = clean_fragment(
            r#"<div>
            <div class="cookie-banner"><p>We use cookies to improve your visit.</p></div>
            <div class="share-bar"><a href="/s">Share on social</a></div>
            <p>This paragraph is the article and it stays in the document.</p>
            </div>"#,
        );
        let reasons: Vec<&str> = dropped.iter().map(|drop| drop.reason).collect();
        assert!(reasons.contains(&"cookie"), "{reasons:?}");
        assert!(reasons.contains(&"share"), "{reasons:?}");
        assert!(
            !dropped
                .iter()
                .any(|drop| drop.text.contains("This paragraph is the article")),
            "the article stayed"
        );
    }

    #[test]
    fn hidden_and_empty_blocks_are_marked() {
        let (_, dropped, _) = clean_fragment(
            r#"<div>
            <div style="display:none"><p>A hidden note that nobody sees.</p></div>
            <span></span>
            <p>...</p>
            </div>"#,
        );
        let reasons: Vec<&str> = dropped.iter().map(|drop| drop.reason).collect();
        assert!(reasons.contains(&"hidden"), "{reasons:?}");
        assert!(reasons.contains(&"empty"), "{reasons:?}");
    }

    #[test]
    fn a_row_of_links_is_link_density() {
        let (_, dropped, _) = clean_fragment(
            r#"<ul class="thing"><li><a href="/a">One</a></li><li><a href="/b">Two</a></li></ul>"#,
        );
        assert_eq!(dropped[0].reason, "link-density");
    }

    #[test]
    fn an_article_list_with_text_is_kept() {
        let (_, dropped, _) = clean_fragment(
            r#"<ul><li>Tea, then toast</li><li>A short walk to the end of the lane</li></ul>"#,
        );
        assert!(dropped.is_empty(), "{dropped:?}");
    }

    #[test]
    fn a_caption_that_names_only_the_photographer_is_dropped() {
        let (_, dropped, _) = clean_fragment(
            r#"<figure><img src="/a.png" alt="a"><figcaption>Photograph: Sarah Lee/The Guardian</figcaption></figure>"#,
        );
        assert_eq!(dropped.len(), 1);
        assert_eq!(dropped[0].reason, "caption");
    }
}
