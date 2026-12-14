//! The manual states limits. This test reads the same file and checks each
//! value against the constant that the parser uses, so the words cannot drift.

#[cfg(test)]
mod tests {
    use crate::parsers::{comic, data, delimited, limits, mobi, odt};

    fn manual() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../apps/desktop/src/manual.json"))
            .expect("the shared manual is valid JSON")
    }

    fn megabytes(bytes: u64) -> String {
        format!("{} MB", bytes / (1024 * 1024))
    }

    fn count(value: usize) -> String {
        let digits = value.to_string();
        let mut out = String::new();
        for (index, digit) in digits.chars().enumerate() {
            if index > 0 && (digits.len() - index).is_multiple_of(3) {
                out.push(',');
            }
            out.push(digit);
        }
        out
    }

    fn expected(key: &str) -> Option<String> {
        Some(match key {
            "max_input" => megabytes(limits::MAX_INPUT_BYTES),
            "max_entry" => megabytes(limits::MAX_ENTRY_BYTES),
            "max_total" => megabytes(limits::MAX_TOTAL_BYTES),
            "max_entries" => count(limits::MAX_ENTRIES),
            "max_xml_nodes" => count(limits::MAX_XML_NODES as usize),
            "max_xml_depth" => format!("{} levels", limits::MAX_XML_DEPTH),
            "max_comic_entry" => megabytes(comic::MAX_ENTRY_BYTES),
            "max_rows" => count(delimited::MAX_ROWS),
            "max_columns" => count(delimited::MAX_COLUMNS),
            "max_odt_blocks" => count(odt::MAX_BLOCKS),
            "max_odt_rows" => count(odt::MAX_TABLE_ROWS),
            "max_odt_columns" => count(odt::MAX_TABLE_COLUMNS),
            "max_data" => megabytes(data::MAX_BYTES as u64),
            "max_mobi" => megabytes(mobi::MAX_TEXT_BYTES as u64),
            _ => return None,
        })
    }

    #[test]
    fn every_core_limit_matches_its_constant() {
        let manual = manual();
        let topic = manual["topics"]
            .as_array()
            .expect("topics")
            .iter()
            .find(|topic| topic["id"] == "book-wont-open")
            .expect("the book-wont-open topic");
        let mut checked = 0;
        for limit in topic["limits"].as_array().expect("limits") {
            let key = limit["key"].as_str().expect("a key");
            let value = limit["value"].as_str().expect("a value");
            let Some(want) = expected(key) else {
                continue;
            };
            assert_eq!(value, want, "{key} does not match its constant");
            checked += 1;
        }
        assert!(checked >= 14, "only {checked} limits were checked");
    }
}
