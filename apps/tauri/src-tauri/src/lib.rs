pub mod integrity;
mod server;
#[cfg(windows)]
mod webview;
#[cfg(windows)]
mod window_chrome;

use serde::{Deserialize, Serialize};
use server::{
    is_embedded_splash_url, is_exact_managed_origin, splash_url, stop_child, ManagedServer,
};
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

#[derive(Default)]
struct AppState {
    server: Mutex<Option<ManagedServer>>,
    child: Arc<Mutex<Option<Child>>>,
    startup_lock: Mutex<()>,
    granted_port: Mutex<Option<u16>>,
    exiting: AtomicBool,
    window_ready: AtomicBool,
    update_check_in_progress: AtomicBool,
    port: Mutex<Option<u16>>,
    url: Mutex<Option<String>>,
    status: Mutex<String>,
    error: Mutex<Option<String>>,
    logs: Mutex<Vec<String>>,
}

struct AtomicFlagGuard<'a>(&'a AtomicBool);

impl Drop for AtomicFlagGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn show_message_dialog_async(
    app: AppHandle,
    title: String,
    message: String,
    kind: MessageDialogKind,
) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .message(message)
            .title(title)
            .kind(kind)
            .blocking_show();
    });
}

#[derive(Deserialize, PartialEq, Eq)]
struct UpdateAccess {
    address: url::Url,
    token: String,
}

async fn update_access(state: &AppState) -> Option<UpdateAccess> {
    let (port, secret) = {
        let server = state.server.lock().ok()?;
        let server = server.as_ref()?;
        (server.port, server.update_secret.clone())
    };
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?
        .post(format!("http://127.0.0.1:{port}/api/desktop/update-access"))
        .header("x-ocean-update-secret", secret)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}

#[derive(Deserialize)]
struct BrowserPairing {
    #[serde(rename = "pairingUrl")]
    pairing_url: String,
}

async fn browser_pairing_url(state: &AppState) -> Option<String> {
    let (port, secret) = {
        let server = state.server.lock().ok()?;
        let server = server.as_ref()?;
        (server.port, server.update_secret.clone())
    };
    let pairing: BrowserPairing = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?
        .post(format!(
            "http://127.0.0.1:{port}/api/desktop/browser-pairing"
        ))
        .header("x-ocean-update-secret", secret)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    pairing
        .pairing_url
        .starts_with(&format!("http://127.0.0.1:{port}/"))
        .then_some(pairing.pairing_url)
}

fn update_transport_allowed(address: &url::Url, debug: bool) -> bool {
    let loopback = matches!(address.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    address.scheme() == "https" || (debug && address.scheme() == "http" && loopback)
}

fn update_request(access: &UpdateAccess, version: &str) -> Result<(url::Url, String), String> {
    // NTREA: Control update checks use HTTPS in release; debug may use local loopback servers.
    if !update_transport_allowed(&access.address, cfg!(debug_assertions)) {
        return Err("Control updates require HTTPS outside debug builds".into());
    }
    let target = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "windows-x86_64",
        ("windows", "aarch64") => "windows-aarch64",
        ("macos", "aarch64") => "darwin-aarch64",
        ("macos", "x86_64") => "darwin-x86_64",
        ("linux", "x86_64") => "linux-x86_64",
        ("linux", "aarch64") => "linux-aarch64",
        _ => return Err("Updates are not available for this platform yet".into()),
    };
    let endpoint = access
        .address
        .join(&format!("/v1/updates/{target}/{version}"))
        .map_err(|error| error.to_string())?;
    Ok((endpoint, format!("Bearer {}", access.token)))
}

#[cfg(test)]
mod control_update_tests {
    use super::*;

    #[test]
    fn update_transport_policy() {
        let http_loopback = url::Url::parse("http://localhost:3000").unwrap();
        let http_remote = url::Url::parse("http://control.example.test").unwrap();
        assert!(!update_transport_allowed(&http_loopback, false));
        assert!(update_transport_allowed(&http_loopback, true));
        assert!(!update_transport_allowed(&http_remote, true));
    }

