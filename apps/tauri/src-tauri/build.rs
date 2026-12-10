fn main() {
    // Keep resource directories present so dev `cargo check`/`cargo test` succeed before staging.
    for dir in ["resources/server", "resources/node"] {
        let _ = std::fs::create_dir_all(dir);
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "pick_folder",
            "open_external_url",
            "get_startup_state",
            "show_main_window",
            "retry_start_server",
            "check_for_updates",
            "set_beast_mode_hotkey",
            "popout_open",
            "popout_set_always_on_top",
            "popout_close",
        ]),
    ))
    .expect("failed to build Tauri application")
}
