const CHUNK_SIZE = 2 * 1024 * 1024;
const zipInput = document.getElementById("zipInput");
const folderInput = document.getElementById("folderInput");
const dropzone = document.getElementById("dropzone");
const message = document.getElementById("message");
const progressWrap = document.getElementById("progressWrap");
const progress = document.getElementById("progress");
const passwordInput = document.getElementById("password");
const builderInput = document.getElementById("builderUrl");
const playerSection = document.getElementById("playerSection");
const frame = document.getElementById("gameFrame");

builderInput.value = localStorage.getItem("renplay-builder-url") || "";

function status(text, error = false) {
  message.textContent = text;
  message.style.color = error ? "#ff8c9e" : "var(--cyan)";
}
function progressTo(value) {
  progressWrap.classList.add("show");
  progress.style.width = Math.max(0, Math.min(100, value)) + "%";
}
function getPassword() {
  const password = passwordInput.value || sessionStorage.getItem("renplay-password") || "";
  if (!password) throw new Error("Enter the upload password first.");
  sessionStorage.setItem("renplay-password", password);
  return password;
}
function builderUrl() {
  const value = (builderInput.value || "").trim().replace(/\/+$/, "");
  if (!value) throw new Error("Set your Builder URL first. Deploy the builder service and paste its URL here.");
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("Builder URL is not a valid URL."); }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") throw new Error("Builder URL must use HTTPS.");
  return value;
}
document.getElementById("saveBuilder").addEventListener("click", () => {
  try {
    const value = builderUrl();
    localStorage.setItem("renplay-builder-url", value);
    status("Builder URL saved in this browser.");
  } catch (error) { status(error.message, true); }
});
function authHeaders() {
  return { "content-type": "application/json", "x-upload-password": getPassword() };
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
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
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
  status("Verifying browser export…");
  const result = await apiPost("/api/finalize", { id: session.id, files: manifest });
  progressTo(100);
  status("Game stored online. Launching player…");
  document.getElementById("gameName").textContent = result.name;
  playerSection.hidden = false;
  frame.src = result.playUrl;
  playerSection.scrollIntoView({ behavior: "smooth" });
  setTimeout(() => progressWrap.classList.remove("show"), 1200);
}
function safeName(path) {
  return path.split("/").filter(Boolean).pop() || "game";
}
function isWebExport(entries) {
  const names = entries.filter(item => !item.dir).map(item => item.name.replace(/^\.\//, ""));
  return names.some(name => /(^|\/)index\.html$/i.test(name)) &&
    names.some(name => /(^|\/)(game\.data|game\.zip|game\.js)$/i.test(name));
}
async function zipEntries(blob) {
  const archive = await JSZip.loadAsync(blob);
  return Object.values(archive.files).filter(item => !item.dir && !item.name.startsWith("__MACOSX/"));
}
async function builderRequest(path, options = {}) {
  const response = await fetch(builderUrl() + path, {
    ...options,
    headers: { ...(options.headers || {}), "x-build-password": getPassword() }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.detail || body.error || "Builder request failed.");
  return body;
}
async function convertZip(file) {
  status("Sending project to the Ren'Py Web builder…");
  progressTo(4);
  const form = new FormData();
  form.append("project", file, file.name || "renpy-project.zip");
  const created = await builderRequest("/convert", { method: "POST", body: form });
  if (!created.jobId) throw new Error("Builder did not return a build job ID.");
  let job;
  for (let attempt = 0; attempt < 600; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    job = await builderRequest("/jobs/" + encodeURIComponent(created.jobId));
    const percentage = Math.min(42, 6 + attempt * 0.06);
    progressTo(percentage);
    status(job.message || "Building Ren'Py Web export…");
    if (job.state === "complete") break;
    if (job.state === "failed") throw new Error(job.message || "Ren'Py build failed.");
  }
  if (!job || job.state !== "complete") throw new Error("Build is taking too long. Check the builder service logs.");
  status("Ren'Py build finished. Downloading Web export…");
  const response = await fetch(builderUrl() + "/jobs/" + encodeURIComponent(created.jobId) + "/download", {
    headers: { "x-build-password": getPassword() }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || "Could not download the built Web export.");
  }
  progressTo(48);
  return await response.blob();
}
async function uploadWebZip(blob, name) {
  if (typeof JSZip === "undefined") throw new Error("ZIP reader did not load. Reload the page and try again.");
  const entries = await zipEntries(blob);
  if (!isWebExport(entries)) throw new Error("The builder output is not a valid Ren'Py Web export (missing index.html or game payload).");
  const files = [];
  for (const entry of entries) {
    const bytes = await entry.async("uint8array");
    const output = new Blob([bytes]);
    output.name = safeName(entry.name);
    output.relativePath = entry.name;
    files.push(output);
  }
  await uploadFiles(name, files);
}
async function handleZip(file) {
  if (typeof JSZip === "undefined") throw new Error("ZIP reader did not load. Reload the page and try again.");
  status("Checking ZIP archive…");
  const entries = await zipEntries(file);
  if (isWebExport(entries)) {
    status("Existing Ren'Py Web export found. Skipping conversion…");
    await uploadWebZip(file, file.name.replace(/\.zip$/i, ""));
    return;
  }
  const built = await convertZip(file);
  await uploadWebZip(built, file.name.replace(/\.zip$/i, ""));
}
async function selectFiles(fileList) {
  const files = [...fileList].filter(file => !file.name.startsWith(".")).map(file => {
    file.relativePath = file.webkitRelativePath || file.name;
    return file;
  });
  if (!files.length) throw new Error("The selected folder is empty.");
  const hasWebIndex = files.some(file => /(^|\/)index\.html$/i.test(file.relativePath));
  const hasWebPayload = files.some(file => /(^|\/)(game\.data|game\.zip|game\.js)$/i.test(file.relativePath));
  const name = files[0].relativePath.split("/")[0] || "Ren'Py Game";
  if (hasWebIndex && hasWebPayload) {
    await uploadFiles(name, files);
    return;
  }
  if (typeof JSZip === "undefined") throw new Error("ZIP writer did not load. Reload the page and try again.");
  status("Packing project folder for the Ren'Py builder…");
  const archive = new JSZip();
  for (const file of files) archive.file(file.relativePath, file);
  const zipped = await archive.generateAsync({ type: "blob", compression: "STORE" }, meta => progressTo(Math.round(meta.percent * 0.18)));
  zipped.name = name + ".zip";
  const built = await convertZip(zipped);
  await uploadWebZip(built, name);
}
async function runUpload(task) {
  try { progressTo(1); await task(); }
  catch (error) { status(error.message, true); progressWrap.classList.remove("show"); }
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
    if (!navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  }).catch(() => status("The browser player needs Service Worker support. Use HTTPS.", true));
}
