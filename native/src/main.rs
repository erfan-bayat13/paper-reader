#[tokio::main]
async fn main() {
    if let Err(error) = paper_reader_core::run_server().await {
        eprintln!("paper-reader-core: {error}");
        std::process::exit(1);
    }
}
