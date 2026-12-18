import { getStore } from "@netlify/blobs";
import { randomUUID } from "node:crypto";

const store = getStore("renplay-library");
const MAX_FILES = 12000;
const MAX_PROJECT_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_CHUNK_BYTES = 2 * 1024 * 1024;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

function cleanPath(value) {
  if (typeof value !== "string" || !value || value.length > 420) return null;
  const path = value.replaceAll("\\", "/").replace(/^\/+/, "");
  const parts = path.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return null;
  if (path.includes("\0")) return null;
  return path;
}

function fileToken(path) {
  return Buffer.from(path, "utf8").toString("base64url");
}

function mime(path) {
  const ext = path.split(".").pop().toLowerCase();
  const types = {
    html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
    mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
    json: "application/json", wasm: "application/wasm",
    data: "application/octet-stream", zip: "application/octet-stream",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
    gif: "image/gif", svg: "image/svg+xml", mp3: "audio/mpeg",
    ogg: "audio/ogg", wav: "audio/wav", mp4: "video/mp4",
    webm: "video/webm", ttf: "font/ttf", otf: "font/otf",
    woff: "font/woff", woff2: "font/woff2", txt: "text/plain; charset=utf-8"
  };
  return types[ext] || "application/octet-stream";
}

function requireUploadPassword(request) {
  const expected = process.env.UPLOAD_PASSWORD;
  if (!expected) return { ok: false, response: json({ error: "Uploads are not enabled yet. Set UPLOAD_PASSWORD in Netlify site environment variables, then redeploy." }, 503) };
  if (request.headers.get("x-upload-password") !== expected) {
    return { ok: false, response: json({ error: "Incorrect upload password." }, 401) };
  }
  return { ok: true };
}

