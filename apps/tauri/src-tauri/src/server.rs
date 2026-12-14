use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use url::Url;

const MAX_LOG_LINES: usize = 80;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const READINESS_TIMEOUT: Duration = Duration::from_secs(5);
const READINESS_PATH: &str = "/.well-known/ocean/desktop-readiness";

type HmacSha256 = Hmac<Sha256>;

#[cfg(test)]
fn readiness_proof(secret: &str, challenge: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key");
    mac.update(format!("ocean-desktop-readiness:{challenge}").as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn verify_readiness_proof(secret: &str, challenge: &str, proof: &str) -> bool {
    if proof.len() != 64 {
        return false;
    }
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key");
    mac.update(format!("ocean-desktop-readiness:{challenge}").as_bytes());
    let Ok(bytes) = hex_decode(proof) else {
        return false;
    };
    mac.verify_slice(&bytes).is_ok()
}

fn hex_decode(value: &str) -> Result<Vec<u8>, ()> {
    if value.len() % 2 != 0
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(());
    }
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let digit = |b: u8| if b <= b'9' { b - b'0' } else { b - b'a' + 10 };
            Ok(digit(pair[0]) * 16 + digit(pair[1]))
        })
        .collect()
}

fn check_readiness(port: u16, secret: &str) -> Result<(), String> {
    let mut entropy = [0_u8; 16];
    getrandom::fill(&mut entropy)
        .map_err(|e| format!("Could not generate readiness challenge: {e}"))?;
    let challenge: String = entropy.iter().map(|b| format!("{b:02x}")).collect();
    let address = format!("127.0.0.1:{port}").parse().unwrap();
    let mut stream = TcpStream::connect_timeout(&address, READINESS_TIMEOUT)
        .map_err(|e| format!("Readiness connection failed: {e}"))?;
    stream
        .set_read_timeout(Some(READINESS_TIMEOUT))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(READINESS_TIMEOUT))
        .map_err(|e| e.to_string())?;
    write!(stream, "GET {READINESS_PATH}?challenge={challenge} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").map_err(|e| e.to_string())?;
    let mut response = Vec::new();
    stream
        .take(4097)
        .read_to_end(&mut response)
        .map_err(|e| e.to_string())?;
    if response.len() > 4096 {
        return Err("Readiness response exceeded 4 KB".into());
    }
    let response = std::str::from_utf8(&response).map_err(|_| "Invalid readiness response")?;
    let (headers, body) = response
        .split_once("\r\n\r\n")
        .ok_or("Malformed readiness response")?;
    if !headers.starts_with("HTTP/1.1 200") && !headers.starts_with("HTTP/1.0 200") {
        return Err("Readiness endpoint did not return 200".into());
    }
    let body = body.trim();
    if !verify_readiness_proof(secret, &challenge, body) {
        return Err("Managed server readiness proof failed".into());
    }
    Ok(())
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Parse `Pairing URL: http://127.0.0.1:<port>/pair#token=<token>` from server stdout.
pub fn parse_pairing_url(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("Pairing URL:")?;
    let url = rest.trim();
    if url.starts_with("http://") || url.starts_with("https://") {
        Some(url.to_string())
    } else {
        None
    }
}

/// Validate a server-emitted pairing URL and rewrite `/pair#token=...` to `/#token=...`.
pub fn rewrite_pairing_url(raw: &str, expected_port: u16) -> Result<String, String> {
    let mut url = Url::parse(raw).map_err(|e| format!("Invalid pairing URL: {e}"))?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port_or_known_default() != Some(expected_port)
        || url.path() != "/pair"
        || url.query().is_some()
        || !url.fragment().is_some_and(|f| {
            f.strip_prefix("token=")
                .is_some_and(|token| !token.is_empty())
        })
    {
        return Err("Server returned an invalid pairing URL".into());
    }
    url.set_path("/");
    Ok(url.to_string())
}

/// Resolve the Node executable: `OCEAN_NODE_BIN`, bundled `node/node.exe` (or `node/node`), or `node` on PATH.
#[cfg(debug_assertions)]
pub fn resolve_node_bin(resource_dir: Option<&Path>) -> PathBuf {
    let env_override = std::env::var("OCEAN_NODE_BIN").ok();
    resolve_node_bin_from(resource_dir, env_override.as_deref())
}

