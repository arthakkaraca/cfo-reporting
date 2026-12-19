// Run: node scripts/check-glob-mitigation.mjs
// Exercise real dependency paths with vulnerable pattern engines replaced by
// fail-fast sentinels. All upstream traffic and credentials are synthetic.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const apiRequire = createRequire(path.join(root, "artifacts/api-server/package.json"));
const { build } = apiRequire("esbuild");
const express = apiRequire("express");
const temp = await mkdtemp(path.join(tmpdir(), "glob-mitigation-"));
const servers = [];
const fakeSecret = "synthetic-proxy-regression-key";
const received = [];

async function listen(handler) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function bundle(entry, name, blockedModule, define = {}) {
  const outfile = path.join(temp, `${name}.mjs`);
  await build({
    entryPoints: [path.join(root, entry)],
    outfile,
    platform: "node",
    format: "esm",
    bundle: true,
    define,
    banner: { js: 'import { createRequire as cr } from "node:module"; const require = cr(import.meta.url);' },
    plugins: [{
      name: "block-vulnerable-pattern-engine",
      setup(b) {
        b.onResolve({ filter: new RegExp(`^${blockedModule}$`) }, () => ({
          path: blockedModule,
          namespace: "sentinel",
        }));
        b.onLoad({ filter: /.*/, namespace: "sentinel" }, () => ({
          contents: 'module.exports = function () { throw new Error("Vulnerable pattern engine reached"); };',
          loader: "js",
        }));
        if (name === "proxy") {
          b.onLoad({ filter: /clerkProxyMiddleware\.ts$/ }, async ({ path: file }) => ({
            // Keep the public production API fixed in app code. Redirect only
            // this isolated test bundle to our local fake Clerk upstream.
            contents: (await readFile(file, "utf8")).replace(
              '"https://frontend-api.clerk.dev"', JSON.stringify(upstream),
            ),
            loader: "ts",
          }));
        }
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

let upstream;
try {
  upstream = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({
      url: req.url,
      headers: req.headers,
      method: req.method,
      body: Buffer.concat(chunks),
    });
    if (req.url === "/no-content") {
      res.writeHead(204);
      res.end();
    } else if (req.url === "/not-modified") {
      res.writeHead(304, { etag: '"test"' });
      res.end();
    } else if (req.url === "/redirect") {
      res.writeHead(302, { location: "/next", "content-length": "0" });
      res.end();
    } else {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "set-cookie": ["first=one; HttpOnly", "second=two; HttpOnly"],
      });
      res.write(Buffer.from([0, 255, 123]));
      res.end(Buffer.from([1, 2, 3]));
    }
  });
  const proxy = await bundle(
    "artifacts/api-server/src/middlewares/clerkProxyMiddleware.ts",
    "proxy", "micromatch",
    {
      "process.env.NODE_ENV": '"production"',
      "process.env.CLERK_SECRET_KEY": JSON.stringify(fakeSecret),
    },
  );
  const app = express();
  app.use(proxy.CLERK_PROXY_PATH, proxy.clerkProxyMiddleware());
  app.use(express.json());
  app.use((_req, res) => res.status(404).end());
  const publicUrl = await listen(app);
  const rawBody = Buffer.from(' { "keep" : "raw bytes" }\n');
  const response = await fetch(`${publicUrl}/api/__clerk/v1/client?test=1`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-host": "reports.example.test, internal.example.test",
      "x-forwarded-proto": "https",
      "x-forwarded-for": "192.0.2.1, 192.0.2.2",
    },
    body: rawBody,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([0, 255, 123, 1, 2, 3]));
  assert.equal(response.headers.get("content-length"), "6");
  assert.equal(response.headers.getSetCookie().length, 2);
  assert.equal(received[0].url, "/v1/client?test=1");
  assert.deepEqual(received[0].body, rawBody);
  assert.equal(received[0].headers["clerk-secret-key"], fakeSecret);
  assert.equal(received[0].headers["clerk-proxy-url"], "https://reports.example.test/api/__clerk");
  assert.equal(received[0].headers["x-forwarded-for"], "192.0.2.1");

  for (const [route, status, method] of [
    ["no-content", 204, "GET"], ["not-modified", 304, "GET"],
    ["redirect", 302, "GET"], ["head", 200, "HEAD"],
  ]) {
    const r = await fetch(`${publicUrl}/api/__clerk/${route}`, { method, redirect: "manual" });
    assert.equal(r.status, status);
    assert.equal((await r.arrayBuffer()).byteLength, 0);
  }
  // A request URL is data, never a glob pattern, even with deep nesting.
  const hostilePath = "{".repeat(2000) + "x" + "}".repeat(2000);
  const hostile = await fetch(`${publicUrl}/api/__clerk/${hostilePath}`);
  assert.equal(hostile.status, 200);
  await hostile.arrayBuffer();
  const before = received.length;
  assert.equal((await fetch(`${publicUrl}/api/not-clerk`)).status, 404);
  assert.equal((await fetch(`${publicUrl}/api/__clerk-other`)).status, 404);
  assert.equal(received.length, before);
  const development = await bundle(
    "artifacts/api-server/src/middlewares/clerkProxyMiddleware.ts",
    "development", "micromatch",
    { "process.env.NODE_ENV": '"development"', "process.env.CLERK_SECRET_KEY": JSON.stringify(fakeSecret) },
  );
  let continued = false;
  development.clerkProxyMiddleware()({}, {}, () => { continued = true; });
  assert.equal(continued, true);
  console.log("PASS: production Clerk proxy avoids micromatch; raw bytes, headers, responses, mount boundaries, deep URLs, development bypass");

  const sandbox = await bundle(
    "artifacts/mockup-sandbox/mockupPreviewPlugin.ts", "sandbox", "braces",
  );
  const fixtureRoot = path.join(temp, "sandbox-fixture");
  for (const filename of [
    "Card.tsx", "nested/Panel.tsx", "_Private.tsx", "_internal/Hidden.tsx",
    "nested/_Hidden.tsx", "readme.txt", "{literal}/Braces.tsx",
  ]) {
    const file = path.join(fixtureRoot, "src/components/mockups", filename);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "export default function Example() { return null; }\n");
  }
  const plugin = sandbox.mockupPreviewPlugin();
  plugin.configResolved({ root: fixtureRoot });
  await plugin.buildStart();
  const generated = await readFile(path.join(fixtureRoot, "src/.generated/mockup-components.ts"), "utf8");
  for (const name of ["Card.tsx", "nested/Panel.tsx", "{literal}/Braces.tsx"]) {
    assert.ok(generated.includes(name), name);
  }
  for (const name of ["_Private", "_internal", "_Hidden", "readme"]) {
    assert.ok(!generated.includes(name), name);
  }
  console.log("PASS: sandbox discovery avoids braces; nested TSX discovery, underscore exclusions, literal brace filenames preserved");
} finally {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  }
  await rm(temp, { recursive: true, force: true });
}