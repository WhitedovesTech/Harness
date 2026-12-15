import { ControlTarget } from "@ocean/contracts/control";
import * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import type { Auth } from "./Auth.ts";
import type { Mail } from "./Mail.ts";
import type { Releases } from "./Releases.ts";

const groups = [
  ["", [["/admin/overview", "Overview"]]],
  [
    "Accounts",
    [
      ["/admin/users", "Users"],
      ["/admin/sign-ins", "Sign-ins"],
      ["/admin/devices", "Devices"],
    ],
  ],
  ["Distribution", [["/admin/releases", "Releases"]]],
  [
    "Operations",
    [
      ["/admin/settings", "Settings"],
      ["/admin/outbox", "Email outbox"],
      ["/admin/logs", "Sign-in audit"],
    ],
  ],
] as const;
const tabs = groups.flatMap<readonly [string, string]>(([, links]) => links);

const escape = (value: string | number) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const date = (time: number | null) =>
  time === null
    ? "–"
    : DateTime.formatIso(DateTime.makeUnsafe(time)).slice(0, 16).replace("T", " ");
const fileSize = (bytes: number) => {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1024 / 1024).toFixed(1) + " MiB";
};
const hidden = (name: string, value: string) =>
  `<input type="hidden" name="${name}" value="${escape(value)}">`;

function document(content: string, title: string, isLogin = false) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Ocean Control</title>
<link rel="stylesheet" href="/admin/admin.css"></head>
<body${isLogin ? ' class="login"' : ""}>${content}</body></html>`;
}

export function login(message?: string) {
  return document(
    `<main class="login-card">
    <div class="brand">Ocean Control</div>
    <h1>Admin sign in</h1>
    ${message ? `<p role="alert" class="alert">${escape(message)}</p>` : ""}
    <form method="post" action="/admin/login" class="fields">
      <label>Email<input name="email" type="email" maxlength="254" autocomplete="username" required autofocus></label>
      <label>Password<input name="password" type="password" maxlength="256" autocomplete="current-password" required></label>
      <button class="primary" type="submit">Sign in</button>
    </form></main>`,
    "Admin sign in",
    true,
  );
}

export function panel(
  path: string,
  admin: { email: string; csrf: string },
  body: string,
  message?: string,
) {
  const title = tabs.find(([href]) => href === path)?.[1] ?? "Administration";
  return document(
    `<div class="shell">
    <aside class="sidebar">
      <a class="brand" href="/admin/overview">Ocean Control</a>
      <nav aria-label="Administration">
        ${groups.map(([group, links]) => `<div class="nav-group">${group ? `<div class="nav-label">${group}</div>` : ""}${links.map(([href, label]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</div>`).join("")}
      </nav>
    </aside>
    <main class="workspace"><div class="topbar"><span>${escape(admin.email)}</span><form method="post" action="/admin/logout">${hidden("csrf", admin.csrf)}<button>Sign out</button></form></div><header><h1>${title}</h1></header>
      ${message ? `<p class="alert" role="alert">${escape(message)}</p>` : ""}
      ${body}
    </main>
  </div>`,
    title,
  );
}

function table(headings: readonly string[], rows: readonly string[], empty: string) {
  if (!rows.length) return `<p class="card empty">${empty}</p>`;
  return `<div class="table-wrap"><table><thead><tr>
    ${headings.map((heading) => `<th scope="col">${heading}</th>`).join("")}
    </tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function pages(page: number, hasNext: boolean) {
  if (!page && !hasNext) return "";
  return `<nav class="pagination" aria-label="Pagination">
    ${page ? `<a href="?page=${page - 1}">Previous</a>` : ""}
    <span>Page ${page + 1}</span>
    ${hasNext ? `<a href="?page=${page + 1}">Next</a>` : ""}
  </nav>`;
}

