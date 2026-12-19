/* Offline only: no PostgreSQL connections, provider requests or credentials. */
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../../..");
const esbuild = require(path.join(root, "artifacts/api-server/node_modules/esbuild"));
const outdir = path.join(root, "generated-artifacts/monthly-tests");
const source = path.join(root, "artifacts/cfo-reporting");
const mocks = path.join(source, "lib/financial/fixtures/monthly-server-mocks.ts");
const entries = [
  "lib/financial/monthly.test.ts", "lib/financial/monthly-server.test.ts",
  "lib/financial/worker/worker.test.ts", "lib/financial/qbo-live-shapes.test.ts", "lib/workspace-navigation.test.ts",
];
fs.mkdirSync(outdir, { recursive: true });
esbuild.build({
  entryPoints: entries.map(p => path.join(source, p)), outdir, outbase: source,
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", outExtension: { ".js": ".cjs" },
  plugins: [{
    name: "offline-boundaries",
    setup(build) {
      build.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "test-empty" }));
      build.onLoad({ filter: /.*/, namespace: "test-empty" }, () => ({ contents: "", loader: "js" }));
      build.onResolve({ filter: /^(?:@workspace\/db|@clerk\/nextjs\/server|\.\.\/tenant|\.\/service|\.\.\/qbo\/(?:token-store|oauth))$/ }, args => {
        if (args.importer.endsWith("/monthly-server.ts")) return { path: mocks };
      });
    },
  }],
}).then(() => {
  const result = spawnSync(process.execPath, ["--require", path.join(__dirname, "offline-network-guard.cjs"), "--test",
    ...entries.map(p => path.join(outdir, p.replace(/\.ts$/, ".cjs")))],
    { cwd: root, encoding: "utf8", env: { ...process.env, DATABASE_URL: "", QBO_CLIENT_ID: "", QBO_CLIENT_SECRET: "" } });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  fs.writeFileSync(path.join(outdir, "results.tap"), output);
  process.stdout.write(output);
  process.exit(result.status ?? 1);
}).catch(error => { console.error(error); process.exit(1); });