    #[test]
    fn administrator_update_policy_disables_updates_from_either_hive() {
        assert!(!updates_disabled(None, None));
        assert!(updates_disabled(Some(1), None));
        assert!(updates_disabled(None, Some(1)));
        assert!(!updates_disabled(Some(0), Some(0)));
    }

    #[test]
    fn control_update_request_has_the_session_header() {
        let access = UpdateAccess {
            address: "https://control.example.test".parse().unwrap(),
            token: "test-session".into(),
        };
        if let Ok((endpoint, bearer)) = update_request(&access, "1.2.3") {
            assert_eq!(endpoint.origin(), access.address.origin());
            assert!(endpoint.path().starts_with("/v1/updates/"));
            assert!(endpoint.path().ends_with("/1.2.3"));
            assert_eq!(bearer, "Bearer test-session");
        }
    }
}

fn check_for_updates_async(app: AppHandle, state: Arc<AppState>, interactive: bool) {
    #[cfg(windows)]
    if windows_updates_disabled() {
        if interactive {
            show_message_dialog_async(
                app,
                "Ocean Update".into(),
                "Updates are disabled by your administrator.".into(),
                MessageDialogKind::Info,
            );
        }
        return;
    }

    if state
        .update_check_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    tauri::async_runtime::spawn(async move {
        let _guard = AtomicFlagGuard(&state.update_check_in_progress);
        let Some(access) = update_access(&state).await else {
            if interactive {
                show_message_dialog_async(
                    app,
                    "Ocean Update".into(),
                    "Sign in to Ocean to check for updates.".into(),
                    MessageDialogKind::Info,
                );
            }
            return;
        };
        let (endpoint, bearer) = match update_request(&access, &app.package_info().version.to_string()) {
            Ok(request) => request,
            Err(error) => {
                if interactive {
                    show_message_dialog_async(app, "Ocean Update".into(), error, MessageDialogKind::Error);
                }
                return;
            }
        };
        let updater = match app
            .updater_builder()
            .configure_client(|client| client.redirect(reqwest::redirect::Policy::none()))
            .endpoints(vec![endpoint])
            .and_then(|builder| builder.header(reqwest::header::AUTHORIZATION, bearer))
            .and_then(|builder| builder.build())
        {
            Ok(updater) => updater,
            Err(err) => {
                if interactive {
                    show_message_dialog_async(
                        app,
                        "Ocean Update".to_string(),
                        format!("Could not initialize updater: {err}"),
                        MessageDialogKind::Error,
                    );
                }
                return;
            }
        };

        match updater.check().await {
            Ok(Some(update)) => {
                if update.download_url.origin() != access.address.origin()
                    || !update.download_url.path().starts_with("/v1/downloads/")
                {
                    return;
                }
                let mut msg = format!("Update to v{} available.", update.version);
                if let Some(body) = update
                    .body
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let preview: String = body.chars().take(280).collect();
                    msg.push_str("\n\n");
                    msg.push_str(&preview);
                }

                let app_for_dialog = app.clone();
                let confirmed = tauri::async_runtime::spawn_blocking(move || {
                    app_for_dialog
                        .dialog()
                        .message(msg)
                        .title("Ocean Update")
                        .kind(MessageDialogKind::Info)
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "Restart to update".to_string(),
                            "Later".to_string(),
                        ))
                        .blocking_show()
                })
                .await
                .unwrap_or(false);

                if !confirmed || update_access(&state).await.as_ref() != Some(&access) {
                    return;
                }

                match update.download(|_, _| {}, || {}).await {
                    Ok(bytes) => {
                        // Stop the managed Node server first so Windows NSIS can overwrite bundled resources cleanly.
                        state.exiting.store(true, Ordering::SeqCst);
                        stop_child(&state.child);
                        if let Ok(mut guard) = state.server.lock() {
                            if let Some(mut srv) = guard.take() {
                                srv.stop();
                            }
                        }

                        match update.install(&bytes) {
                            Ok(()) => {
                                #[cfg(not(windows))]
                                app.restart();
                            }
                            Err(err) => {
                                state.exiting.store(false, Ordering::SeqCst);
                                restart_server(&app, &state);
                                show_message_dialog_async(
                                    app,
                                    "Ocean Update".to_string(),
                                    format!("Failed to install update: {err}"),
                                    MessageDialogKind::Error,
                                );
                            }
                        }
                    }
                    Err(err) => {
                        show_message_dialog_async(
                            app,
                            "Ocean Update".to_string(),
                            format!("Failed to download update: {err}"),
                            MessageDialogKind::Error,
                        );
                    }
                }
            }
            Ok(None) => {
                if interactive {
                    let version = app.package_info().version.to_string();
                    show_message_dialog_async(
                        app,
                        "Ocean Update".to_string(),
                        format!("You're up to date (Ocean v{version})."),
                        MessageDialogKind::Info,
                    );
                }
            }
            Err(err) => {
                if interactive {
                    show_message_dialog_async(
                        app,
                        "Ocean Update".to_string(),
                        format!("Could not check for updates: {err}"),
                        MessageDialogKind::Warning,
                    );
                }
            }
        }
    });
}

