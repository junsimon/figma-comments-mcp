# Contributing

Thanks for your interest in improving **figma-comments-mcp**! Contributions of all
sizes are welcome — bug reports, docs, and code.

## Development setup

```bash
git clone https://github.com/junsimon/figma-comments-mcp.git
cd figma-comments-mcp
npm install
cp .env.example .env   # then add your FIGMA_TOKEN
```

Node 20+ is required (see `.nvmrc`). Running the tests needs Node 20.19 or later,
because Vite (which Vitest runs on) needs it; the built server itself runs on any
Node 20+.

## Workflow

```bash
npm run typecheck   # tsc on src/ and test/ — must pass
npm test            # vitest, no network — must pass
npm run test:smoke  # builds dist/ and drives it over stdio — must pass
npm run dev         # run the server from source via tsx
npm run cli -- "<figma url>"   # run the CLI from source
```

Before opening a pull request, make sure `npm run typecheck`, `npm test` and
`npm run test:smoke` all pass. CI runs the same checks on Node 20, 22 and 24, and
a PR can't merge into `main` until they're green.

## Testing

People run this server by cloning `main`, so **every merge reaches users**. The
tests record what works today; a PR may change that behaviour, but only on purpose
and visibly in the diff.

| Layer | Where | Guards |
|---|---|---|
| Tool contract | `test/contract.test.ts` → `test/__snapshots__/tool-contract.json` | Tool names, input schemas and descriptions as MCP clients see them |
| Tool behaviour | `test/tools.read.test.ts`, `test/tools.write.test.ts` | Output text, enrichment, tree caching, errors, write safety |
| Figma client | `test/client.test.ts` | Request shape, error messages, 429 retry/backoff |
| Config | `test/config.test.ts` | Every environment variable and its default |
| Pure logic | `test/url`, `threads`, `enrich` | Parsing, threading, pin resolution |
| Built server | `scripts/smoke.mjs` | `dist/` starts over stdio, stdout stays protocol-only |

Tool tests run the real server behind a real MCP client (in-memory transport)
against a **fake Figma API** (`test/support/fakeFigma.ts`) that serves the fixtures
in `test/fixtures/figma.ts`, records every request, and throws on anything that
would reach the network. No token is needed.

**When a snapshot fails**, the PR changed something users see. If that's
intended, run `npm run test:update`, read the snapshot diff, and commit it with
the PR, so reviewers see exactly what changed. If it isn't intended, fix the code.

**What a PR must add:**

- A new tool or parameter → the contract snapshot updates, plus behaviour tests
  for the new path (add fixture data if needed).
- A change to a write tool → keep the write-safety tests passing: no request other
  than GET may leave the server unless `dry_run:false` is passed.
- A change to `FigmaClient` (retries, rate limits, new endpoints) → client tests
  with fake timers; never real waits.
- A bug fix → a test that fails before the fix.

**What counts as breaking** (needs a major version bump, or a minor one while
we're on 0.x, and a "Breaking" note in the release):
renaming or removing a tool or parameter, making a parameter required, changing a
default (above all `dry_run` or `FIGMA_ENABLE_WRITES`), renaming an environment
variable, or changing the `raw: true` JSON shape. Description and text-output
changes aren't breaking, but they change how Claude behaves, so call them out.

## Guidelines

- **Keep tool output compact.** The Figma node tree is large; tools should return
  enriched summaries, not raw API dumps (except behind a `raw`/`--json` flag).
- **Every change comes with tests.** See [Testing](#testing). Real Figma calls
  are checked by hand before a release, not in CI.
- **Never commit secrets.** `.env` is gitignored; keep it that way. Don't paste
  tokens into issues, PRs, or test fixtures.
- **Match the existing style.** TypeScript, ESM, explicit types on exported APIs,
  small single-purpose modules.

## Reporting bugs

Open an issue with the steps to reproduce, the tool/CLI command you ran, and the
output. **Redact your token and any private file contents.**

## Releasing (maintainers)

1. Make sure CI on `main` is green.
2. Check against real Figma: point a local build at a sandbox file with known
   comments, run `node dist/cli.js "<sandbox url>" --summary`, then try a few real
   prompts in Claude Code. Tests can't tell you whether a description change makes
   Claude use a tool differently. With writes on, post one reply with
   `dry_run:false` to the sandbox file only.
3. Bump the version in `package.json` (semver; the server reports this version
   to clients).
4. Tag and push: `git tag vX.Y.Z && git push --tags`.
5. Create a GitHub Release for the tag. List the changes users will notice, with
   breaking ones first under **Breaking**.
