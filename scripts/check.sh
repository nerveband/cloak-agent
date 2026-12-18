#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "[check] 1/2 Go CLI unit tests"
go test ./cmd/...

if [ -d "$ROOT/daemon/node_modules" ]; then
    echo "[check] 2/2 daemon unit tests"
    (cd "$ROOT/daemon" && npm test -- --project unit)
else
    echo "[check] 2/2 daemon/node_modules not installed, skipping daemon unit tests"
fi