async function readProject(id) {
  if (!/^[a-f0-9-]{20,40}$/i.test(id || "")) return null;
  const raw = await store.get("project/" + id + "/manifest.json", { type: "text" });
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export default async (request) => {
  const url = new URL(request.url);
  const pathname = url.pathname;

  try {
    if (pathname === "/api/init" && request.method === "POST") {
      const auth = requireUploadPassword(request);
      if (!auth.ok) return auth.response;
      const body = await request.json();
      const id = randomUUID();
      const project = {
        id,
        name: String(body.name || "Untitled game").slice(0, 100),
        createdAt: new Date().toISOString()
      };
      await store.set("project/" + id + "/pending.json", JSON.stringify(project));
      return json({ id });
    }

    if (pathname === "/api/chunk" && request.method === "POST") {
      const auth = requireUploadPassword(request);
      if (!auth.ok) return auth.response;
      const id = url.searchParams.get("id");
      const path = cleanPath(url.searchParams.get("path"));
      const part = Number(url.searchParams.get("part"));
      const body = await request.json();
      if (!id || !path || !Number.isInteger(part) || part < 0 || part > 2000 || typeof body.data !== "string") {
        return json({ error: "Invalid chunk request." }, 400);
      }
      const bytes = Buffer.from(body.data, "base64");
      if (!bytes.length || bytes.length > MAX_CHUNK_BYTES) return json({ error: "Chunk size is invalid." }, 413);
      const pending = await store.get("project/" + id + "/pending.json", { type: "text" });
      if (!pending) return json({ error: "Upload session not found." }, 404);
      const key = "project/" + id + "/file/" + fileToken(path) + "/chunk/" + part;
      await store.set(key, bytes);
      return json({ ok: true });
    }

    if (pathname === "/api/finalize" && request.method === "POST") {
      const auth = requireUploadPassword(request);
      if (!auth.ok) return auth.response;
      const body = await request.json();
      const id = body.id;
      const pendingText = await store.get("project/" + id + "/pending.json", { type: "text" });
      if (!pendingText || !Array.isArray(body.files) || body.files.length > MAX_FILES) {
        return json({ error: "Upload session or file list is invalid." }, 400);
      }
      let total = 0;
      const files = [];
      for (const item of body.files) {
        const path = cleanPath(item.path);
        const size = Number(item.size);
        const chunks = Number(item.chunks);
        if (!path || !Number.isSafeInteger(size) || size < 0 || !Number.isInteger(chunks) || chunks < 0 || chunks > 2001) {
          return json({ error: "Invalid file metadata." }, 400);
        }
        total += size;
        files.push({ path, size, chunks, type: mime(path) });
      }
      if (total > MAX_PROJECT_BYTES) return json({ error: "Project exceeds the 2 GB project limit." }, 413);

      const roots = new Set();
      for (const file of files) {
        if (file.path.endsWith("/index.html") || file.path === "index.html") {
          const root = file.path === "index.html" ? "" : file.path.slice(0, -"index.html".length);
          const siblings = files.filter(f => f.path.startsWith(root));
          if (siblings.some(f => /(^|\/)(game\.data|game\.zip|game\.js)$/i.test(f.path.slice(root.length)))) roots.add(root);
        }
      }
      if (!roots.size) {
        return json({ error: "This looks like a Ren'Py source folder, not a Web export. Build it with Ren'Py's Web (Beta) target and upload the generated web output." }, 422);
      }
      const entryRoot = [...roots].sort((a, b) => a.length - b.length)[0];
      const manifest = {
        id,
        name: JSON.parse(pendingText).name,
        createdAt: JSON.parse(pendingText).createdAt,
        entryRoot,
        files
      };
      await store.set("project/" + id + "/manifest.json", JSON.stringify(manifest));
      await store.delete("project/" + id + "/pending.json");
      return json({ ok: true, id, name: manifest.name, playUrl: "/play/" + id + "/index.html" });
    }

    if (pathname === "/api/manifest" && request.method === "GET") {
      const project = await readProject(url.searchParams.get("id"));
      if (!project) return json({ error: "Game not found." }, 404);
      return json({ id: project.id, name: project.name, entryRoot: project.entryRoot, files: project.files });
    }

    if (pathname === "/api/chunk-read" && request.method === "GET") {
      const id = url.searchParams.get("id");
      const path = cleanPath(url.searchParams.get("path"));
      const part = Number(url.searchParams.get("part"));
      const project = await readProject(id);
      if (!project || !path || !Number.isInteger(part) || part < 0) return new Response("Not found", { status: 404 });
      const file = project.files.find(item => item.path === path);
      if (!file || part >= file.chunks) return new Response("Not found", { status: 404 });
      const key = "project/" + id + "/file/" + fileToken(path) + "/chunk/" + part;
      const bytes = await store.get(key, { type: "arrayBuffer" });
      if (!bytes) return new Response("Missing game data", { status: 404 });
      return new Response(bytes, {
        headers: {
          "content-type": "application/octet-stream",
          "cache-control": "public, max-age=31536000, immutable",
          "content-length": String(bytes.byteLength)
        }
      });
    }

    if (pathname.startsWith("/play/") && request.method === "GET") {
      const parts = pathname.slice("/play/".length).split("/");
      const id = parts.shift();
      const requested = cleanPath(decodeURIComponent(parts.join("/")) || "index.html");
      const project = await readProject(id);
      if (!project || !requested) return new Response("Game not found", { status: 404 });
      const path = project.entryRoot + requested;
      const file = project.files.find(item => item.path === path);
      if (!file) return new Response("Game file not found", { status: 404 });
      if (file.chunks > 9) return new Response("Large files are streamed by the player service worker.", { status: 413 });
      const buffers = [];
      for (let i = 0; i < file.chunks; i++) {
        const bytes = await store.get("project/" + id + "/file/" + fileToken(path) + "/chunk/" + i, { type: "arrayBuffer" });
        if (!bytes) return new Response("Missing game data", { status: 404 });
        buffers.push(new Uint8Array(bytes));
      }
      const all = Buffer.concat(buffers.map(b => Buffer.from(b)));
      return new Response(all, {
        headers: {
          "content-type": file.type,
          "content-length": String(all.length),
          "cache-control": "public, max-age=3600",
          "cross-origin-resource-policy": "same-origin"
        }
      });
    }

    return json({ error: "Not found." }, 404);
  } catch (error) {
    console.error("REN//PLAY API error:", error);
    return json({ error: "Server error. Check the Netlify function logs." }, 500);
  }
};

export const config = { path: ["/api/*", "/play/*"] };
