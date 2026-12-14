//! The `pagefold-cli` binary. It runs the same command line as `pagefold`.

fn main() -> std::process::ExitCode {
    pagefold_cli::main_entry()
}
