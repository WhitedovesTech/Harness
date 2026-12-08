#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod secure_store;

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--account-secure-store"))
    {
        std::process::exit(secure_store::run());
    }
    ocean_tauri::run();
}
