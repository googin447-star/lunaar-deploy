const CHUNK_SIZE = 2 * 1024 * 1024;
const zipInput = document.getElementById("zipInput");
const folderInput = document.getElementById("folderInput");
const dropzone = document.getElementById("dropzone");
const message = document.getElementById("message");
const progressWrap = document.getElementById("progressWrap");
const progress = document.getElementById("progress");
const passwordInput = document.getElementById("password");
const playerSection = document.getElementById("playerSection");
const frame = document.getElementById("gameFrame");

function status(text, error = false) {
  message.textContent = text;
  message.style.color = error ? "#ff8c9e" : "var(--cyan)";
}
function progressTo(value) {
  progressWrap.classList.add("show");
  progress.style.width = Math.max(0, Math.min(100, value)) + "%";
}
function authHeaders() {
  const password = passwordInput.value || sessionStorage.getItem("renplay-password") || "";
  if (!password) throw new Error("Enter the upload password first.");
  sessionStorage.setItem("renplay-password", password);
  return { "content-type": "application/json", "x-upload-password": password };
}
async function apiPost(path, body) {
  const response = await fetch(path, { method: "POST", headers: authHeaders(), body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Upload failed.");
  return result;
}
function toBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
async function uploadFiles(name, files) {
  if (!files.length) throw new Error("The selected project is empty.");
  if (files.length > 12000) throw new Error("This project contains too many files (12,000 maximum).");
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > 2 * 1024 * 1024 * 1024) throw new Error("The project exceeds the 2 GB limit.");
  status("Creating your online game library entry…");
  const session = await apiPost("/api/init", { name });
  const manifest = [];
  let completed = 0;
  for (const file of files) {
    const path = file.relativePath || file.name;
    const chunks = Math.ceil(file.size / CHUNK_SIZE);
    for (let part = 0; part < chunks; part++) {
      const bytes = new Uint8Array(await file.slice(part * CHUNK_SIZE, Math.min(file.size, (part + 1) * CHUNK_SIZE)).arrayBuffer());
      await apiPost("/api/chunk?id=" + encodeURIComponent(session.id) + "&path=" + encodeURIComponent(path) + "&part=" + part, { data: toBase64(bytes) });
      completed += bytes.byteLength;
      progressTo(total ? Math.round(completed / total * 94) : 94);
      status("Uploading " + path + " · " + Math.round(completed / Math.max(total, 1) * 100) + "%");
    }
    manifest.push({ path, size: file.size, chunks });
  }
  status("Verifying Ren'Py Web export…");
  const result = await apiPost("/api/finalize", { id: session.id, files: manifest });
  progressTo(100);
  status("Game stored online. Launching player…");
  document.getElementById("gameName").textContent = result.name;
  playerSection.hidden = false;
  frame.src = result.playUrl;
  playerSection.scrollIntoView({ behavior: "smooth" });
  setTimeout(() => progressWrap.classList.remove("show"), 1200);
}
function normalizeFiles(files) {
  return files.filter(file => !file.name.startsWith(".")).map(file => {
    const copy = file;
    copy.relativePath = file.webkitRelativePath || file.relativePath || file.name;
    return copy;
  });
}
async function handleZip(file) {
  if (typeof JSZip === "undefined") throw new Error("ZIP reader did not load. Reload the page and try again.");
  status("Reading ZIP archive in your browser…");
  const archive = await JSZip.loadAsync(file);
  const entries = Object.values(archive.files).filter(item => !item.dir && !item.name.startsWith("__MACOSX/"));
  const files = [];
  for (const entry of entries) {
    const bytes = await entry.async("uint8array");
    const blob = new Blob([bytes]);
    blob.name = entry.name.split("/").pop();
    blob.relativePath = entry.name;
    files.push(blob);
  }
  await uploadFiles(file.name.replace(/\.zip$/i, ""), files);
}
async function selectFiles(files) {
  const selected = normalizeFiles([...files]);
  if (!selected.length) return;
  const first = selected[0].relativePath.split("/")[0] || "Ren'Py Game";
  await uploadFiles(first, selected);
}
async function runUpload(task) {
  try {
    progressTo(1);
    await task();
  } catch (error) {
    status(error.message, true);
    progressWrap.classList.remove("show");
  }
}
zipInput.addEventListener("change", event => {
  const file = event.target.files[0];
  if (file) runUpload(() => handleZip(file));
});
folderInput.addEventListener("change", event => runUpload(() => selectFiles(event.target.files)));
dropzone.addEventListener("dragover", event => { event.preventDefault(); dropzone.style.borderColor = "var(--pink)"; });
dropzone.addEventListener("dragleave", () => { dropzone.style.borderColor = ""; });
dropzone.addEventListener("drop", event => {
  event.preventDefault();
  dropzone.style.borderColor = "";
  const file = event.dataTransfer.files[0];
  if (file && file.name.toLowerCase().endsWith(".zip")) runUpload(() => handleZip(file));
  else status("Use SELECT FOLDER for a project directory, or drop a ZIP archive.", true);
});
document.getElementById("fullscreen").addEventListener("click", () => {
  if (frame.requestFullscreen) frame.requestFullscreen();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").then(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
    }
  }).catch(() => status("The browser player needs Service Worker support. Use HTTPS.", true));
}
