mod server;

use serde::Serialize;
use server::{is_local_app_url, ManagedServer};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct AppState {
    server: Mutex<Option<ManagedServer>>,
    port: Mutex<Option<u16>>,
    url: Mutex<Option<String>>,
    status: Mutex<String>,
    error: Mutex<Option<String>>,
    logs: Mutex<Vec<String>>,
}

#[derive(Serialize)]
struct StartupStatePayload {
    status: String,
    url: Option<String>,
    error: Option<String>,
    logs: Vec<String>,
}

#[tauri::command]
fn get_startup_state(state: tauri::State<'_, Arc<AppState>>) -> StartupStatePayload {
    StartupStatePayload {
        status: state
            .status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "Starting Ocean…".to_string()),
        url: state.url.lock().ok().and_then(|u| u.clone()),
        error: state.error.lock().ok().and_then(|e| e.clone()),
        logs: state.logs.lock().map(|l| l.clone()).unwrap_or_default(),
    }
}

fn spawn_server_async(app: AppHandle, state: Arc<AppState>) {
    if let Ok(mut status) = state.status.lock() {
        *status = "Starting Ocean server…".to_string();
    }
    if let Ok(mut err) = state.error.lock() {
        *err = None;
    }
    if let Ok(mut url) = state.url.lock() {
        *url = None;
    }

    thread::spawn(move || {
        let resource_dir = app.path().resource_dir().ok();
        match ManagedServer::start(resource_dir.as_deref()) {
            Ok(managed) => {
                let port = managed.port;
                let app_url = managed.app_url.clone();
                let logs = managed.recent_logs();

                if let Ok(mut guard) = state.server.lock() {
                    if let Some(mut old) = guard.take() {
                        old.stop();
                    }
                    *guard = Some(managed);
                }
                if let Ok(mut p) = state.port.lock() {
                    *p = Some(port);
                }
                if let Ok(mut u) = state.url.lock() {
                    *u = Some(app_url.clone());
                }
                if let Ok(mut s) = state.status.lock() {
                    *s = "Connected to Ocean".to_string();
                }
                if let Ok(mut l) = state.logs.lock() {
                    *l = logs;
                }
            }
            Err(message) => {
                if let Ok(mut s) = state.status.lock() {
                    *s = "Startup failed".to_string();
                }
                if let Ok(mut e) = state.error.lock() {
                    *e = Some(message);
                }
            }
        }
    });
}

#[tauri::command]
fn retry_start_server(app: AppHandle, state: tauri::State<'_, Arc<AppState>>) {
    spawn_server_async(app, Arc::clone(state.inner()));
}

fn open_url_in_system_browser(app: &AppHandle, raw_url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw_url.trim()).map_err(|err| format!("Invalid URL: {err}"))?;
    match parsed.scheme() {
        "http" | "https" => {
            if app.opener().open_url(parsed.as_str(), None::<&str>).is_ok() {
                return Ok(());
            }
            #[cfg(windows)]
            {
                std::process::Command::new("rundll32")
                    .args(["url.dll,FileProtocolHandler", parsed.as_str()])
                    .spawn()
                    .map(|_| ())
                    .map_err(|err| format!("Failed to open browser: {err}"))
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("open")
                    .arg(parsed.as_str())
                    .spawn()
                    .map(|_| ())
                    .map_err(|err| format!("Failed to open browser: {err}"))
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                std::process::Command::new("xdg-open")
                    .arg(parsed.as_str())
                    .spawn()
                    .map(|_| ())
                    .map_err(|err| format!("Failed to open browser: {err}"))
            }
        }
        other => Err(format!("Unsupported URL scheme: {other}")),
    }
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    open_url_in_system_browser(&app, &url)
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn build_tray(app: &AppHandle, state: Arc<AppState>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Ocean", true, None::<&str>)?;
    let browser_item = MenuItem::with_id(app, "browser", "Open in Browser", true, None::<&str>)?;
    let restart_item = MenuItem::with_id(app, "restart", "Restart Server", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Ocean", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_item, &browser_item, &restart_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Ocean")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" => focus_main_window(app),
            "browser" => {
                if let Ok(guard) = state.url.lock() {
                    if let Some(url) = guard.as_ref() {
                        let _ = open_url_in_system_browser(app, url);
                    }
                }
            }
            "restart" => {
                if let Some(window) = app.get_webview_window("main") {
                    if let Ok(splash) = "tauri://localhost/index.html".parse() {
                        let _ = window.navigate(splash);
                    }
                }
                spawn_server_async(app.clone(), Arc::clone(&state));
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

pub fn run() {
    let state = Arc::new(AppState {
        status: Mutex::new("Starting Ocean…".to_string()),
        ..Default::default()
    });
    let state_for_setup = Arc::clone(&state);
    let state_for_exit = Arc::clone(&state);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            get_startup_state,
            retry_start_server,
            open_external_url
        ])
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let window_config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or_else(|| tauri::Error::AssetNotFound("main window config".into()))?;

            let nav_state = Arc::clone(&state_for_setup);
            let nav_app = app_handle.clone();
            let new_win_state = Arc::clone(&state_for_setup);
            let new_win_app = app_handle.clone();
            WebviewWindowBuilder::from_config(&app_handle, &window_config)?
                .initialization_script("window.__OCEAN_TAURI__ = true;")
                .on_navigation(move |url| {
                    let port = nav_state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
                    if is_local_app_url(url, port) {
                        true
                    } else {
                        let _ = open_url_in_system_browser(&nav_app, url.as_str());
                        false
                    }
                })
                .on_new_window(move |url, _features| {
                    let port = new_win_state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
                    if (url.scheme() == "http" || url.scheme() == "https")
                        && !is_local_app_url(&url, port)
                    {
                        let _ = open_url_in_system_browser(&new_win_app, url.as_str());
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;

            build_tray(&app_handle, Arc::clone(&state_for_setup))?;
            spawn_server_async(app_handle, Arc::clone(&state_for_setup));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Ocean Tauri application");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            if let Ok(mut guard) = state_for_exit.server.lock() {
                if let Some(mut srv) = guard.take() {
                    srv.stop();
                }
            }
        }
    });
}

