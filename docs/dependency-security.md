# Brace-pattern denial-of-service mitigation

Verified on 2026-10-03. **Mitigated application paths, not a clean dependency audit. No deployment performed.**

## Upstream recheck on 2026-10-09

The live GitHub advisory still lists `<=3.0.3` as affected and
`first_patched_version: null`. Registry metadata still reports the same latest
versions in the table below; `pnpm why -r braces` confirms the same two consumers.
No supported upgrade is available, so dependency remediation remains blocked.
No dependencies, lockfile, overrides, warning suppression, application behavior,
or deployment were changed.

`node scripts/check-glob-mitigation.mjs` passes for both consumers. The fresh
dependency audit reports **one critical, two high, and one moderate** finding:

- Critical: `proxy-addr@2.0.7`, GHSA-jqcg-44mw-7w3h; scanner reports a fix in
  `2.0.8`.
- High: `braces@3.0.3`, GHSA-vfj7-8cjw-p6xm; no supported patch.
- High: `source-map-js@1.2.1`, GHSA-68fv-2mgg-jv7q; scanner reports a fix in
  `1.2.2`.
- Moderate: `postcss-selector-parser@6.0.10`, GHSA-rj75-hqrm-r3gf; scanner
  reports a fix in `7.1.6`, requiring a major-version compatibility assessment.

The additional findings require separate remediation; the historical scan
results below are not the current audit status. Builds, typechecking, workflow
restarts, and route checks were not repeated because no dependency or application
code changed. Repeat the full upgrade verification listed below when a supported
`braces` fix becomes available.

## Advisory and supported upgrade assessment

[GHSA-vfj7-8cjw-p6xm / CVE-2026-93687](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
is a high-severity stack-exhaustion denial of service when deeply nested,
attacker-controlled brace patterns reach the recursive `braces` AST walkers.
The reviewed advisory lists affected versions `<=3.0.3` and **no patched version**.
Registry metadata (`pnpm view <package> version dependencies`) confirms:

| Package | Latest and resolved version | Relevant dependency |
| --- | --- | --- |
| `braces` | 3.0.3 | Vulnerable; no published patch |
| `micromatch` | 4.0.8 | `braces ^3.0.3` |
| `http-proxy-middleware` | 4.2.0 | `micromatch ^4.0.8` |
| `fast-glob` | 3.3.3 | `micromatch ^4.0.8` |

`pnpm why -r braces` confirms exactly two workspace paths:

- Production API: `@workspace/api-server → http-proxy-middleware → micromatch → braces`.
- Development/build sandbox: `@workspace/mockup-sandbox → fast-glob → micromatch → braces`.

Both direct parents already use their latest published releases. No dependency,
lockfile, override, audit-ignore, or package-firewall change was made. Substituting
another pattern engine under the `braces` name is not a supported API-compatible
fix. Replacing the managed Clerk HTTP proxy solely to remove an unreachable
matcher would introduce unnecessary authentication/transport risk.

## Reachability and narrow mitigation

### Managed Clerk proxy

`artifacts/api-server/src/middlewares/clerkProxyMiddleware.ts` is mounted at the
literal `/api/__clerk` prefix by Express, before body parsers. Request URLs are
data, not patterns. The previous omitted `pathFilter` already defaulted to a
literal `/`, not a request-derived glob.

An explicit function `pathFilter: () => true` now selects the library's custom
predicate branch, bypassing micromatch entirely. Express continues to enforce
the mount boundary, including rejecting `/api/__clerk-other`. The fixed target,
production-only gate, key-presence gate, path rewrite, proxy headers, and response
handling remain unchanged. No environment variable, query parameter, request
body, company setting, or QBO input supplies a glob filter.

### Sandbox mockup discovery

`artifacts/mockup-sandbox/mockupPreviewPlugin.ts` uses only the literal pattern
`src/components/mockups/**/*.tsx` and literal underscore exclusion patterns.
Its root is Vite's local project root, passed separately as `cwd`, not appended
to a pattern. HTTP 404 paths can trigger a rescan but never become scan patterns;
filesystem watcher paths likewise only trigger a rescan.

`braceExpansion: false` now disables fast-glob's brace-expansion stage and sets
its downstream `nobrace` option. The vulnerable `braces` walkers are not needed
for these patterns. Ordinary globstar matching, nested TSX discovery, literal
brace filenames, and underscore exclusions still work. The plugin is a local
development/build tool, not a QBO or financial runtime endpoint.

## Verification

- `node scripts/check-glob-mitigation.mjs`: passes. Uses the real dependency
  implementations in isolated bundles, a synthetic local Clerk upstream, and
  fake credentials; it never reads real secret values or calls Clerk/QBO.
  - Replaces micromatch in the proxy test with a throwing sentinel. Successful
    real HTTP responses prove it was not called, including a deeply nested brace
    URL.
  - Checks raw POST bytes, stripped prefix/query preservation, forwarded proxy
    headers, multiple cookies, chunked binary responses/content length, HEAD,
    204, 304, redirects, Express mount boundaries, and development bypass.
  - Replaces `braces` in the sandbox test with a throwing sentinel and checks
    actual mockup discovery, nested files, exclusions, and literal brace names.
- `pnpm run typecheck`: passes across shared libraries, artifacts, and scripts.
- Production builds pass:
  - `pnpm --filter @workspace/api-server run build`
  - `PORT=8081 BASE_PATH=/__mockup pnpm --filter @workspace/mockup-sandbox run build`
  - `PORT=24180 BASE_PATH=/ pnpm --filter @workspace/cfo-reporting run build`
  - A plain root build without service environment fails because the sandbox
    requires `PORT` and `BASE_PATH`; use the per-service commands above.
- All three managed workflows restarted and started cleanly.
- Development-domain routing assertions pass: `/api/healthz` returns 200 JSON;
  `/api/qbo/status`, `/api/companies/route-probe/accounts`, and
  `/api/companies/route-probe/financials` return unauthenticated 401 JSON from
  Next.js; `/__mockup/` and `/` return 200 HTML. The landing-page screenshot
  renders normally. These checks do not create users or modify accounting data.
- Repeated dependency scan: **one high**, zero critical/moderate/low findings,
  still the same `braces@3.0.3` advisory. Static-code and privacy-dataflow scans
  complete with zero findings.

## Remaining exposure and future changes

The vulnerable package remains installed and bundled in the production API's
dependency chain; mitigation does **not** patch `braces` globally. The current
two consumers cannot send untrusted patterns to its walkers. A future
request-derived glob filter, enabling sandbox brace expansion, or new consumer
could reintroduce reachability. Preserve the fixed-pattern/predicate constraints
and rerun the sentinel regression when changing either consumer or upgrading
their dependencies.

Do not suppress the advisory or describe the dependency audit as clean. Recheck
the advisory and parent releases when a supported patch becomes available,
upgrade only a compatible published path, confirm resolved versions, and repeat
the audit, builds, proxy regression, and artifact routing checks. Publication
remains a separate, explicit decision; this change does not alter a live app.