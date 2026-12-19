// Only the three dependency-free (no database/provider) existing suites.
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const esbuild = require("../../../artifacts/api-server/node_modules/esbuild");
const root = path.resolve(__dirname, "../../..");
const output = path.join(root, "generated-artifacts/phase-2a-drizzle");
async function run() {
  fs.mkdirSync(output, { recursive: true });
  const entries = [
    "lib/financial/qbo-live-shapes.test.ts",
    "lib/workspace-navigation.test.ts",
    "lib/reporting-company-selection.test.ts",
  ];
  for (const [i, entry] of entries.entries()) {
    const file = path.join(output, `existing-regression-${i}.cjs`);
    await esbuild.build({
      entryPoints: [path.join(root, "artifacts/cfo-reporting", entry)],
      outfile: file, bundle: true, platform: "node", format: "cjs",
      tsconfig: path.join(root, "artifacts/cfo-reporting/tsconfig.json"),
      jsx: "automatic",
      loader: { ".css": "empty" },
      plugins: [{
        name: "reject-database-and-provider-access",
        setup(build) {
          // Pure parser modules use Next's compile-time server marker.
          // Stub only that marker, not authentication, storage, or services.
          build.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "test-marker" }));
          build.onLoad({ filter: /.*/, namespace: "test-marker" }, () => ({ contents: "", loader: "js" }));
          build.onResolve({ filter: /^(@workspace\/db(?:\/.*)?|pg|postgres|@clerk\/.*)$/ }, args => {
            throw new Error(`Offline suite must not import ${args.path}`);
          });
        },
      }],
      banner: { js: "globalThis.fetch = () => { throw new Error('Network requests forbidden in offline regressions'); };" },
    });
    // Child gets neither DATABASE_URL, PG*, Clerk nor QBO configuration.
    const child = spawnSync(process.execPath, ["--test", file], {
      env: { PATH: process.env.PATH, NODE_ENV: "test", TZ: "UTC" },
      encoding: "utf8", timeout: 60000,
    });
    fs.writeFileSync(path.join(output, `existing-regression-${i}.log`), child.stdout + child.stderr);
    console.log(entry); process.stdout.write(child.stdout); process.stderr.write(child.stderr);
    if (child.error || child.status !== 0) throw child.error || new Error(`Suite failed: ${entry}`);
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
