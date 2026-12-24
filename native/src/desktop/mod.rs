mod app;
mod audio;
mod keys;
mod paths;
mod pdf;
mod speech;
mod wav;

pub fn run() -> Result<(), String> {
    app::run()
}
