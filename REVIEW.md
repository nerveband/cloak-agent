# Code Review Guide (cloak-agent)

## What Counts as a Failure (Blockers)
- Breaking cross-platform CLI compatibility (macOS, Linux, Windows) or release manifest contracts.
- Leaking browser session cookies, profiles, or license keys into logs, temp files, or git.
- Regressing unit tests in Go (`./cmd/...`) or daemon (`npm test -- --project unit`).
- Leaving orphaned browser/daemon processes on shutdown or timeout.

## Review Rules
- Cite exact `file:line` evidence for every finding.
- Skip checks already enforced by `scripts/check.sh` and CI.
- Cap Nits at 5 maximum.