export function users(
  data: Effect.Success<ReturnType<Auth["Service"]["users"]>>,
  csrf: string,
  page: number,
  confirmation: string | null,
) {
  const rows = data.accounts.map((account) => {
    const command = account.disabled ? "enable" : "disable";
    return `<tr>
      <td><strong>${escape(account.email)}</strong><br><small>${escape(account.id)}</small></td>
      <td><span class="badge ${account.verified_at !== null && !account.disabled ? "active" : ""}">
        ${account.disabled ? "Disabled" : account.verified_at === null ? "Pending verification" : "Verified"}
      </span>${account.disabled ? `<br><small>${account.verified_at === null ? "Unverified" : "Verified"}</small>` : ""}</td>
      <td>${date(account.created_at)}</td><td>${date(account.last_login)}</td>
      <td>${
        account.devices.length
          ? `<details><summary>${account.devices.length} device${account.devices.length === 1 ? "" : "s"}</summary>
        <ul class="devices">${account.devices
          .map(
            (device) => `<li>
          <strong>${escape(device.platform)} · ${escape(device.os)}</strong><br>
          ${escape(device.app_version)} · ${date(device.last_seen)} UTC<br>
          <small>${escape(device.device_id)}</small>
        </li>`,
          )
          .join("")}</ul></details>`
          : "–"
      }</td>
      <td><div class="actions">
        <form method="post" action="/admin/users">${hidden("csrf", csrf)}${hidden("id", account.id)}
        <button name="action" value="${command}">${account.disabled ? "Enable" : "Disable"}</button></form>
        <a class="danger" href="?page=${page}&amp;delete=${account.id}">Delete</a>
      </div></td>
      </tr>`;
  });
  const selected = data.accounts.find((account) => account.id === confirmation);
  const confirm = selected
    ? `<section class="card">
    <h2>Delete ${escape(selected.email)}?</h2>
    <p>This permanently removes the account, its sessions, devices, and synced Vault.</p>
    <form method="post" action="/admin/users" class="actions">
      ${hidden("csrf", csrf)}${hidden("id", selected.id)}
      <button class="danger" name="action" value="delete">Delete account</button>
      <a href="?page=${page}">Cancel</a>
    </form></section>`
    : "";
  return (
    confirm +
    table(
      ["Account", "Status", "Created (UTC)", "Last sign-in (UTC)", "Devices", "Actions"],
      rows,
      "No user accounts yet.",
    ) +
    pages(page, data.hasNext)
  );
}

export function signIns(log: Effect.Success<ReturnType<Auth["Service"]["signIns"]>>, page: number) {
  return (
    table(
      ["Time (UTC)", "Email", "Account type", "IP address", "Result"],
      log.slice(0, 50).map(
        (entry) => `<tr><td>${date(entry.at)}</td><td>${escape(entry.email)}</td>
      <td>${escape(entry.kind)}</td><td>${escape(entry.ip)}</td><td>${escape(entry.outcome)}</td></tr>`,
      ),
      "No sign-in attempts yet.",
    ) + pages(page, log.length > 50)
  );
}

export function devices(
  data: Effect.Success<ReturnType<Auth["Service"]["adminDevices"]>>,
  page: number,
) {
  return (
    table(
      ["Account", "Device", "Platform", "OS", "App version", "Last seen (UTC)", "Last IP"],
      data.devices.map(
        (device) => `<tr><td><strong>${escape(device.email)}</strong>${
          device.disabled
            ? ' <span class="badge">Disabled</span>'
            : device.verified
              ? ""
              : ' <span class="badge">Pending verification</span>'
        }</td><td><strong>${escape(device.deviceId)}</strong>${
          device.stale ? '<br><span class="badge">Not seen for 90+ days</span>' : ""
        }</td><td>${escape(device.platform)}</td><td>${escape(device.os)}</td>
      <td>${escape(device.appVersion)}</td><td>${date(device.lastSeen)}</td>
      <td>${escape(device.lastIp ?? "Unknown")}</td></tr>`,
      ),
      "No devices have reported yet. A device appears here after a signed-in client sends a heartbeat.",
    ) + pages(page, data.hasNext)
  );
}

export function logs(log: Effect.Success<ReturnType<Auth["Service"]["signIns"]>>, page: number) {
  return (
    `<section class="card"><h2>No application logs are stored</h2>
    <p>Control does not store application or server logs in its database, so there are no log
    files to show here. Server errors are written to the process log where Control runs.</p>
    <p>The table below is the sign-in audit feed Control does record: successful, denied,
    locked, and verified sign-in attempts. It is also shown on
    <a href="/admin/sign-ins">Sign-ins</a>. Control retains the 10,000 most recent audit
    records.</p></section>` + signIns(log, page)
  );
}

