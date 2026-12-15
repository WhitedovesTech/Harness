window.addEventListener("contextmenu", (event) => event.preventDefault());
const errorBox = document.getElementById("error-box");
const errorTitle = document.getElementById("error-title");
const errorLogs = document.getElementById("error-logs");
const retryBtn = document.getElementById("retry-btn");
let navigating = false;

function showError(message, logs) {
  errorTitle.textContent = message || "Could not start Ocean server";
  errorLogs.textContent = Array.isArray(logs) ? logs.join("\n") : String(logs || "");
  errorBox.classList.add("visible");
  void window.__TAURI_INTERNALS__?.invoke("show_main_window");
}

function enterApp(targetUrl) {
  if (navigating) return;
  navigating = true;
  window.location.replace(targetUrl);
}

let pollDelayMs = 100;
let pollTimer = null;

function handleStartupState(state) {
  if (navigating || !state) return false;
  if (state.error) {
    showError(state.error, state.logs || []);
    return true;
  }
  if (state.url) {
    enterApp(state.url);
    return true;
  }
  return false;
}

function schedulePoll() {
  if (navigating || pollTimer !== null) return;
  const delay = pollDelayMs;
  pollDelayMs = Math.min(pollDelayMs * 2, 1000);
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollStartupState();
  }, delay);
}

// The Rust side emits as soon as the server is ready; the backing-off
// poll below only covers an event fired before this page registered.
async function listenForStartupState() {
  const bridge = window.__TAURI_INTERNALS__;
  if (!bridge?.transformCallback || !bridge.invoke) return;
  const listen = (event) =>
    bridge.invoke("plugin:event|listen", {
      event,
      target: { kind: "Any" },
      handler: bridge.transformCallback((message) => handleStartupState(message.payload)),
    });
  try {
    await listen("startup-ready");
    await listen("startup-error");
  } catch {}
}

async function pollStartupState() {
  const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
  if (!invoke || navigating) return;
  try {
    const state = await invoke("get_startup_state");
    if (handleStartupState(state)) return;
  } catch {
    // Ignore transient IPC errors during initial window attach
  }
  schedulePoll();
}

retryBtn.addEventListener("click", async () => {
  const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
  if (!invoke) return;
  navigating = false;
  pollDelayMs = 100;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  errorBox.classList.remove("visible");
  try {
    await invoke("retry_start_server");
  } catch (err) {
    showError(String(err), []);
  }
  void pollStartupState();
});

void listenForStartupState();
void pollStartupState();