#[cfg(any(debug_assertions, test))]
pub fn resolve_node_bin_from(resource_dir: Option<&Path>, env_override: Option<&str>) -> PathBuf {
    if let Some(explicit) = env_override.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(explicit);
    }

    if let Some(res) = resource_dir {
        let bin_name = if cfg!(windows) { "node.exe" } else { "node" };
        let bundled = res.join("node").join(bin_name);
        if bundled.is_file() {
            return bundled;
        }
    }

    PathBuf::from("node")
}

/// Return true if `url` belongs to Tauri's splash origin or the local Ocean server.
pub fn is_embedded_splash_url(url: &Url) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"))
        || url.as_str() == "about:blank"
}

pub fn splash_url() -> &'static str {
    #[cfg(windows)]
    {
        "http://tauri.localhost/index.html"
    }
    #[cfg(not(windows))]
    {
        "tauri://localhost/index.html"
    }
}

pub fn is_exact_managed_origin(url: &Url, server_port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(server_port)
}

/// Resolve `apps/server/dist/bin.mjs` from env override, bundled resources, or workspace.
#[cfg(debug_assertions)]
pub fn resolve_server_entry(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("OCEAN_SERVER_ENTRY") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate.is_file() {
                return Ok(candidate);
            }
            return Err(format!(
                "OCEAN_SERVER_ENTRY points to missing file: {}",
                candidate.display()
            ));
        }
    }

    if let Some(res) = resource_dir {
        let bundled = res.join("server").join("dist").join("bin.mjs");
        if bundled.is_file() {
            return Ok(bundled);
        }
    }

    let mut search_roots = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            search_roots.push(parent.to_path_buf());
        }
    }
    search_roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    if let Ok(cwd) = std::env::current_dir() {
        search_roots.push(cwd);
    }

    for root in search_roots {
        for ancestor in root.ancestors() {
            let candidate = ancestor
                .join("apps")
                .join("server")
                .join("dist")
                .join("bin.mjs");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    Err(
        "Could not locate apps/server/dist/bin.mjs. Run `corepack pnpm exec vp run --filter ocean build` first."
            .to_string(),
    )
}

/// Pick `OCEAN_PORT` if valid, otherwise bind an ephemeral loopback port.
pub fn pick_free_port() -> Result<u16, String> {
    let env_port = std::env::var("OCEAN_PORT").ok();
    pick_free_port_from(env_port.as_deref())
}

pub fn pick_free_port_from(env_port: Option<&str>) -> Result<u16, String> {
    if let Some(raw) = env_port {
        if let Ok(port) = raw.trim().parse::<u16>() {
            if port > 0 {
                return Ok(port);
            }
        }
    }

    let listener = TcpListener::bind("127.0.0.1:14321")
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))
        .map_err(|err| format!("Failed to allocate local port: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("Failed to read local port: {err}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Startup logs are handed to the webview and shown in error screens people paste into reports,
/// so credentials the server prints (the one-time pairing token, bearer values) never enter them.
pub fn redact_log_line(line: &str) -> String {
    let mut redacted = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = ["token=", "Bearer "]
        .iter()
        .filter_map(|marker| rest.find(marker).map(|at| (at, marker.len())))
        .min()
    {
        let (at, marker_len) = start;
        let value_start = at + marker_len;
        redacted.push_str(&rest[..value_start]);
        redacted.push_str("[redacted]");
        let value_len = rest[value_start..]
            .find(|ch: char| ch.is_whitespace() || matches!(ch, '&' | '"' | '\''))
            .unwrap_or(rest.len() - value_start);
        rest = &rest[value_start + value_len..];
    }
    redacted.push_str(rest);
    redacted
}

fn push_log(logs: &Arc<Mutex<VecDeque<String>>>, line: String) {
    let line = redact_log_line(&line);
    if let Ok(mut guard) = logs.lock() {
        if guard.len() >= MAX_LOG_LINES {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

fn migration_status(port: u16) -> Option<String> {
    let mut stream = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().ok()?,
        Duration::from_millis(200),
    )
    .ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(200)))
        .ok()?;
    stream
        .write_all(b"GET / HTTP/1.0\r\nHost: localhost\r\nAccept: application/json\r\n\r\n")
        .ok()?;
    let mut response = String::new();
    stream.take(16384).read_to_string(&mut response).ok()?;
    let (headers, body) = response.split_once("\r\n\r\n")?;
    if !headers.starts_with("HTTP/1.1 503") && !headers.starts_with("HTTP/1.0 503") {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let migration = value.get("migration")?;
    if migration.is_null() {
        None
    } else {
        Some(migration.to_string())
    }
}

pub struct ManagedServer {
    child: Arc<Mutex<Option<Child>>>,
    pub port: u16,
    pub app_url: String,
    pub update_secret: String,
    logs: Arc<Mutex<VecDeque<String>>>,
}

impl ManagedServer {
    pub fn start(
        resource_dir: Option<&Path>,
        slot: Arc<Mutex<Option<Child>>>,
        exiting: &std::sync::atomic::AtomicBool,
        retained_port: Option<u16>,
    ) -> Result<Self, String> {
        // NTREA: Shipping launches use only the bundled, integrity-checked runtime and entry.
        #[cfg(not(debug_assertions))]
        let (node_bin, entry) = {
            let root = resource_dir.ok_or("Bundled resources unavailable")?;
            (root.join("node/node.exe"), root.join("server/dist/bin.mjs"))
        };
        #[cfg(debug_assertions)]
        let (node_bin, entry) = (
            resolve_node_bin(resource_dir),
            resolve_server_entry(resource_dir)?,
        );
        let port = match retained_port {
            Some(port) => port,
            None => pick_free_port()?,
        };
        let mut entropy = [0_u8; 32];
        getrandom::fill(&mut entropy)
            .map_err(|err| format!("Could not generate update credential: {err}"))?;
        let update_secret: String = entropy.iter().map(|byte| format!("{byte:02x}")).collect();
        getrandom::fill(&mut entropy)
            .map_err(|err| format!("Could not generate readiness secret: {err}"))?;
        let readiness_secret: String = entropy.iter().map(|byte| format!("{byte:02x}")).collect();

        let mut cmd = Command::new(&node_bin);
        cmd.arg(&entry)
            .arg("serve")
            .arg("--port")
            .arg(port.to_string())
            .arg("--no-browser")
            .arg("--host")
            .arg("127.0.0.1");

        if let Ok(base_dir) = std::env::var("OCEAN_HOME") {
            let trimmed = base_dir.trim();
            if !trimmed.is_empty() {
                cmd.arg("--base-dir").arg(trimmed);
            }
        }

        if let Some(home_dir) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
        {
            let home_path = PathBuf::from(home_dir);
            let mut extra_dirs = Vec::new();
            let gemini_bin = home_path.join(".gemini").join("bin");
            if gemini_bin.is_dir() {
                extra_dirs.push(gemini_bin);
            }
            let obscura_bin = home_path.join(".ocean").join("tools").join("obscura");
            if obscura_bin.is_dir() {
                extra_dirs.push(obscura_bin);
            }
            if !extra_dirs.is_empty() {
                let current_path = std::env::var_os("PATH").unwrap_or_default();
                let mut paths: Vec<PathBuf> = extra_dirs;
                paths.extend(std::env::split_paths(&current_path));
                if let Ok(joined) = std::env::join_paths(paths) {
                    cmd.env("PATH", joined);
                }
            }
        }

        cmd.env_remove("OCEAN_LAN")
            .env("OCEAN_TAURI_UPDATE_SECRET", &update_secret)
            .env("OCEAN_TAURI_READINESS_SECRET", &readiness_secret)
            .env("OCEAN_TAURI_VERSION", env!("CARGO_PKG_VERSION"))
            .env("OCEAN_TAURI_MANAGED_CLIENT", "1")
            .env("OCEAN_NO_BROWSER", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // NTREA: Shipping children must not inherit development or Node injection settings.
        #[cfg(not(debug_assertions))]
        cmd.env_remove("VITE_DEV_SERVER_URL")
            .env_remove("OCEAN_DEV_AUTH_TOKEN")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env("OCEAN_TAURI_SHIPPING", "1");

        if let Ok(executable) = std::env::current_exe() {
            cmd.env("OCEAN_ACCOUNT_SECURE_STORE", executable);
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|err| {
            format!(
                "Failed to spawn `{}` ({}): {err}",
                node_bin.display(),
                entry.display()
            )
        })?;
        #[cfg(windows)]
        kill_with_this_process(&child);

        let logs = Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES)));
        let (tx, rx) = mpsc::channel::<String>();

        if let Some(stdout) = child.stdout.take() {
            let logs_out = Arc::clone(&logs);
            let tx_out = tx.clone();
            thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    let _ = tx_out.send(line.clone());
                    push_log(&logs_out, line);
                }
            });
        }

        if let Some(stderr) = child.stderr.take() {
            let logs_err = Arc::clone(&logs);
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    push_log(&logs_err, format!("[stderr] {line}"));
                }
            });
        }

        {
            let mut guard = slot.lock().map_err(|_| "Server lock poisoned")?;
            if exiting.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = Self::kill_process(&mut child);
                return Err("Server startup cancelled".into());
            }
            *guard = Some(child);
        }
        let mut deadline = Instant::now() + STARTUP_TIMEOUT;
        let mut discovered_url: Option<String> = None;
        let mut last_migration = None;
        let mut next_probe = Instant::now();

        while Instant::now() < deadline {
            if let Ok(line) = rx.recv_timeout(Duration::from_millis(25)) {
                deadline = Instant::now() + STARTUP_TIMEOUT;
                if let Some(url) = parse_pairing_url(&line) {
                    discovered_url = Some(url);
                    break;
                }
            }

            if Instant::now() >= next_probe {
                next_probe = Instant::now() + Duration::from_secs(1);
                if let Some(progress) = migration_status(port) {
                    if last_migration.as_ref() != Some(&progress) {
                        last_migration = Some(progress);
                        deadline = Instant::now() + STARTUP_TIMEOUT;
                    }
                }
            }

            let status = {
                let mut guard = slot.lock().map_err(|_| "Server lock poisoned")?;
                let child = guard.as_mut().ok_or("Server startup cancelled")?;
                child.try_wait().ok().flatten()
            };
            if let Some(status) = status {
                let captured = Self::snapshot_logs(&logs);
                return Err(format!(
                    "Ocean server exited early with status {status}.\n{}",
                    captured.join("\n")
                ));
            }
        }

        let app_url = match discovered_url {
            Some(raw) => match rewrite_pairing_url(&raw, port) {
                Ok(rewritten) => rewritten,
                Err(err) => {
                    stop_child(&slot);
                    return Err(err);
                }
            },
            None => {
                let captured = Self::snapshot_logs(&logs);
                stop_child(&slot);
                return Err(format!(
                    "Timed out waiting for Ocean server on port {port}.\n{}",
                    captured.join("\n")
                ));
            }
        };

        // NTREA: Prove this exact listener inherited the launch secret before trusting its URL.
        if let Err(err) = check_readiness(port, &readiness_secret) {
            stop_child(&slot);
            return Err(err);
        }

        Ok(Self {
            update_secret,
            child: slot,
            port,
            app_url,
            logs,
        })
    }

    fn snapshot_logs(logs: &Arc<Mutex<VecDeque<String>>>) -> Vec<String> {
        logs.lock()
            .map(|guard| guard.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn recent_logs(&self) -> Vec<String> {
        Self::snapshot_logs(&self.logs)
    }

    fn kill_process(child: &mut Child) -> Result<(), String> {
        let pid = child.id();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = child.kill();
        let _ = child.wait();
        Ok(())
    }

    pub fn stop(&mut self) {
        stop_child(&self.child);
    }
}

/// If Ocean crashes or is force-killed, the exit handler never runs. Putting the server in a
/// kill-on-close job makes Windows end it with us, so the next launch doesn't find a stale
/// server holding the port and database (and installers can replace `node.exe`).
#[cfg(windows)]
fn kill_with_this_process(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    // The handle is deliberately never closed: the OS closes it when this process exits.
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        job as usize
    });
    if job != 0 {
        unsafe {
            AssignProcessToJobObject(job as _, child.as_raw_handle() as _);
        }
    }
}