export function releases(
  rows: Effect.Success<ReturnType<Releases["Service"]["list"]>>,
  csrf: string,
  page: number,
) {
  const form = `<section class="card"><h2>Upload a release</h2>
    <form id="release-upload" method="post" action="/admin/releases/upload" class="fields">
      ${hidden("csrf", csrf)}
      <div class="grid">
        <label>Target<select name="target">${ControlTarget.literals.map((target) => `<option>${target}</option>`).join("")}</select></label>
        <label>Version<input name="version" placeholder="1.2.3" maxlength="128" required></label>
        <label>Signed installer<input name="installer" type="file" required></label>
        <label>Signature file<input name="signature" type="file" accept=".sig" required></label>
      </div>
      <label>Release notes<textarea name="notes" rows="3" maxlength="2000"></textarea></label>
      <div class="actions"><button type="submit" class="primary" disabled>Upload release</button><span role="status" id="upload-status"></span></div>
    </form><script src="/admin/upload.js" defer></script>
    <noscript>Enable JavaScript to upload installers.</noscript>
    </section>`;
  return (
    form +
    table(
      ["Release", "Target", "Uploaded (UTC)", "Status", "Actions"],
      rows.slice(0, 50).map((release) => {
        // A withdrawn row's file is deleted, so it offers no action at all.
        const withdrawn = release.withdrawn_at !== null;
        const status = release.latest
          ? "Latest"
          : withdrawn
            ? "Withdrawn"
            : release.published_at
              ? "Published"
              : "Draft";
        const setLatest =
          release.latest || withdrawn
            ? ""
            : `<form method="post" action="/admin/releases/publish">
        ${hidden("csrf", csrf)}${hidden("id", release.id)}<button>Set latest</button></form>`;
        const withdraw =
          release.published_at === null || withdrawn
            ? ""
            : `<form method="post" action="/admin/releases/withdraw">
        ${hidden("csrf", csrf)}${hidden("id", release.id)}<button>Withdraw</button></form>`;
        return `<tr><td><strong>${escape(release.version)}</strong>
      <br><small>${escape(release.filename)} · ${fileSize(release.size)}</small></td>
      <td>${escape(release.target)}</td><td>${date(release.created_at)}</td>
      <td><span class="badge ${release.latest ? "active" : ""}">${status}</span></td>
      <td><div class="actions">${setLatest}${withdraw}</div></td></tr>`;
      }),
      "No installers uploaded yet.",
    ) +
    pages(page, rows.length > 50)
  );
}

export function settings(keySet: boolean, mailStatus: string, csrf: string, saved: boolean) {
  return `<section class="card"><h2>Gemini Live</h2>
    <p>Authenticated Ocean clients receive this key for transcription.</p>
    <p role="status" class="badge ${keySet ? "active" : ""}">${saved ? "Settings saved · " : ""}${keySet ? "Key configured" : "No key configured"}</p>
    <form method="post" action="/admin/settings" class="fields">
      ${hidden("csrf", csrf)}<label>Gemini Live API key
      <input type="password" name="key" autocomplete="off" required maxlength="512"></label>
      <div class="actions"><button class="primary" name="action" value="save">Save key</button>
      ${keySet ? '<button class="danger" name="action" value="clear" formnovalidate>Clear key</button>' : ""}</div>
    </form></section>
    <section class="card"><h2>Email delivery</h2><p>${escape(mailStatus)}</p></section>`;
}

export function outbox(messages: ReturnType<Mail["Service"]["outbox"]>) {
  return table(
    ["Recipient", "Purpose", "Code", "Expires (UTC)", "Challenge ID"],
    messages.map(
      (entry) => `<tr><td>${escape(entry.email)}</td>
      <td>${entry.purpose === "signup" ? "Verification" : "Password reset"}</td>
      <td><code>${escape(entry.code)}</code></td><td>${date(entry.expiresAt)}</td>
      <td><small>${escape(entry.id)}</small></td></tr>`,
    ),
    "No pending development email.",
  );
}

export function overview(
  users: Effect.Success<ReturnType<Auth["Service"]["users"]>>,
  signIns: Effect.Success<ReturnType<Auth["Service"]["signIns"]>>,
  releases: Effect.Success<ReturnType<Releases["Service"]["list"]>>,
  messages: ReturnType<Mail["Service"]["outbox"]>,
) {
  const latest = releases.find((release) => release.latest);
  return `<div class="stats">
    <section class="card"><h2>Users</h2><strong>${users.hasNext ? "50+" : users.accounts.length}</strong><p>Accounts</p></section>
    <section class="card"><h2>Recent sign-ins</h2><strong>${signIns.length > 50 ? "50+" : signIns.length}</strong><p>Recent attempts</p></section>
    <section class="card"><h2>Latest release</h2><strong>${latest ? escape(latest.version) : "None"}</strong><p>${latest ? escape(latest.target) : "No latest release in recent uploads"}</p></section>
    <section class="card"><h2>Pending emails</h2><strong>${messages.length}</strong><p>Development outbox</p></section>
  </div><h2>Recent activity</h2>${
    signIns.length
      ? table(
          ["Time (UTC)", "Email", "Result"],
          signIns
            .slice(0, 5)
            .map(
              (entry) =>
                `<tr><td>${date(entry.at)}</td><td>${escape(entry.email)}</td><td>${escape(entry.outcome)}</td></tr>`,
            ),
          "",
        )
      : '<p class="card empty">No recent sign-in activity.</p>'
  }`;
}
