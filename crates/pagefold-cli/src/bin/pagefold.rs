//! The `pagefold` binary. It runs the same command line as `pagefold-cli`.

fn main() -> std::process::ExitCode {
    pagefold_cli::main_entry()
}
