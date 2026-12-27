# Security policy

## Reporting a vulnerability

Please report privately, not in a public issue. Use GitHub security advisories:
https://github.com/wifi-x-be/WE-Crawl (Security tab, "Report a vulnerability").

Include the input that triggers the problem and what you observed. We will answer and fix as quickly as we can.

## Supported versions

Only the latest release is supported.

## In scope

- Reaching private, loopback or link-local addresses through fetching, redirects, DNS tricks or the browser path (SSRF).
- Bypassing the browser guard or the robots.txt checks.
- Text that reaches the AI despite the prompt-injection shield (hidden text, invisible or direction-override characters).
- Hostile pages, feeds, sitemaps, PDFs or servers that freeze the process or use unbounded memory.
- Local HTTP API problems: bind address, Host/Origin checks, authentication, size limits.
- The public server (`wecrawl serve --public`): reaching anything but MCP on `/mcp`, a private address, or what another caller asked for; getting around its limits.
- Leaking secrets such as the API key, or writing files outside the intended folder.

## Out of scope

- Options the operator sets on purpose: `WECRAWL_ALLOW_PRIVATE`, `WECRAWL_IGNORE_ROBOTS`, a company proxy (the proxy is then the trust boundary).
- Signed-in sessions an agent uses on purpose through `use_profile`.
- Text that is visible to a human reader and is passed on as page content (it is reported, not removed).

## Recommendation

The HTTP API listens on 127.0.0.1 only, unless you start it with another `--host` or with `--public`. Run a public server on a machine that holds nothing else, never on your work computer. On a machine shared with other users, set `WECRAWL_API_KEY` so other local users cannot call it.