pub fn stop_child(slot: &Mutex<Option<Child>>) {
    if let Ok(mut guard) = slot.lock() {
        if let Some(mut child) = guard.take() {
            let _ = ManagedServer::kill_process(&mut child);
        }
    }
}

impl Drop for ManagedServer {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readiness_proof_matches_only_the_challenge_and_secret() {
        let proof = readiness_proof("launch-secret", "abc123");
        assert_eq!(
            proof,
            "88dbee62045c1ed4d5f3c24b377073e3cb46dc671b9adab836a61fb85af418c6"
        );
        assert!(verify_readiness_proof("launch-secret", "abc123", &proof));
        assert!(!verify_readiness_proof(
            "launch-secret",
            "different",
            &proof
        ));
        assert!(!verify_readiness_proof("wrong-secret", "abc123", &proof));
    }

    #[test]
    fn parses_pairing_url_from_stdout_line() {
        assert_eq!(
            parse_pairing_url("Pairing URL: http://127.0.0.1:14321/pair#token=ABC123"),
            Some("http://127.0.0.1:14321/pair#token=ABC123".to_string())
        );
        assert_eq!(
            parse_pairing_url("  Pairing URL:   http://127.0.0.1:9000/pair#token=xyz  "),
            Some("http://127.0.0.1:9000/pair#token=xyz".to_string())
        );
        assert_eq!(
            parse_pairing_url("Connection string: http://127.0.0.1:14321"),
            None
        );
        assert_eq!(parse_pairing_url("Pairing URL: ftp://invalid"), None);
    }

