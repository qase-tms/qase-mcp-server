# AGENTS.md

MCP server for the Qase API. This repository is public: write commits, PR text and code comments for outside readers. Keep Jira and Linear tasks out of all three (no keys such as `ABC-123`, no links to the trackers) and leave out the names of private Qase services. Describe the problem itself instead.

CONTRIBUTING.md describes an older layout (`src/operations/`). The layout below is current.

## Where things live

- Tools: `src/operations-v2/` — `read/` (`qase_get`, `qase_list`, `qase_project_context`), `write/` (one file per entity), `composites/` (`qase_ci_report`, `qase_regression_run`, `qase_triage_defect`), `qql/` (`qql_search`, `qql_help`, autocorrect and hints), `meta/` (`qase_discover_tools`, `qase_tool_help`).
- Registration: `toolRegistry.register` in `src/utils/registry.ts`. A tool has a short `description` (it must contain `Cost:`, with a length limit set by `src/operations-v2/descriptions.test.ts`) and a long `help`, which agents read through `qase_tool_help`.
- Agent-facing text outside the tools: `src/server-instructions.ts` (server instructions) and `src/utils/errors.ts` (the suggestion attached to each API error). A tool name in either file must be a registered one; removed names are listed in `src/utils/removed-tools.ts` and `docs/tools.md`.
- `src/version.ts` is generated from `package.json` by `prebuild`.

## Validation gotcha

The registry publishes each Zod schema as JSON Schema, but a handler receives the raw arguments. Only a handler that calls `safeParse` itself enforces the Zod rules; the others rely on the client honouring the published schema. Test a validation change through the handler and through the published schema (see the pattern checks in `src/smoke.test.ts`).

## Project codes

Qase matches a project code exactly. A new code is stored in upper case, with letters and digits only; renaming a code in Project Settings keeps the case as typed, so `PDcatch` is a real code. The rules live in `ProjectCodeSchema` (`src/utils/validation.ts`) for existing codes and `NewProjectCodeSchema` (`src/operations-v2/write/projects.ts`) for new ones. The format is also written into `src/operations-v2/qql/autocorrect.ts`, `src/operations-v2/qql/hints.ts` and `src/operations-v2/write/results-v2.ts`: change them together.

## Tests

- Jest also picks up the copies under `.claude/worktrees/`. Exclude them, and put the flag after the file paths, or it swallows them:
  `npx jest src/utils/validation.test.ts --testPathIgnorePatterns '/.claude/'`
- The pre-commit hook checks that the version matches in `package.json` and `server.json`, then runs lint-staged and the whole suite. The output is long (the registry logs every tool to stderr): send it to a file and read the `Tests:` line.
- To try a tool by hand: `npm run build`, then `npm run inspector`. Reconnect the Inspector after every build; it keeps running the old one.

## Changes and releases

- Conventional Commits. A user-visible fix or feature bumps the version in `package.json`, `package-lock.json` and both places in `server.json`, and names it in the subject: `fix: accept mixed-case project codes (4.2.1)`.
- Each release gets a Keep a Changelog entry in `CHANGELOG.md`.
- SonarCloud reviews each PR, including regex style (it wants `\w` over `[A-Za-z0-9_]`).
