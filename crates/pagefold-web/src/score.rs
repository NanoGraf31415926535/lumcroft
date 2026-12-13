//! The boilerplate scorer, after the Mozilla Readability model.
//!
//! Every block of text gives a score to its parent, half of it to the
//! grandparent, and a third to the ancestors above them. A block also gives
//! part of its score up the tree at the end, so a wrapper that holds many
//! paragraphs wins over one lucky paragraph. Candidate scores start with a
//! value for the tag and the class weight, and the link density of a candidate
//! lowers its final value.

use std::collections::{HashMap, HashSet};

use ego_tree::NodeId;
use scraper::{ElementRef, Html, Selector};

use crate::furniture;
use crate::text::flat_text;

/// The blocks that hold the article, in document order. Usually one, more when
/// the article is split over neighbours of the top candidate.
pub(crate) struct Pick<'a> {
    pub(crate) roots: Vec<ElementRef<'a>>,
    /// True when the article itself is a block that its names call comments,
    /// such as a forum thread. The names are then hints, not facts.
    pub(crate) keep_named: bool,
}

/// Most neighbours that are joined to the top candidate.
const MAX_EXTRA_ROOTS: usize = 8;

/// The tags that hold text, and can hold other blocks.
const BLOCK: &str = "p, div, section, article, main, ul, ol, li, dl, dt, dd, table, tr, td, \
                     blockquote, pre, h1, h2, h3, h4, h5, h6, figure, img, form";

fn selector(query: &str) -> Selector {
    Selector::parse(query).expect("static selector is valid")
}

fn chars(text: &str) -> usize {
    text.chars().count()
}

/// The text of a link divided by all its text.
pub(crate) fn link_density(element: &ElementRef<'_>) -> f64 {
    let total = chars(&flat_text(element));
    if total == 0 {
        return 0.0;
    }
    let mut linked = 0usize;
    for anchor in element.select(&selector("a")) {
        linked += chars(&flat_text(&anchor));
    }
    (linked as f64 / total as f64).min(1.0)
}

/// Page furniture, its children, and every hidden block.
///
/// A parent comes before its children in document order, so one pass marks a
/// whole subtree when its top element is furniture.
fn furniture_ids(document: &Html) -> HashSet<NodeId> {
    let mut marked: HashSet<NodeId> = HashSet::new();
    for element in document.select(&selector("*")) {
        let inherited = element
            .parent()
            .map(|parent| marked.contains(&parent.id()))
            .unwrap_or(false);
        if inherited || furniture::is_hidden(&element) || furniture::hard_reason(&element).is_some()
        {
            marked.insert(element.id());
        }
    }
    marked
}

/// Readability's starting score for one tag.
fn base_score(name: &str) -> f64 {
    match name {
        "article" | "main" => 10.0,
        "div" | "section" => 5.0,
        "pre" | "td" | "blockquote" | "address" | "ol" | "ul" | "dl" | "dd" => 3.0,
        "li" | "form" | "th" => -3.0,
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => -5.0,
        _ => 0.0,
    }
}

/// True when the element holds other blocks, so it is not one paragraph.
fn has_block_descendant(element: &ElementRef<'_>) -> bool {
    element.select(&selector(BLOCK)).next().is_some()
}

/// True when the element is a leaf of text that the scorer counts.
fn is_text_block(element: &ElementRef<'_>) -> bool {
    match element.value().name() {
        "p" | "pre" | "td" => true,
        "div" | "section" | "article" | "blockquote" => !has_block_descendant(element),
        _ => false,
    }
}

/// The score one paragraph gives: one point, one per comma, one per 100
/// characters, up to three.
fn paragraph_score(text: &str, length: usize) -> f64 {
    let commas = text.chars().filter(|character| *character == ',').count() as f64;
    let bonus = (length / 100).min(3) as f64;
    1.0 + commas + bonus
}

