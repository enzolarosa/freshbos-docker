// Runs the production Worker build in workerd (Cloudflare's open-source Workers runtime), through
// Miniflare, with its data on disk. The app code is the same as on Cloudflare.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { Log, LogLevel, Miniflare } from "miniflare";

const APP_DIR = process.env.FRESHBOS_APP_DIR ?? "/app/worker";
const DATA_DIR = process.env.FRESHBOS_DATA_DIR ?? "/data";
const PORT = Number(process.env.PORT ?? 8080);
// Set to "true" only behind a reverse proxy that sets X-Forwarded-For and X-Forwarded-Proto.
const TRUST_PROXY = process.env.TRUST_PROXY === "true";

const worker = JSON.parse(readFileSync(path.join(APP_DIR, "worker.config.json"), "utf-8"));
const { manifest, assets, env, observability: _observability, ...config } = worker;

// Every .js file in the bundle is a module; the build's manifest only lists the other types.
const bundleDir = path.join(APP_DIR, "bundle");
const modules = {};
for (const file of readdirSync(bundleDir, { recursive: true })) {
  if (file.endsWith(".js"))
    modules[file] = { type: "esm", contents: readFileSync(path.join(bundleDir, file), "utf-8") };
}
for (const [file, { type }] of Object.entries(manifest.modules ?? {})) {
  const contents = readFileSync(path.join(bundleDir, file));
  modules[file] = {
    type,
    contents: type === "wasm" || type === "data" ? new Uint8Array(contents) : contents.toString(),
  };
}

// Miniflare only pretends to send email and has no Workers AI. Without the bindings the app says
// that these aren't available, instead of marking an invoice as sent.
const bindings = Object.fromEntries(
  Object.entries(env).filter(([, { type }]) => type !== "send-email" && type !== "ai"),
);
const names = readFileSync(path.join(APP_DIR, "vars.txt"), "utf-8").split("\n").filter(Boolean);
for (const name of names) {
  if (process.env[name]) bindings[name] = { type: "text", value: process.env[name] };
}

const assetsDir = path.join(APP_DIR, "assets");
const mf = new Miniflare({
  host: "127.0.0.1",
  port: 0,
  log: new Log(LogLevel.WARN),
  telemetry: { enabled: false },
  // Don't fetch sample request data (Request.cf) from Cloudflare; the app doesn't use it.
  cf: false,
  resourcePersistencePath: DATA_DIR,
  workers: [
    {
      config: {
        ...config,
        env: bindings,
        manifest: { mainModule: manifest.mainModule, modulesRoot: bundleDir, modules },
        assets: existsSync(assetsDir)
          ? { ...assets, directory: assetsDir, hasUserWorker: true }
          : undefined,
      },
    },
  ],
});
const upstream = await mf.ready;

const lastHop = (value) => value?.split(",").at(-1).trim();

const server = http.createServer((req, res) => {
  // Miniflare's own development endpoints.
  if (/^\/+cdn-cgi(\/|$)/i.test(req.url)) {
    res.writeHead(404).end();
    return;
  }
  const headers = { ...req.headers };
  const forwardedFor = TRUST_PROXY ? lastHop(headers["x-forwarded-for"]) : undefined;
  if (!TRUST_PROXY) delete headers["x-forwarded-proto"];
  for (const name of Object.keys(headers)) if (/^(cf|mf)-/.test(name)) delete headers[name];
  // The app rate-limits sign-ins by this header, which Cloudflare sets.
  headers["cf-connecting-ip"] = forwardedFor || req.socket.remoteAddress;

  const proxied = http.request(
    { host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers },
    (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    },
  );
  proxied.on("error", (error) => {
    // The browser cancelled the request.
    if (res.destroyed) return;
    console.error(`${req.method} request failed: ${error.message}`);
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end("Bad gateway");
  });
  res.on("close", () => proxied.destroy());
  req.pipe(proxied);
});
server.listen(PORT, () => console.log(`Freshbos is listening on port ${PORT}`));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, async () => {
    server.close();
    server.closeAllConnections();
    await mf.dispose();
    process.exit(0);
  });
}