    #[test]
    fn redacts_credentials_from_startup_logs() {
        assert_eq!(
            redact_log_line("Pairing URL: http://127.0.0.1:14321/pair#token=ABC123"),
            "Pairing URL: http://127.0.0.1:14321/pair#token=[redacted]"
        );
        assert_eq!(
            redact_log_line("GET /x?token=abc&other=1 Authorization: Bearer s3cr3t-value done"),
            "GET /x?token=[redacted]&other=1 Authorization: Bearer [redacted] done"
        );
        assert_eq!(
            redact_log_line("Server ready on port 14321"),
            "Server ready on port 14321"
        );
        assert_eq!(
            redact_log_line("trailing token="),
            "trailing token=[redacted]"
        );
    }

    #[test]
    fn rewrites_valid_pairing_url_to_root_hash() {
        assert_eq!(
            rewrite_pairing_url("http://127.0.0.1:14321/pair#token=ABC123", 14321),
            Ok("http://127.0.0.1:14321/#token=ABC123".to_string())
        );
    }

    #[test]
    fn rejects_invalid_pairing_urls() {
        let cases = [
            "not a url",
            "https://127.0.0.1:14321/pair#token=ABC123",
            "http://localhost:14321/pair#token=ABC123",
            "http://192.168.1.5:14321/pair#token=ABC123",
            "http://127.0.0.1:9999/pair#token=ABC123",
            "http://127.0.0.1:14321/other#token=ABC123",
            "http://127.0.0.1:14321/pair?foo=bar#token=ABC123",
            "http://127.0.0.1:14321/pair",
            "http://127.0.0.1:14321/pair#other=ABC123",
            "http://127.0.0.1:14321/pair#token=",
        ];
        for raw in cases {
            assert!(
                rewrite_pairing_url(raw, 14321).is_err(),
                "expected error for {raw}"
            );
        }
    }

