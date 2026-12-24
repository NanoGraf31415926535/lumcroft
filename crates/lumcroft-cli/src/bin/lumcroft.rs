//! The `lumcroft` binary. It runs the same command line as `lumcroft-cli`.

fn main() -> std::process::ExitCode {
    lumcroft_cli::main_entry()
}
