const form = document.querySelector("#release-upload");
const button = form.querySelector('button[type="submit"]');
const status = document.querySelector("#upload-status");
button.disabled = false;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const file = data.get("installer");
  const sig = data.get("signature");
  if (!file.size || file.size > 512 * 1024 * 1024 || !sig.size || sig.size > 2_048) {
    status.textContent = "Choose an installer up to 512 MiB and a Tauri .sig file.";
    return;
  }
  button.disabled = true;
  status.textContent = "Uploading…";
  try {
    const metadata = JSON.stringify({
      target: data.get("target"),
      version: data.get("version"),
      notes: data.get("notes"),
      filename: file.name,
      signature: (await sig.text()).trim(),
    });
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(metadata)));
    const response = await fetch(form.action, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-control-csrf": data.get("csrf"),
        "x-control-release": encoded,
      },
      body: file,
    });
    if (!response.ok) {
      const { error } = await response.json();
      status.textContent =
        error === "conflict"
          ? "This target already has that version."
          : error === "unauthorized"
            ? "Your session expired. Sign in and upload again."
            : "Upload failed. Check the version, installer filename, and signature.";
      return;
    }
    location.assign("/admin/releases");
  } catch {
    status.textContent = "Upload failed. Try again after checking the connection.";
  } finally {
    button.disabled = false;
  }
});
