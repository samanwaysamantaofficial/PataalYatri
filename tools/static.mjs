/* A tiny static file server for a finished dist/ folder, shared by
   serve.mjs (live preview) and preflight.mjs (the pre-push check). */
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";

export const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

async function send(res, file, status = 200) {
  const s = await stat(file).catch(() => null);
  if (!s || !s.isFile()) return false;
  res.writeHead(status, {
    "content-type": TYPES[extname(file).toLowerCase()] || "application/octet-stream",
    "content-length": s.size,
    "cache-control": "no-store"
  });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
  return true;
}

/* Serves dir at http://localhost:port; unknown paths get dir/404.html, as on GitHub Pages. */
export function serveDir(dir, port, onListen) {
  const server = createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      if (path.endsWith("/")) path += "index.html";
      const file = normalize(join(dir, path));
      if (!file.startsWith(dir + sep)) { res.writeHead(403); return res.end("Forbidden"); }
      if (await send(res, file)) return;
      if (await send(res, join(dir, "404.html"), 404)) return;
      res.writeHead(404); res.end("Not found");
    } catch {
      res.writeHead(400); res.end("Bad request");
    }
  });
  server.on("error", (err) => {
    console.error(err.code === "EADDRINUSE"
      ? `\nPort ${port} is already in use. Stop whatever is using it, or pick another: PORT=${port + 1}`
      : `\n${err.message}`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", onListen);
  return server;
}
