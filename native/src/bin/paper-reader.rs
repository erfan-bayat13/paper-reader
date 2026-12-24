fn main() {
    if let Err(error) = paper_reader_core::desktop::run() {
        eprintln!("paper-reader: {error}");
        std::process::exit(1);
    }
}