fn updates_disabled(hklm: Option<u32>, hkcu: Option<u32>) -> bool {
    hklm == Some(1) || hkcu == Some(1)
}

#[cfg(windows)]
fn windows_updates_disabled() -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let read_policy = |hive| {
        RegKey::predef(hive)
            .open_subkey("SOFTWARE\\Policies\\Ocean")
            .ok()
            .and_then(|key| key.get_value::<u32, _>("DisableUpdates").ok())
    };
    updates_disabled(
        read_policy(HKEY_LOCAL_MACHINE),
        read_policy(HKEY_CURRENT_USER),
    )
}

#[derive(Clone, Serialize)]
struct StartupStatePayload {
    status: String,
    url: Option<String>,
    error: Option<String>,
    logs: Vec<String>,
}

/// Commands the managed page may call on the main window. The page calls `show_main_window`
/// after its first render, so it must be granted here or the window stays hidden.
const MANAGED_MAIN_PERMISSIONS: &[&str] = &[
    "allow-pick-folder",
    "allow-open-external-url",
    "allow-check-for-updates",
    "allow-set-beast-mode-hotkey",
    "allow-popout-open",
    "allow-show-main-window",
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "core:window:allow-is-maximized",
    "core:window:allow-close",
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-start-dragging",
    "core:webview:deny-internal-toggle-devtools",
];

fn authorize_window(
    window: &tauri::WebviewWindow,
    state: &AppState,
    splash: bool,
) -> Result<(), String> {
    let url = window.url().map_err(|err| err.to_string())?;
    let port = state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
    let managed = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port_or_known_default() == Some(port);
    let local_splash = splash
        && ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            || (url.host_str() == Some("tauri.localhost")
                && (url.scheme() == "http" || url.scheme() == "https")));
    if window.label() == "main" && (managed || local_splash) {
        Ok(())
    } else {
        Err("Unauthorized webview origin".into())
    }
}

fn emit_startup_state(app: &AppHandle, event: &str, state: &AppState) {
    let payload = StartupStatePayload {
        status: state
            .status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "Starting Ocean…".to_string()),
        url: state.url.lock().ok().and_then(|u| u.clone()),
        error: state.error.lock().ok().and_then(|e| e.clone()),
        logs: state.logs.lock().map(|l| l.clone()).unwrap_or_default(),
    };
    let _ = app.emit_to("main", event, payload);
}

#[tauri::command]
fn get_startup_state(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<StartupStatePayload, String> {
    authorize_window(&window, &state, true)?;
    Ok(StartupStatePayload {
        status: state
            .status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "Starting Ocean…".to_string()),
        url: state.url.lock().ok().and_then(|u| u.clone()),
        error: state.error.lock().ok().and_then(|e| e.clone()),
        logs: state.logs.lock().map(|l| l.clone()).unwrap_or_default(),
    })
}