    #[test]
    fn separates_splash_and_exact_managed_origins() {
        for raw in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/index.html",
            "https://tauri.localhost/index.html",
            "about:blank",
        ] {
            let url = Url::parse(raw).unwrap();
            assert!(is_embedded_splash_url(&url), "expected splash for {raw}");
        }
        let evil = Url::parse("http://tauri.localhost.evil.com/").unwrap();
        assert!(!is_embedded_splash_url(&evil));
        for raw in [
            "http://127.0.0.1:14321/pair",
            "http://localhost:14321/",
            "https://127.0.0.1:14321/",
        ] {
            let url = Url::parse(raw).unwrap();
            assert_eq!(
                is_exact_managed_origin(&url, 14321),
                raw.starts_with("http://127.0.0.1")
            );
        }
    }

    #[test]
    fn picks_free_port_respecting_env_override() {
        assert_eq!(pick_free_port_from(Some("18432")), Ok(18432));
        assert_eq!(pick_free_port_from(Some(" 19001 ")), Ok(19001));

        for invalid in [None, Some(""), Some("0"), Some("not-a-port"), Some("70000")] {
            let port = pick_free_port_from(invalid).expect("fallback free port");
            assert!(port > 0, "expected valid port for {invalid:?}");
        }
    }

    #[test]
    fn resolves_node_bin_with_env_and_bundled_priority() {
        let temp_root =
            std::env::temp_dir().join(format!("ocean-tauri-node-test-{}", std::process::id()));
        let node_dir = temp_root.join("node");
        std::fs::create_dir_all(&node_dir).unwrap();
        let bin_name = if cfg!(windows) { "node.exe" } else { "node" };
        let bundled_node = node_dir.join(bin_name);
        std::fs::write(&bundled_node, b"").unwrap();

        assert_eq!(
            resolve_node_bin_from(Some(&temp_root), Some("C:\\custom\\node.exe")),
            PathBuf::from("C:\\custom\\node.exe")
        );
        assert_eq!(
            resolve_node_bin_from(Some(&temp_root), Some("   ")),
            bundled_node
        );
        assert_eq!(resolve_node_bin_from(Some(&temp_root), None), bundled_node);

        let _ = std::fs::remove_dir_all(&temp_root);
        assert_eq!(
            resolve_node_bin_from(Some(&temp_root), None),
            PathBuf::from("node")
        );
        assert_eq!(resolve_node_bin_from(None, None), PathBuf::from("node"));
    }
}
