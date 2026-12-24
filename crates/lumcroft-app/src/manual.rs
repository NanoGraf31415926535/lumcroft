//! The one manual, shared by the Help page and `lumcroft help`.
//!
//! The text is `apps/desktop/src/manual.json`. The app imports the same file.
//! A topic id and its heading cannot drift, because there is only one list.

use serde::Deserialize;

/// The manual as the file holds it.
#[derive(Debug, Clone, Deserialize)]
pub struct Manual {
    pub version: u32,
    pub topics: Vec<Topic>,
    pub shortcuts: Vec<Shortcut>,
}

/// One topic: a heading, why it matters, and numbered steps.
#[derive(Debug, Clone, Deserialize)]
pub struct Topic {
    pub id: String,
    pub title: String,
    pub why: String,
    pub steps: Vec<String>,
    #[serde(default)]
    pub limits: Vec<Limit>,
    pub go: Go,
}

/// One real limit, with the constant it comes from.
#[derive(Debug, Clone, Deserialize)]
pub struct Limit {
    pub key: String,
    pub label: String,
    pub value: String,
}

/// The screen a topic talks about.
#[derive(Debug, Clone, Deserialize)]
pub struct Go {
    pub page: String,
    #[serde(default)]
    pub panel: Option<String>,
    pub label: String,
}

/// One row of the shortcut table. `sources` names the files that handle it.
#[derive(Debug, Clone, Deserialize)]
pub struct Shortcut {
    pub keys: String,
    pub codes: Vec<String>,
    pub action: String,
    #[serde(rename = "where")]
    pub place: String,
    pub sources: Vec<String>,
}

impl Manual {
    /// The topic with this id, or nothing.
    pub fn topic(&self, id: &str) -> Option<&Topic> {
        self.topics.iter().find(|topic| topic.id == id)
    }
}

/// Read the manual from the file that the app also reads.
pub fn manual() -> Manual {
    serde_json::from_str(include_str!("../../../apps/desktop/src/manual.json"))
        .expect("the shared manual is valid JSON")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_topic_has_a_heading_and_a_step() {
        let manual = manual();
        assert_eq!(manual.version, 1);
        assert!(!manual.topics.is_empty());
        for topic in &manual.topics {
            assert!(!topic.id.trim().is_empty());
            assert!(!topic.title.trim().is_empty());
            assert!(!topic.why.trim().is_empty());
            assert!(!topic.steps.is_empty(), "{} has no steps", topic.id);
            assert!(!topic.go.label.trim().is_empty());
        }
    }

    #[test]
    fn topic_ids_are_unique() {
        let manual = manual();
        let mut ids: Vec<&str> = manual
            .topics
            .iter()
            .map(|topic| topic.id.as_str())
            .collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), manual.topics.len());
    }

    #[test]
    fn the_reader_topics_are_present() {
        let manual = manual();
        for id in [
            "signing-in-out",
            "add-file",
            "folders",
            "add-store",
            "add-browser",
            "turn-pages",
            "tap-swipe",
            "scrubber",
            "contents",
            "themes-fonts",
            "two-page-spread",
            "read-aloud",
            "search",
            "highlights-notes",
            "bookmarks",
            "ai-panel",
            "library",
            "reading-stats",
            "collections",
            "guide",
            "keyboard",
            "book-wont-open",
            "when-something-fails",
        ] {
            assert!(manual.topic(id).is_some(), "missing topic {id}");
        }
    }
}