fn verify_startup_integrity(
    app: &AppHandle,
    resource_dir: Option<&std::path::Path>,
) -> Result<(), integrity::IntegrityError> {
    let root = resource_dir.ok_or_else(|| integrity::IntegrityError::Read("server".into()))?;
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(|key| key.as_str())
        .filter(|key| !key.trim().is_empty())
        .ok_or(integrity::IntegrityError::Signature)?;
    integrity::verify(root, key, env!("CARGO_PKG_VERSION"))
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
        let Ok(_startup) = state.startup_lock.lock() else {
            return;
        };
        if state.exiting.load(Ordering::SeqCst) {
            return;
        }
        state.window_ready.store(false, Ordering::SeqCst);
        if let Some(main) = app.get_webview_window("main") {
            if let Ok(splash) = splash_url().parse() {
                let _ = main.navigate(splash);
            }
        }
        for (label, window) in app.webview_windows() {
            if label.starts_with("popout-") {
                let _ = window.close();
            }
        }
        if let Ok(mut port) = state.port.lock() {
            *port = None;
        }
        if let Ok(mut url) = state.url.lock() {
            *url = None;
        }
        if let Ok(mut guard) = state.server.lock() {
            guard.take();
        }
        stop_child(&state.child);
        let resource_dir = app.path().resource_dir().ok();
        // NTREA: Verify every release launch, including retries, while holding the startup lock.
        #[cfg(not(debug_assertions))]
        if let Err(err) = verify_startup_integrity(&app, resource_dir.as_deref()) {
            eprintln!("{err}");
            if let Ok(mut status) = state.status.lock() {
                *status = "Startup failed".to_string();
            }
            if let Ok(mut error) = state.error.lock() {
                *error = Some("This installation was modified; please reinstall".to_string());
            }
            emit_startup_state(&app, "startup-error", &state);
            return;
        }
        match ManagedServer::start(
            resource_dir.as_deref(),
            Arc::clone(&state.child),
            &state.exiting,
            state.granted_port.lock().ok().and_then(|port| *port),
        ) {
            Ok(managed) => {
                if state.exiting.load(Ordering::SeqCst) {
                    return;
                }
                let port = managed.port;
                if let Ok(mut granted) = state.granted_port.lock() {
                    if granted.is_none() {
                        *granted = Some(port);
                    }
                }
                let origin = format!("http://127.0.0.1:{port}/*");
                // NTREA: Runtime grants follow the per-launch readiness proof and bind to one origin.
                let main = MANAGED_MAIN_PERMISSIONS.iter().fold(
                    CapabilityBuilder::new("managed-main")
                        .local(false)
                        .remote(origin.clone())
                        .window("main"),
                    |builder, permission| builder.permission(*permission),
                );
                let popout = CapabilityBuilder::new("managed-popout")
                    .local(false)
                    .remote(origin)
                    .window("popout-*")
                    .permission("allow-popout-set-always-on-top")
                    .permission("allow-popout-close");
                if let Err(err) = app
                    .add_capability(main)
                    .and_then(|_| app.add_capability(popout))
                {
                    stop_child(&state.child);
                    if let Ok(mut e) = state.error.lock() {
                        *e = Some(format!("Could not grant managed server permissions: {err}"));
                    }
                    emit_startup_state(&app, "startup-error", &state);
                    return;
                }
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
                emit_startup_state(&app, "startup-ready", &state);
            }
            Err(message) => {
                if let Ok(mut s) = state.status.lock() {
                    *s = "Startup failed".to_string();
                }
                if let Ok(mut e) = state.error.lock() {
                    *e = Some(message);
                }
                emit_startup_state(&app, "startup-error", &state);
            }
        }
    });
}

