//! `lumcroft help` reads the same list as the Help page. These tests run the
//! real binary and compare its words with the shared manual.

use std::process::{Command, Output};

use lumcroft_app::manual::manual;

fn run(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_lumcroft"))
        .args(args)
        .output()
        .expect("the lumcroft binary runs")
}

fn text(output: &Output) -> String {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn help_lists_every_topic_id_and_heading() {
    let output = text(&run(&["help"]));
    for topic in manual().topics {
        assert!(output.contains(&topic.id), "{} is missing", topic.id);
        assert!(output.contains(&topic.title), "{} is missing", topic.title);
    }
    assert!(output.contains("Run lumcroft help <topic>"));
}

#[test]
fn help_prints_one_topic_with_its_heading_and_steps() {
    let output = text(&run(&["help", "read-aloud"]));
    let manual = manual();
    let topic = manual.topic("read-aloud").expect("the read-aloud topic");
    assert!(output.starts_with(&topic.title));
    assert!(output.contains(&topic.why));
    assert!(output.contains(&format!("1. {}", topic.steps[0])));
    assert!(output.contains(&topic.go.label));
}

#[test]
fn the_keyboard_topic_prints_the_shortcut_table() {
    let output = text(&run(&["help", "keyboard"]));
    assert!(output.contains("Keys"));
    assert!(output.contains("F11"));
    assert!(output.contains("Cmd K or Ctrl K"));
    assert!(output.contains("Book menu"));
}

#[test]
fn an_unknown_topic_names_the_topic_and_the_way_to_the_list() {
    let output = run(&["help", "no-such-topic"]);
    assert!(!output.status.success());
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(error.contains("no-such-topic"));
    assert!(error.contains("lumcroft help"));
}
