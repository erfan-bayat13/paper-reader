mod app;
mod audio;
mod keys;
mod paths;
mod pdf;
mod references;
mod speech;
mod tools;
mod wav;

pub fn run() -> Result<(), String> {
    app::run()
}
