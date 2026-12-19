#!/bin/bash
set -e
pnpm install --frozen-lockfile
# Database changes require separate approval and reviewed SQL migrations.
# Drizzle push cannot preserve the Phase 2 domains, functions and triggers.
echo "Dependency setup complete. Database migration intentionally skipped."
