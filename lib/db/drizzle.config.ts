import { defineConfig } from "drizzle-kit";
import path from "path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// New financial domains/functions/triggers are explicit-SQL managed. Push can
// neither install nor preserve the full integrity contract.
if (process.argv.some(arg => arg === "push" || arg === "--push")) {
  throw new Error("Schema push is disabled. Review docs/phase-2a-drizzle-compatibility.md and use separately approved SQL migrations.");
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

// Also protects direct `drizzle-kit push`, not just the package script.
// Read-only check; never executes migrations or changes database objects.
const configDirectory = typeof __dirname !== "undefined"
  ? __dirname
  : path.dirname(fileURLToPath(import.meta.url));
execFileSync(process.execPath, [path.join(configDirectory, "./schema-push-guard.cjs")], {
  stdio: "inherit",
});

export default defineConfig({
  schema: path.join(configDirectory, "./src/schema/index.ts"),
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