fn add_score<'a>(
    scores: &mut HashMap<NodeId, f64>,
    elements: &mut HashMap<NodeId, ElementRef<'a>>,
    element: &ElementRef<'a>,
    value: f64,
) {
    let id = element.id();
    elements.entry(id).or_insert(*element);
    *scores.entry(id).or_insert_with(|| {
        base_score(element.value().name()) + furniture::class_weight(element)
    }) += value;
}

/// The block that most looks like the article, cleaned of empty choices.
pub(crate) fn pick(document: &Html) -> Option<Pick<'_>> {
    let furniture = furniture_ids(document);
    let order = document_order(document);
    let mut scores: HashMap<NodeId, f64> = HashMap::new();
    let mut elements: HashMap<NodeId, ElementRef<'_>> = HashMap::new();

    for block in document.select(&selector("p, pre, td, div, section, article, blockquote")) {
        if furniture.contains(&block.id()) || !is_text_block(&block) {
            continue;
        }
        let text = flat_text(&block);
        let length = chars(&text);
        if length < 25 {
            continue;
        }
        if link_density(&block) > 0.6 {
            continue;
        }
        let score = paragraph_score(&text, length);
        let Some(parent) = block.parent().and_then(ElementRef::wrap) else {
            continue;
        };
        if parent.value().name() == "html" {
            continue;
        }
        add_score(&mut scores, &mut elements, &parent, score);
        if let Some(grandparent) = parent.parent().and_then(ElementRef::wrap) {
            if grandparent.value().name() != "html" {
                add_score(&mut scores, &mut elements, &grandparent, score / 2.0);
                if let Some(above) = grandparent.parent().and_then(ElementRef::wrap) {
                    if above.value().name() != "html" {
                        add_score(&mut scores, &mut elements, &above, score / 3.0);
                    }
                }
            }
        }
    }

    // A candidate gives a part of its score to its ancestors. A block that is
    // mostly links gives less, so a menu cannot pull a wrapper up the list.
    let snapshot = scores.clone();
    for (id, value) in &snapshot {
        let Some(element) = elements.get(id) else {
            continue;
        };
        let mut share = value * (1.0 - link_density(element)) / 2.0;
        let mut ancestor = element.parent().and_then(ElementRef::wrap);
        for _ in 0..3 {
            let Some(parent) = ancestor else {
                break;
            };
            if parent.value().name() == "html" {
                break;
            }
            add_score(&mut scores, &mut elements, &parent, share);
            ancestor = parent.parent().and_then(ElementRef::wrap);
            share /= 2.0;
        }
    }

    let top = scores
        .iter()
        .filter(|(id, _)| {
            elements
                .get(id)
                .map(|element| !matches!(element.value().name(), "body" | "html"))
                .unwrap_or(false)
        })
        .max_by(|left, right| {
            let left_value = left.1 * (1.0 - link_density(&elements[left.0]));
            let right_value = right.1 * (1.0 - link_density(&elements[right.0]));
            left_value
                .partial_cmp(&right_value)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| order.get(left.0).cmp(&order.get(right.0)))
        })
        .map(|(id, _)| *id);

    let Some(top) = top else {
        return fallback(document, &furniture);
    };

    // The best score can sit on a child of a wrapper that holds the whole
    // article. Step up while the parent scores at least a third of the child.
    let mut chosen = elements[&top];
    let mut last = scores[&top];
    let threshold = last / 3.0;
    let mut parent = chosen.parent().and_then(ElementRef::wrap);
    while let Some(candidate) = parent {
        if matches!(candidate.value().name(), "body" | "html") {
            break;
        }
        let value = scores.get(&candidate.id()).copied().unwrap_or(0.0);
        if value < threshold {
            break;
        }
        if value > last {
            chosen = candidate;
            break;
        }
        last = value;
        parent = candidate.parent().and_then(ElementRef::wrap);
    }

    // A chapter title or a byline often sits just above the blocks that carry
    // the text. Climb while the parent adds little more text than the root,
    // so a sidebar or a menu never comes along.
    let named_root = named_comments(&chosen);
    let mut root = chosen;
    let mut root_text = chars(&flat_text(&chosen));
    for _ in 0..3 {
        let Some(parent) = root.parent().and_then(ElementRef::wrap) else {
            break;
        };
        if matches!(parent.value().name(), "body" | "html") {
            break;
        }
        if furniture::hard_reason(&parent).is_some() {
            break;
        }
        let parent_text = chars(&flat_text(&parent));
        if parent_text as f64 > root_text as f64 * 1.2 + 200.0 {
            break;
        }
        root = parent;
        root_text = parent_text;
    }

    let mut roots = vec![root];
    let chosen_text = chars(&flat_text(&root));
    if chosen_text < 100 {
        return fallback(document, &furniture)
            .map(|mut pick| {
                pick.keep_named = named_root;
                pick
            })
            .or(Some(Pick {
                roots,
                keep_named: named_root,
            }));
    }
    join_neighbours(&mut roots, root, &scores, &furniture, &order, chosen_text);
    roots.sort_by_key(|root| order.get(&root.id()).copied().unwrap_or(usize::MAX));
    Some(Pick {
        roots,
        keep_named: named_root,
    })
}