#[tauri::command]
fn retry_start_server(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    authorize_window(&window, &state, true)?;
    spawn_server_async(app, Arc::clone(state.inner()));
    Ok(())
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
fn open_external_url(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    url: String,
) -> Result<(), String> {
    authorize_window(&window, &state, false)?;
    open_url_in_system_browser(&app, &url)
}

/// Settings → About "Check for updates". Installing still needs the user's "Restart to update".
#[tauri::command]
fn check_for_updates(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    interactive: Option<bool>,
) -> Result<(), String> {
    authorize_window(&window, &state, false)?;
    check_for_updates_async(app, Arc::clone(&state), interactive.unwrap_or(true));
    Ok(())
}

/// The kill switch for Beast Mode. It is pressed while another app has focus, so it is a global
/// shortcut owned by this process and it reaches the server directly, not through the web view.
const BEAST_MODE_HOTKEY: &str = "Ctrl+Alt+Shift+Escape";

async fn stop_beast_mode(state: &AppState) {
    let access = state
        .server
        .lock()
        .ok()
        .and_then(|server| server.as_ref().map(|s| (s.port, s.update_secret.clone())));
    let Some((port, secret)) = access else {
        return;
    };
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()
    else {
        return;
    };
    if let Err(error) = client
        .post(format!(
            "http://127.0.0.1:{port}/api/desktop/beast-mode/stop"
        ))
        .header("x-ocean-update-secret", secret)
        .send()
        .await
    {
        eprintln!("Could not stop Beast Mode from the shortcut: {error}");
    }
}

/// Armed while Beast Mode is on and released when it is off, so the keys are free the rest of the time.
#[tauri::command]
fn set_beast_mode_hotkey(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<(), String> {
    authorize_window(&window, &state, false)?;
    let shortcuts = app.global_shortcut();
    if shortcuts.is_registered(BEAST_MODE_HOTKEY) {
        shortcuts
            .unregister(BEAST_MODE_HOTKEY)
            .map_err(|error| error.to_string())?;
    }
    // Shown in the taskbar and the window switcher, so it is visible without Ocean in front.
    let _ = window.set_title(if enabled {
        "Ocean - Beast Mode is on"
    } else {
        "Ocean"
    });
    if !enabled {
        return Ok(());
    }
    let state = Arc::clone(state.inner());
    shortcuts
        .on_shortcut(BEAST_MODE_HOTKEY, move |_app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                let state = Arc::clone(&state);
                tauri::async_runtime::spawn(async move { stop_beast_mode(&state).await });
            }
        })
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod beast_mode_hotkey_tests {
    use super::*;

    #[test]
    fn kill_switch_shortcut_is_valid() {
        assert!(BEAST_MODE_HOTKEY
            .parse::<tauri_plugin_global_shortcut::Shortcut>()
            .is_ok());
    }
}

const POPOUT_PREFIX: &str = "popout-";
const POPOUT_CLOSED_EVENT: &str = "ocean://popout-closed";

/// Pop-out windows are named by the web app, so the name is checked before it reaches a window.
fn is_popout_label(label: &str) -> bool {
    label.strip_prefix(POPOUT_PREFIX).is_some_and(|rest| {
        !rest.is_empty()
            && rest.len() <= 48
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    })
}

/// Width and height of a new pop-out: a small picture-in-picture window, or an ordinary one.
fn popout_default_size(floating: bool) -> (f64, f64) {
    if floating {
        (420.0, 300.0)
    } else {
        (960.0, 680.0)
    }
}

/// The main window opens and closes pop-outs; a pop-out may only close or pin itself.
fn authorize_popout_caller(
    window: &tauri::WebviewWindow,
    state: &AppState,
    target: &str,
) -> Result<(), String> {
    if !is_popout_label(target) {
        return Err("Not a pop-out window".into());
    }
    if window.label() == "main" {
        return authorize_window(window, state, false);
    }
    let url = window.url().map_err(|err| err.to_string())?;
    let port = state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
    if window.label() == target && url.scheme() == "http" && is_exact_managed_origin(&url, port) {
        Ok(())
    } else {
        Err("Unauthorized webview origin".into())
    }
}

/// Opens a pop-out showing one Ocean page, or reuses the window if it is already open. Floating
/// stays above other apps. Size and position come back from the window-state plugin, so each
/// window reopens where it was left.
#[tauri::command]
fn popout_open(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    label: String,
    url: String,
    title: String,
    floating: bool,
) -> Result<(), String> {
    authorize_popout_caller(&window, &state, &label)?;
    if window.label() != "main" {
        return Err("Only the main window opens pop-outs".into());
    }
    let url: url::Url = url
        .parse()
        .map_err(|_| "Invalid pop-out address".to_string())?;
    let port = state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
    if url.scheme() != "http" || !is_exact_managed_origin(&url, port) {
        return Err("Pop-outs can only show Ocean".into());
    }
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_title(&title);
        if existing.url().map_err(|error| error.to_string())? != url {
            existing.navigate(url).map_err(|error| error.to_string())?;
        }
        existing
            .set_always_on_top(floating)
            .map_err(|error| error.to_string())?;
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    let (width, height) = popout_default_size(floating);
    let nav_port = Arc::clone(state.inner());
    let nav_app = app.clone();
    let new_win_state = Arc::clone(state.inner());
    let new_win_app = app.clone();
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(240.0, 160.0)
        .always_on_top(floating)
        .browser_accelerator_keys(false)
        .initialization_script("window.__OCEAN_TAURI__ = true;")
        .on_navigation(move |url| {
            let port = nav_port.port.lock().ok().and_then(|p| *p).unwrap_or(0);
            if is_exact_managed_origin(url, port) {
                true
            } else {
                let _ = open_url_in_system_browser(&nav_app, url.as_str());
                false
            }
        })
        .on_new_window(move |url, _features| {
            let port = new_win_state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
            if (url.scheme() == "http" || url.scheme() == "https")
                && !is_exact_managed_origin(&url, port)
            {
                let _ = open_url_in_system_browser(&new_win_app, url.as_str());
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Floating and Window differ only by this flag, so the menu can switch a window without reloading it.
#[tauri::command]
fn popout_set_always_on_top(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    label: String,
    enabled: bool,
) -> Result<(), String> {
    authorize_popout_caller(&window, &state, &label)?;
    app.get_webview_window(&label)
        .ok_or_else(|| "That pop-out is not open".to_string())?
        .set_always_on_top(enabled)
        .map_err(|error| error.to_string())
}

/// Closing, by either side, ends in the `popout-closed` event so the main window returns the tab.
#[tauri::command]
fn popout_close(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    label: String,
) -> Result<(), String> {
    authorize_popout_caller(&window, &state, &label)?;
    match app.get_webview_window(&label) {
        Some(target) => target.close().map_err(|error| error.to_string()),
        None => Ok(()),
    }
}

fn notify_popout_closed(app: &AppHandle, label: &str) {
    if is_popout_label(label) {
        let _ = app.emit_to("main", POPOUT_CLOSED_EVENT, label.to_string());
    }
}

#[cfg(test)]
mod popout_tests {
    use super::*;

    #[test]
    fn only_web_chosen_popout_names_are_accepted() {
        assert!(is_popout_label("popout-preview"));
        assert!(is_popout_label("popout-terminal-2"));
        for bad in [
            "main",
            "popout-",
            "popout",
            "Popout-preview",
            "popout-Preview",
            "popout-a/b",
            "popout-a b",
            &format!("popout-{}", "a".repeat(49)),
        ] {
            assert!(!is_popout_label(bad), "{bad} must be refused");
        }
    }

    #[test]
    fn floating_is_a_small_window() {
        let (floating_width, floating_height) = popout_default_size(true);
        let (window_width, window_height) = popout_default_size(false);
        assert!(floating_width < window_width && floating_height < window_height);
    }
}

#[tauri::command]
async fn pick_folder(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    initial_path: Option<String>,
) -> Result<Option<String>, String> {
    authorize_window(&window, &state, false)?;
    let mut dialog = app.dialog().file();
    if let Some(path) = initial_path.filter(|path| !path.trim().is_empty()) {
        dialog = dialog.set_directory(path);
    }
    Ok(dialog.blocking_pick_folder().map(|path| path.to_string()))
}

fn focus_main_window(app: &AppHandle) {
    if !app
        .state::<Arc<AppState>>()
        .window_ready
        .load(Ordering::SeqCst)
    {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn show_main_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    custom_frame: Option<bool>,
) -> Result<(), String> {
    authorize_window(&window, &state, true)?;
    if !state.window_ready.swap(true, Ordering::SeqCst) {
        #[cfg(windows)]
        if custom_frame == Some(true) {
            if let Err(error) = window
                .set_decorations(false)
                .and_then(|_| window_chrome::install(&window))
            {
                eprintln!("Could not initialize the Windows title bar: {error}");
            }
        }
        focus_main_window(&app);
    }
    Ok(())
}

fn restart_server(app: &AppHandle, state: &Arc<AppState>) {
    state.window_ready.store(false, Ordering::SeqCst);
    spawn_server_async(app.clone(), Arc::clone(state));
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        if let Err(error) = window_chrome::uninstall(&window) {
            eprintln!("Could not restore the startup window frame: {error}");
        }
        if let Ok(splash) = splash_url().parse() {
            let _ = window.navigate(splash);
        }
    }
}

fn build_tray(app: &AppHandle, state: Arc<AppState>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Ocean", true, None::<&str>)?;
    let browser_item = MenuItem::with_id(app, "browser", "Open in Browser", true, None::<&str>)?;
    let restart_item = MenuItem::with_id(app, "restart", "Restart Server", true, None::<&str>)?;
    let updates_item = MenuItem::with_id(
        app,
        "check_updates",
        "Check for updates",
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Ocean", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_item,
            &browser_item,
            &restart_item,
            &updates_item,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Ocean")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" => focus_main_window(app),
            "browser" => {
                let app = app.clone();
                let state = Arc::clone(&state);
                tauri::async_runtime::spawn(async move {
                    let fallback = state.port.lock().ok().and_then(|port| *port);
                    let url = match browser_pairing_url(&state).await {
                        Some(url) => url,
                        None => match fallback {
                            Some(port) => format!("http://127.0.0.1:{port}/"),
                            None => return,
                        },
                    };
                    let _ = open_url_in_system_browser(&app, &url);
                });
            }
            "restart" => restart_server(app, &state),
            "check_updates" => {
                check_for_updates_async(app.clone(), Arc::clone(&state), true);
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
    // The update access request builds a client before the updater plugin initializes TLS.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let state = Arc::new(AppState {
        status: Mutex::new("Starting Ocean…".to_string()),
        ..Default::default()
    });
    let state_for_setup = Arc::clone(&state);
    let state_for_exit = Arc::clone(&state);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            focus_main_window(app)
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            get_startup_state,
            show_main_window,
            retry_start_server,
            open_external_url,
            pick_folder,
            check_for_updates,
            set_beast_mode_hotkey,
            popout_open,
            popout_set_always_on_top,
            popout_close
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                notify_popout_closed(window.app_handle(), window.label());
            }
        })
        .setup(move |app| {
            let app_handle = app.handle().clone();
            spawn_server_async(app_handle.clone(), Arc::clone(&state_for_setup));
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
            let window = WebviewWindowBuilder::from_config(&app_handle, &window_config)?
                .browser_accelerator_keys(false)
                .initialization_script(if cfg!(windows) {
                    "window.__OCEAN_TAURI__ = true; window.__OCEAN_TAURI_FRAME__ = true;"
                } else {
                    "window.__OCEAN_TAURI__ = true;"
                })
                .on_navigation(move |url| {
                    let port = nav_state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
                    if is_embedded_splash_url(url) || is_exact_managed_origin(url, port) {
                        true
                    } else {
                        let _ = open_url_in_system_browser(&nav_app, url.as_str());
                        false
                    }
                })
                .on_new_window(move |url, _features| {
                    let port = new_win_state.port.lock().ok().and_then(|p| *p).unwrap_or(0);
                    if (url.scheme() == "http" || url.scheme() == "https")
                        && !is_exact_managed_origin(&url, port)
                    {
                        let _ = open_url_in_system_browser(&new_win_app, url.as_str());
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            #[cfg(windows)]
            webview::disable_default_context_menu(&window)?;
            #[cfg(not(windows))]
            drop(window);

            build_tray(&app_handle, Arc::clone(&state_for_setup))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Ocean Tauri application");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            state_for_exit.exiting.store(true, Ordering::SeqCst);
            stop_child(&state_for_exit.child);
            if let Ok(mut guard) = state_for_exit.server.lock() {
                if let Some(mut srv) = guard.take() {
                    srv.stop();
                }
            }
        }
    });
}

#[cfg(test)]
mod managed_main_permission_tests {
    use super::*;

    #[test]
    fn managed_page_can_show_the_main_window_it_was_granted() {
        assert!(MANAGED_MAIN_PERMISSIONS.contains(&"allow-show-main-window"));
    }
}
