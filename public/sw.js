const manifestCache = new Map();

self.addEventListener("install", event => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

async function getManifest(id) {
  if (!manifestCache.has(id)) {
    const response = await fetch("/api/manifest?id=" + encodeURIComponent(id), { cache: "no-store" });
    if (!response.ok) throw new Error("Game manifest unavailable");
    manifestCache.set(id, await response.json());
  }
  return manifestCache.get(id);
}

function streamChunks(id, path, count) {
  let part = 0;
  return new ReadableStream({
    async pull(controller) {
      if (part >= count) {
        controller.close();
        return;
      }
      const url = "/api/chunk-read?id=" + encodeURIComponent(id) +
        "&path=" + encodeURIComponent(path) + "&part=" + part;
      const response = await fetch(url);
      if (!response.ok) {
        controller.error(new Error("Game asset chunk could not be loaded."));
        return;
      }
      controller.enqueue(new Uint8Array(await response.arrayBuffer()));
      part++;
    }
  });
}

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith("/play/") || event.request.method !== "GET") return;
  event.respondWith((async () => {
    const parts = url.pathname.slice("/play/".length).split("/");
    const id = parts.shift();
    const requestedPath = decodeURIComponent(parts.join("/") || "index.html");
    try {
      const manifest = await getManifest(id);
      const path = manifest.entryRoot + requestedPath;
      const file = manifest.files.find(item => item.path === path);
      if (!file) return new Response("Game asset not found", { status: 404 });
      const headers = new Headers({
        "content-type": file.type,
        "content-length": String(file.size),
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin"
      });
      if (file.chunks <= 9) {
        const buffers = [];
        for (let part = 0; part < file.chunks; part++) {
          const response = await fetch("/api/chunk-read?id=" + encodeURIComponent(id) +
            "&path=" + encodeURIComponent(path) + "&part=" + part);
          if (!response.ok) return new Response("Game asset is incomplete", { status: 502 });
          buffers.push(await response.arrayBuffer());
        }
        return new Response(new Blob(buffers), { headers });
      }
      return new Response(streamChunks(id, path, file.chunks), { headers });
    } catch (error) {
      return new Response("Unable to load game: " + error.message, { status: 500 });
    }
  })());
});