/// True when the element, or one of its close ancestors, is named like a
/// comments section.
fn named_comments(element: &ElementRef<'_>) -> bool {
    let mut current = Some(*element);
    for _ in 0..6 {
        let Some(candidate) = current else {
            return false;
        };
        if matches!(
            furniture::class_reason(&candidate),
            Some(furniture::Reason::Comments)
        ) {
            return true;
        }
        current = candidate.parent().and_then(ElementRef::wrap);
    }
    // A forum page holds its whole text in blocks that are named comments.
    // When those blocks are most of what the page says, they are the article.
    let total = chars(&flat_text(element));
    if total == 0 {
        return false;
    }
    let mut named = 0usize;
    let mut stack: Vec<ElementRef<'_>> = element.children().filter_map(ElementRef::wrap).collect();
    while let Some(item) = stack.pop() {
        if matches!(
            furniture::class_reason(&item),
            Some(furniture::Reason::Comments)
        ) {
            named += chars(&flat_text(&item));
            continue;
        }
        stack.extend(item.children().filter_map(ElementRef::wrap));
    }
    named * 2 > total
}

/// The neighbours of the top candidate often hold the rest of the article.
/// They are taken when their score passes the Readability test, with a cap on
/// how many they are and how much text they bring.
fn join_neighbours<'a>(
    roots: &mut Vec<ElementRef<'a>>,
    chosen: ElementRef<'a>,
    scores: &HashMap<NodeId, f64>,
    furniture: &HashSet<NodeId>,
    order: &HashMap<NodeId, usize>,
    chosen_text: usize,
) {
    let Some(parent) = chosen.parent().and_then(ElementRef::wrap) else {
        return;
    };
    if parent.value().name() == "html" {
        return;
    }
    let threshold = (scores.get(&chosen.id()).copied().unwrap_or(0.0) * 0.2).max(10.0);
    let cap = (chosen_text * 3).max(2000);
    let mut extra = 0usize;
    let mut extra_chars = 0usize;
    let mut siblings: Vec<ElementRef<'_>> =
        parent.children().filter_map(ElementRef::wrap).collect();
    siblings.sort_by_key(|sibling| order.get(&sibling.id()).copied().unwrap_or(usize::MAX));
    for sibling in siblings {
        if sibling.id() == chosen.id() || furniture.contains(&sibling.id()) {
            continue;
        }
        let text = flat_text(&sibling);
        let length = chars(&text);
        if length < 25 {
            continue;
        }
        let density = link_density(&sibling);
        let score = scores.get(&sibling.id()).copied().unwrap_or(0.0);
        let accepted = if score > threshold {
            density < 0.4
        } else if sibling.value().name() == "p" {
            density < 0.25 && length > 80
        } else {
            density == 0.0
                && length > 80
                && matches!(sibling.value().name(), "div" | "section" | "blockquote")
        };
        if !accepted {
            continue;
        }
        if extra >= MAX_EXTRA_ROOTS || extra_chars + length > cap {
            break;
        }
        extra += 1;
        extra_chars += length;
        roots.push(sibling);
    }
}

