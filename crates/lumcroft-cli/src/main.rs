//! The `lumcroft-cli` binary. It runs the same command line as `lumcroft`.

fn main() -> std::process::ExitCode {
    lumcroft_cli::main_entry()
}
