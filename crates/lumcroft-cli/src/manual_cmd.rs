//! `lumcroft help`: the same manual that the Help page shows.

use lumcroft_app::manual::{manual, Topic};

/// List every topic, or print one topic by id.
pub fn print(topic: Option<&str>) -> Result<(), String> {
    let manual = manual();
    match topic {
        None => {
            println!("Lumcroft help");
            println!();
            println!("Topics:");
            for item in &manual.topics {
                println!("  {:<28} {}", item.id, item.title);
            }
            println!();
            println!("Run lumcroft help <topic> to read one topic.");
        }
        Some(id) => {
            let item = manual.topic(id).ok_or_else(|| {
                format!("there is no topic called {id}. Run lumcroft help to see the topics.")
            })?;
            print_topic(item);
        }
    }
    Ok(())
}

fn print_topic(topic: &Topic) {
    println!("{}", topic.title);
    println!();
    println!("{}", topic.why);
    println!();
    for (index, step) in topic.steps.iter().enumerate() {
        println!("{}. {}", index + 1, step);
    }
    if !topic.limits.is_empty() {
        println!();
        println!("Limits");
        for limit in &topic.limits {
            println!("  {}: {}", limit.label, limit.value);
        }
    }
    if topic.id == "keyboard" {
        let manual = manual();
        println!();
        println!("Keys");
        for shortcut in &manual.shortcuts {
            println!(
                "  {:<28} {:<42} {}",
                shortcut.keys, shortcut.action, shortcut.place
            );
        }
    }
    println!();
    println!("{}", topic.go.label);
}
