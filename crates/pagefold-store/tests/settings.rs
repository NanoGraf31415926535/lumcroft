//! The reading settings: the type options of the reader and the old file.

use pagefold_store::Settings;

fn read(text: &str) -> Settings {
    serde_json::from_str::<Settings>(text).expect("read the settings")
}

#[test]
fn a_new_reader_starts_with_a_comfortable_page() {
    let mut settings = Settings::default();
    settings.clamp();
    assert_eq!(settings.version, 3);
    assert!(settings.spread);
    assert_eq!(settings.font_weight, 400);
    assert_eq!(settings.indent, 1.6);
    assert_eq!(settings.paragraph_spacing, 0.0);
    assert_eq!(settings.turn, pagefold_store::Turn::Slide);
    assert_eq!(settings.animation_ms, 200);
    assert!(settings.hyphenation);
}

#[test]
fn an_old_file_with_no_indent_keeps_paragraph_space() {
    // A version 1 file that turned the indent off means: space between
    // paragraphs instead.
    let mut settings =
        read(r#"{"version":1,"paragraph_indent":false,"font_size":21.0,"font_family":"sans"}"#);
    settings.clamp();
    assert_eq!(settings.version, 3);
    assert_eq!(settings.indent, 0.0);
    assert_eq!(settings.paragraph_spacing, 0.85);
    assert_eq!(settings.font_size, 21.0);
    assert_eq!(
        settings.font.len(),
        0,
        "the app picks the face of the family"
    );
}

#[test]
fn an_old_file_with_an_indent_keeps_the_indent() {
    let mut settings = read(r#"{"version":1,"paragraph_indent":true}"#);
    settings.clamp();
    assert_eq!(settings.indent, 1.6);
    assert_eq!(settings.paragraph_spacing, 0.0);
}

#[test]
fn a_new_file_keeps_its_own_type() {
    let mut settings = read(
        r#"{"version":2,"font":"eb-garamond","font_weight":550,"indent":0.5,
            "paragraph_spacing":0.35,"line_height":1.9,"alignment":"left"}"#,
    );
    settings.clamp();
    assert_eq!(settings.font, "eb-garamond");
    assert_eq!(settings.font_weight, 550);
    assert_eq!(settings.indent, 0.5);
    assert_eq!(settings.paragraph_spacing, 0.35);
    assert_eq!(settings.line_height, 1.9);
    assert_eq!(
        settings.turn,
        pagefold_store::Turn::Slide,
        "an old file slides"
    );
}

#[test]
fn an_old_one_page_file_starts_with_two_pages() {
    let mut settings = read(r#"{"version":2,"spread":false}"#);
    settings.clamp();
    assert_eq!(settings.version, 3);
    assert!(settings.spread);
}

#[test]
fn a_new_one_page_choice_is_kept() {
    let mut settings = read(r#"{"version":3,"spread":false}"#);
    settings.clamp();
    assert_eq!(settings.version, 3);
    assert!(!settings.spread);
}

#[test]
fn the_turn_is_fade_or_off_or_a_quick_slide() {
    let mut settings = read(r#"{"version":2,"turn":"fade","animation_ms":9000}"#);
    settings.clamp();
    assert_eq!(settings.turn, pagefold_store::Turn::Fade);
    assert_eq!(settings.animation_ms, 400, "a long turn is cut short");

    let mut instant = read(r#"{"version":2,"turn":"off","animation_ms":0}"#);
    instant.clamp();
    assert_eq!(instant.turn, pagefold_store::Turn::Off);
    assert_eq!(instant.animation_ms, 0);
}

#[test]
fn a_voice_and_its_speed_are_kept_and_clamped() {
    let mut settings =
        read(r#"{"version":2,"voice":"  Daniel  ","voice_speed":9.0,"voice_pitch":0.1}"#);
    settings.clamp();
    assert_eq!(settings.voice, "Daniel");
    assert_eq!(settings.voice_speed, 3.0);
    assert_eq!(settings.voice_pitch, 0.5);

    let old = read(r#"{"version":2}"#);
    assert_eq!(old.voice, "");
    assert_eq!(old.voice_speed, 1.0);
    assert_eq!(old.voice_pitch, 1.0);
}

#[test]
fn every_type_value_stays_in_a_range_the_reader_can_show() {
    let mut settings = read(
        r#"{"version":2,"font":"  Literata!  ","font_weight":9000,"indent":9.0,
            "paragraph_spacing":-2.0,"font_size":2.0,"line_height":9.0,
            "text_width":9999,"page_margin":0}"#,
    );
    settings.clamp();
    assert_eq!(
        settings.font, "Literata",
        "a face id has only letters and a dash"
    );
    assert_eq!(settings.font_weight, 800);
    assert_eq!(settings.indent, 2.5);
    assert_eq!(settings.paragraph_spacing, 0.0);
    assert_eq!(settings.font_size, 12.0);
    assert_eq!(settings.line_height, 2.4);
    assert_eq!(settings.text_width, 1200);
    assert_eq!(settings.page_margin, 8);
}
