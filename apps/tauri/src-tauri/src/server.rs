use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use url::Url;

const MAX_LOG_LINES: usize = 80;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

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

/// Return true if `url` belongs to Tauri's splash origin or the local Ocean server.
pub fn is_local_app_url(url: &Url, server_port: u16) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            if host.eq_ignore_ascii_case("tauri.localhost") {
                return true;
            }
            let is_loopback = host == "127.0.0.1"
                || host.eq_ignore_ascii_case("localhost")
                || host == "::1"
                || host == "[::1]";
            is_loopback && url.port_or_known_default() == Some(server_port)
        }
        _ => false,
    }
}

/// Resolve `apps/server/dist/bin.mjs` from env override, bundled resources, or workspace.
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
    if let Ok(raw) = std::env::var("OCEAN_PORT") {
        if let Ok(port) = raw.trim().parse::<u16>() {
            if port > 0 {
                return Ok(port);
            }
        }
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|err| format!("Failed to allocate local port: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("Failed to read local port: {err}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn push_log(logs: &Arc<Mutex<VecDeque<String>>>, line: String) {
    if let Ok(mut guard) = logs.lock() {
        if guard.len() >= MAX_LOG_LINES {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

pub struct ManagedServer {
    child: Child,
    pub port: u16,
    pub app_url: String,
    logs: Arc<Mutex<VecDeque<String>>>,
}

impl ManagedServer {
    pub fn start(resource_dir: Option<&Path>) -> Result<Self, String> {
        let entry = resolve_server_entry(resource_dir)?;
        let port = pick_free_port()?;
        let node_bin = std::env::var("OCEAN_NODE_BIN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "node".to_string());

        let mut cmd = Command::new(&node_bin);
        cmd.arg(&entry)
            .arg("serve")
            .arg("--port")
            .arg(port.to_string())
            .arg("--no-browser");

        if let Ok(base_dir) = std::env::var("OCEAN_HOME") {
            let trimmed = base_dir.trim();
            if !trimmed.is_empty() {
                cmd.arg("--base-dir").arg(trimmed);
            }
        }

        if let Some(home_dir) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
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

        cmd.env("OCEAN_NO_BROWSER", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Failed to spawn `{node_bin}` ({}): {err}", entry.display()))?;

        let logs = Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES)));
        let (tx, rx) = mpsc::channel::<String>();

        if let Some(stdout) = child.stdout.take() {
            let logs_out = Arc::clone(&logs);
            let tx_out = tx.clone();
            thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(pairing_url) = parse_pairing_url(&line) {
                        let _ = tx_out.send(pairing_url);
                    }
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

        let deadline = Instant::now() + STARTUP_TIMEOUT;
        let mut discovered_url: Option<String> = None;

        while Instant::now() < deadline {
            if let Ok(url) = rx.recv_timeout(Duration::from_millis(25)) {
                discovered_url = Some(url);
                break;
            }

            if let Ok(Some(status)) = child.try_wait() {
                let captured = Self::snapshot_logs(&logs);
                return Err(format!(
                    "Ocean server exited early with status {status}.\n{}",
                    captured.join("\n")
                ));
            }
        }

        let app_url = match discovered_url {
            Some(url) => url,
            None => {
                // Fallback: if TCP loopback is listening, open root URL directly
                if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    format!("http://127.0.0.1:{port}/")
                } else {
                    let captured = Self::snapshot_logs(&logs);
                    let _ = Self::kill_process(&mut child);
                    return Err(format!(
                        "Timed out waiting for Ocean server on port {port}.\n{}",
                        captured.join("\n")
                    ));
                }
            }
        };

        Ok(Self {
            child,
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
        let _ = Self::kill_process(&mut self.child);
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
    fn parses_pairing_url_from_stdout_line() {
        assert_eq!(
            parse_pairing_url("Pairing URL: http://127.0.0.1:14321/pair#token=ABC123"),
            Some("http://127.0.0.1:14321/pair#token=ABC123".to_string())
        );
        assert_eq!(parse_pairing_url("Connection string: http://127.0.0.1:14321"), None);
        assert_eq!(parse_pairing_url("Pairing URL: ftp://invalid"), None);
    }

    #[test]
    fn identifies_local_vs_external_urls() {
        let tauri_url = Url::parse("tauri://localhost/index.html").unwrap();
        let local_ip = Url::parse("http://127.0.0.1:14321/pair#token=xyz").unwrap();
        let local_host = Url::parse("http://localhost:14321/").unwrap();
        let wrong_port = Url::parse("http://127.0.0.1:9999/").unwrap();
        let external = Url::parse("https://auth.openai.com/oauth/authorize").unwrap();

        assert!(is_local_app_url(&tauri_url, 14321));
        assert!(is_local_app_url(&local_ip, 14321));
        assert!(is_local_app_url(&local_host, 14321));
        assert!(!is_local_app_url(&wrong_port, 14321));
        assert!(!is_local_app_url(&external, 14321));
    }

    #[test]
    fn picks_free_port() {
        let port = pick_free_port().expect("free port");
        assert!(port > 0);
    }
}

