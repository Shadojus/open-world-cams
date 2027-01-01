# Security

## Reporting

Use **Security → Report a vulnerability** on GitHub if the button is shown, otherwise the contact on <https://shadojus.com>. Please do not open a public issue for a vulnerability. To have a camera removed, follow [Takedown / Opt-Out](README.md#takedown--opt-out) in the README.

## What this software does and does not do

- No runtime dependencies, no install scripts, no telemetry.
- By default the library, CLI, MCP server and Python client read only the bundled data. They go online in two cases: live mode (`--live` or `live`) asks official camera APIs, and a health check asks the operator's own URL, which must pass `isApprovedMediaUrl`.
- No camera image is stored or passed on. The MCP server has no tool that writes files or runs commands.
- The REST server is read-only (`GET`/`HEAD`), has no accounts or secrets, and listens on `127.0.0.1` unless you pass `--host`.
- OpenStreetMap entries in the world catalogue link to third-party sites that are not checked. Treat those links as untrusted.

## Running the REST server publicly

Put it behind a reverse proxy with TLS and its own limits, under an account without other rights. The built-in rate limit counts the address of the direct connection, so behind a proxy all visitors share one limit.

## Packages

Nothing is published on npm or PyPI at the moment. Install from this repository only.