/// The best block under the body, for a page that scores nothing.
fn fallback<'a>(document: &'a Html, furniture: &HashSet<NodeId>) -> Option<Pick<'a>> {
    let body = document
        .select(&selector("body"))
        .next()
        .unwrap_or_else(|| document.root_element());
    let mut best: Option<(usize, ElementRef<'a>)> = None;
    for child in body.children().filter_map(ElementRef::wrap) {
        if furniture.contains(&child.id()) {
            continue;
        }
        let length = chars(&flat_text(&child));
        if length < 80 {
            continue;
        }
        if best.as_ref().map(|(top, _)| length > *top).unwrap_or(true) {
            best = Some((length, child));
        }
    }
    match best {
        Some((_, element)) => Some(Pick {
            roots: vec![element],
            keep_named: false,
        }),
        None => {
            if chars(&flat_text(&body)) >= 80 {
                Some(Pick {
                    roots: vec![body],
                    keep_named: false,
                })
            } else {
                None
            }
        }
    }
}

/// Where each element sits in the page, for document order.
fn document_order(document: &Html) -> HashMap<NodeId, usize> {
    let mut order = HashMap::new();
    for (index, element) in document.select(&selector("*")).enumerate() {
        order.insert(element.id(), index);
    }
    order
}

#[cfg(test)]
mod tests {
    use super::*;
    use scraper::Html;

    #[test]
    fn the_article_wins_over_a_menu_and_a_sidebar() {
        let html = Html::parse_document(
            r#"<html><body>
            <nav class="menu"><a href="/a">One</a><a href="/b">Two</a><a href="/c">Three</a></nav>
            <div class="content">
              <h1>A day at the harbour</h1>
              <p>The boats came in at dawn, and the market opened soon after, with bread and fish.</p>
              <p>By noon the square was full, and the band played for an hour, badly but with spirit.</p>
              <p>In the evening the lights came on along the wall, and the town went quiet again.</p>
            </div>
            <aside class="sidebar"><p>Popular posts you may have missed, and a long list of links that nobody needs.</p></aside>
            </body></html>"#,
        );
        let pick = pick(&html).unwrap();
        let root = pick.roots[0];
        assert!(
            root.value().classes().any(|class| class == "content"),
            "picked {}",
            root.value().name()
        );
    }

    #[test]
    fn a_page_of_links_scores_nothing() {
        let html = Html::parse_document(
            r#"<html><body><nav class="menu">
            <a href="/a">One</a><a href="/b">Two</a><a href="/c">Three</a>
            </nav></body></html>"#,
        );
        let pick = pick(&html);
        assert!(pick.is_none() || flat_text(&pick.unwrap().roots[0]).is_empty());
    }

    #[test]
    fn a_paragraph_wrapper_is_not_chosen_over_the_article() {
        let html = Html::parse_document(
            r#"<html><body>
            <div class="site"><div class="post-body">
            <p>This is the first real paragraph of the story, with commas, and enough words to count.</p>
            <p>This is the second real paragraph, also with commas, and a little more text to read.</p>
            <p>This is the third real paragraph, which ends the story and says goodbye to the reader.</p>
            </div></div></body></html>"#,
        );
        let pick = pick(&html).unwrap();
        let text: String = pick
            .roots
            .iter()
            .map(|root| flat_text(root))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(text.contains("This is the third real paragraph"), "{text}");
        assert!(
            pick.roots.len() <= 2,
            "the page is one article, not {}",
            pick.roots.len()
        );
    }

    #[test]
    fn the_link_density_of_a_block_is_measured() {
        let html = Html::parse_fragment(r#"<div><a href="/x">one two</a> three</div>"#);
        let root = html
            .root_element()
            .children()
            .filter_map(ElementRef::wrap)
            .next()
            .unwrap();
        let density = link_density(&root);
        assert!((0.5..0.6).contains(&density), "{density}");
    }
}
