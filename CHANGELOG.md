# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.4.0]

### Added

- Comments on test case reviews: `qase_review_comment_create`, `qase_review_comment_update` and `qase_review_comment_delete`. A comment is Markdown text with up to 10 attachments and is posted as the owner of the API token. Only an open review takes new comments. Only the author can edit a comment; the author or the workspace owner can delete it, and deletion asks for confirmation. A comment does not approve or decline a review: those actions are still UI-only.
- `qase_list` lists the comments of a review, newest first: `{entity: "review_comment", code, filters: {"review_id": 12}}`.

### Changed

- Uses `qase-api-client` 1.1.20, which adds the review comment endpoints.

### Security

- `axios` moves to 1.23.0 (GHSA-6746-99mh-37fc, an uncaught exception in fetch signal cleanup) and `hono` to 4.13.28 (GHSA-fchq-xxfc-3c5m, path confusion in the AWS Lambda adapters, which this server does not use) in the lockfile, which the Docker image is built from.

## [4.3.0]

### Added

- OpenTelemetry tracing for the Docker image. When `OTEL_TRACES_EXPORTER` is set (and `OTEL_SDK_DISABLED` is not `true`), the server exports traces over OTLP: one `tools/call <tool>` span per MCP call, plus spans for incoming HTTP and Express requests, outgoing Qase API calls (the trace context is sent on as `traceparent`) and Redis. Endpoint, protocol, sampler and service name come from the standard `OTEL_*` variables. `/health` and `/metrics` are not traced and no request headers are recorded.
- The image starts the server with `node --import ./build/instrumentation.js`. `npx`, `npm start` and the stdio transport are unchanged and send no telemetry.
- The tracing packages are optional peer dependencies, so the npm package does not install them (only `@opentelemetry/api`, which the MCP SDK already needs). See [docs/hosting.md](docs/hosting.md#tracing) to enable tracing from npm.

### Changed

- All transports shut down the same way on SIGTERM/SIGINT: close the HTTP server (or the stdio connection), flush pending traces, then exit 0, or 1 if it takes longer than 10 s. Open streams are cut after 3 s, and the traces are flushed even when closing fails. A container now stops at once instead of waiting 10 s to be killed.
- Update the MCP SDK packages to 2.6.0 (`@modelcontextprotocol/node` 2.1.3).

## [4.2.1]

### Fixed

- A project code with lower-case letters, such as `PDcatch`, is accepted by every tool and sent to Qase unchanged. Qase allows these codes and matches them exactly, but `qase_result_record`, `qase_ci_report`, `qase_case_bulk_create`, `qase_external_issue_link` and the `projects_codes` of `qase_custom_field_create` / `qase_custom_field_update` refused them with "Project code must contain only uppercase letters, numbers, or underscores". No spelling of the code worked, so results could not be recorded in these projects. Every tool also advertised the upper-case-only pattern in its input schema, which a client that validates arguments could enforce.
- The `qql_search` hint for a case code typed as a query (`PDcatch-5`) keeps the code's case instead of upper-casing it.
- `qql_search` quotes an unquoted mixed-case or lower-case project code as it already quoted an upper-case one: `project = PDcatch` is sent as `project = "PDcatch"`, keeping its case. It used to be sent unquoted, and QQL refused the query.
- `qase_project_create` refuses an underscore in a new code before it calls Qase, which refuses it with "Project code can contain only latin alphabet symbols". Its help offered `SMOKE_01` as a valid code. The help now also says that Qase saves a new code in upper case (`Rel24` becomes `REL24`). Other tools still accept an underscore, so no existing code is locked out.

## [4.2.0]

### Added

- `qase_case_create`, `qase_case_update` and `qase_case_bulk_create` take `is_muted`, a boolean that mutes or unmutes the case. `"true"`/`"false"`, `"yes"`/`"no"` and `1`/`0` are read as the boolean.
- `qql_search` finds muted cases with `isMuted = true` and sorts them first with `ORDER BY isMuted DESC`. QQL records do not carry `isMuted`, so a sort does not show where the muted cases end. `qql_help` therefore leads with the filter (`examples.mutedCases`), with the sort after it (`examples.sortByMuted`).
- `qql_help` says that `ORDER BY` takes one field only. The API refuses a second field (`ORDER BY isMuted DESC, id DESC`) as an invalid query.

### Changed

- `qql_search` corrects field names in `ORDER BY` as it does in conditions, `SELECT` and `GROUP BY`: `ORDER BY created DESC` on a run is sent as `ORDER BY started DESC`.
- `qql_search` reads `is_muted` and `muted` on a case as `isMuted`, in conditions and in `ORDER BY`.
- Uses `qase-api-client` 1.1.19, which adds `is_muted` to test cases.

### Security

- New dev-dependency `overrides` clear the open Dependabot alerts on `glob` and `minimatch`. `glob` moves to ^14.0.9: GHSA-c6wh-w8c3-cv3g lets an absolute `ignore` pattern be bypassed, and GHSA-qxr8-q827-836c leaves `ignore` patterns without the brace-expansion limit. `minimatch` 7 and later moves to ^11.0.18: GHSA-c859-jr93-m5j4 makes `escape()` match more or less than its input, and GHSA-g3hv-75wg-m249 is a denial of service through glob-part amplification. Jest 30.5.2, the latest release, still requires `glob` ^13, which has no patched release, so an override is the only fix. `minimatch` 3 (eslint) is outside the affected ranges and stays. `semver` also moves to 6.3.2 and 7.8.6 in the lockfile (GHSA-rfgr-cjwv-66j6, ReDoS in range parsing). All of these reach the tree through jest, ts-jest and typescript-eslint only. Nothing in the published package changes.

## [4.1.2]

### Fixed

- `qase_get` reads `hash` as the record's `id`; a result read as `{entity: "result", hash: …}` was refused with "id is required".
- `qase_get` sends `include` as the API takes it: a list becomes a comma-separated string without spaces, and the issue link is spelled `external_issue` on a run and `external_issues` on a case, whichever the agent wrote. A value the API refuses is answered with the values that entity takes.
- `qase_tool_help` asked about a tool removed in 4.1.0 (`qase_api`, `qase_review_list`, a `*_upsert` tool) answers with the tool that replaces it instead of an error, and so does a call to one.
- `qql_search` reads `created` (or `createdAt`) as `started` on a run and as `ended` on a result, which have no `created` field, and says so in the response.
- `qql_search` keeps `limit` within 1–100, which the API requires, and says so in the response when it changes it, instead of passing the API's refusal back.
- `qql_search` hints: `steps` and `stepsType` on a case point to reading steps with `qase_get`; a suite id on a run points to searching results by suite; a suite id on a defect says it has none.
- `qql_search` no longer sends a result query refused as too complex to `qase_list`: QQL answers result queries again, and the hint is the same as for other entities.
- `qase_list` sends a run, result or defect `status` filter in lower case with underscores (`Failed` → `failed`, `In progress` → `in_progress`), the only form the API takes. A run or result status the API refuses is answered with the values it takes.
- `qase_result_record` and `qase_ci_report` read a `case_id` passed as a string, `"12"` or this project's case code `"DEMO-12"`, as the number.

## [4.1.1]

### Changed

- `qase_project_access_grant` asks the user for confirmation before each grant, like the deletes do, and does not grant access without it. A client that cannot show a confirmation prompt cannot grant access; grant it in the Qase UI instead.
- The `tool_call` log line lists the names of the call's `_meta` fields (`meta`) and, over HTTP, of the request headers beyond the usual ones (`hdr`), never their values. See [docs/hosting.md](docs/hosting.md#tool-call-log).

### Fixed

- The hosted server no longer answers `401 invalid_token` to an OAuth access token used in the same second it was issued, for example right after a refresh. Time claims are checked with 30 seconds of tolerance, which also covers clock drift between the authorization server and the MCP server. A rejected token now logs the failed check (error code and claim, never the token).

## [4.1.0]

### Removed

- `qase_api`, `qase_review_list` and the nine `*_upsert` tools, which stopped running in 4.0.0, leave the tool list. A call to one is refused as an unknown tool. [docs/tools.md](docs/tools.md#removed-tools) lists what replaces each; see [docs/migration.md](docs/migration.md#40x--410).
- Telemetry for them: the `removed` outcome, the `tool_removed` error kind and `qase_mcp_api_escape_total`.

## [4.0.2]

### Fixed

- `qase_result_record` records one result passed at the top level (`case_id`, `status`, … beside `code` and `run_id`) instead of refusing it for a missing `results` array; passing both forms is refused.
- Every tool that takes a project `code` also reads it from `project` or `project_code`, as `qase_get` and `qase_list` already did; a call without one is refused with "Project code is required" before reaching the API, instead of "Required parameter code was null or undefined".
- `qase_list` takes `include` as a one-element list (`["cases"]`), which was refused with "Allowed: cases".
- `qase_list` on runs takes `from_start_time` and `to_start_time` as a date, "YYYY-MM-DD HH:MM:SS" (UTC) or ISO 8601, converted to the unix seconds the API expects.
- `qql_search` turns `now("-Nh")` with hours that are not whole days into the UTC time they mean; QQL's `now()` takes only days, weeks and months.
- `qase_case_create` and `qase_case_bulk_create` name a required case custom field by its title when the API reports it only by id, and say how to pass it.
- `qql_search` answers an empty one-word `~` search with where else to look: the entity's other text fields not already searched (`description`, `preconditions`, `postconditions` on a case; `actual_result` on a defect), a shorter stem, and fewer conditions.
- The empty-phrase hint of 3.5.8 no longer fires on a query with two one-word `~` terms, where it read the text between them as a phrase.
- A rate-limited call (429) no longer reads "exceeded.. Please try again later.", says how long to wait when the API sends `Retry-After`, and advises reading pages one after another rather than in parallel.

## [4.0.1]

### Fixed

- `qase_result_record` and `qase_ci_report` are published with `destructiveHint: true`: in a project that updates cases from results, a recorded result overwrites its case's title, steps and fields. No server-side confirmation is added; clients that honour the hint may ask before the call.
- `qase_run_publicity` is published with `openWorldHint: true`: a public link opens the run report to anyone outside the workspace.
- `qase_run_delete` no longer suggests `qase_run_complete` as a way to stop a run accepting results; completing marks a run finished, and results recorded afterwards still land.

## [4.0.0]

### Removed

- `qase_api`, `qase_review_list` and the nine `*_upsert` tools (`case`, `suite`, `run`, `defect`, `plan`, `milestone`, `environment`, `shared_step`, `custom_field`), deprecated in 3.4.0, no longer run. They stay in the tool list for this release, titled "(removed)", read-only and without an argument schema; a call reaches no API, changes nothing and answers with an error carrying the call to make instead, built from its arguments (`qase_case_upsert` with an `id` → `qase_case_update`, without one → `qase_case_create`; `qase_api` → the dedicated tool for its route). They leave the tool list in the next release. See [docs/migration.md](docs/migration.md#3x--400).
- `qase_discover_tools` no longer returns removed tools, and `qase_tool_help` answers for one with its replacement only.

### Changed

- A call to a removed tool is counted as `outcome="removed"` and `kind="tool_removed"`, apart from tool errors, so the error rate does not move when an old prompt still names one; `qase_mcp_error_next_tool_total` shows whether the agent took the replacement next, and `qase_mcp_api_escape_total` keeps counting the `qase_api` routes still asked for.

## [3.5.8]

### Fixed

- `qql_search` with `~` and a phrase of several words that finds nothing says why and how to split it: `~` matches the value as one case-insensitive phrase, exactly as written, so `title ~ "login valid"` misses "User can login with valid credentials" while `title ~ "login" and title ~ "valid"` finds it. About one QQL query in nine found nothing, most of them `~` searches.
- `qql_search` renames a wrong field in the SELECT list and GROUP BY too (`SELECT (suite_id, COUNT(id)) … GROUP BY suite_id` → `suite`), as it already did in conditions.
- `qase_case_update`, `qase_case_create` and `qase_case_bulk_create` send `steps_type: "gherkin"` when every step has scenario text (`value`) and none an `action`: the API reads steps without a type as classic, even on a Gherkin case, and refused them with "Action field is required".
- `qase_get` and `qase_list` accept `type` for `entity` and `project_code` (or `project`) for `code`, the names agents used in about one failed `qase_get` in six; the real names win when both are given.
- `qase_tool_help` finds a tool whose name a client prefixed with its server name and a dash (`qase-mcp-qase_get`).
- A missing `entity` counts as `invalid_args` in `qase_mcp_tool_errors_total`, not `other`.
- The `qql` shape in the `tool_call` log keeps the word count of a value of several words (`"…×3"`), never the words, so phrase searches can be told from keywords.

## [3.5.7]

### Added

- The `tool_call` log line carries what is needed to read back how agents use the server, call by call: `trace`, a per-day caller pseudonym (derived from the token with the shared `QASE_MCP_REQUEST_STATE_KEY`; it changes every UTC day and cannot be turned back into the token); `args`, the argument names without values; `traceparent` when the client sends W3C trace context; and for `qql_search` the query with its values replaced and the number of records found.
- `qase_mcp_qql_queries_total` counts a query that matched nothing as `result="empty"`: a valid query with no results is often a wrong title or status value rather than a real zero.

## [3.5.6]

### Added

- `qase_mcp_qql_queries_total` and `qase_mcp_qql_duration_seconds`: every `qql_search` by where it was answered (QQL, or the suites or cases list the server read instead), entity, query shape (filter or aggregate) and how it ended, so the QQL queries that fail, are slow or get routed around show on the dashboard.
- `qase_mcp_error_next_tool_total`: after a failure, which tool the same caller called next and whether it worked — e.g. whether a refused QQL query is followed by `qase_list`.

### Fixed

- `qql_search` corrects, before sending, value forms QQL rejects (checked on a live workspace):
  - an ISO date-time (`"2026-11-01T00:00:00Z"`) → `"2026-11-01 00:00:00"`; one with a zone offset is left as written;
  - `now("-48h")` → `now("-2d")` when the hours are whole days;
  - an unquoted entity or project code (`entity = case`, `project = DEVX`) → quoted;
  - a quoted number on `id`, `runId` or `caseId` (`runId = "12"`) → unquoted.
- `qql_search` hints: the date-time example in the relative-date hint used a form QQL rejects; a field reported unknown because the query names no entity asks for `entity = "…"`; `SUM(id)` points to `COUNT(id)`.
- `qase_get` without `entity` lists the entities and names the keys it was given, instead of "Unknown entity type: undefined".

## [3.5.5]

### Fixed

- `qql_search` answers `entity = "case" and project = "X" and suiteId in (…)` — any spelling of the suite id (`suite_id`, `suite.id`, `suite = N`), one id or up to 30 — from the cases list by suite. QQL matches a suite by title, and a list of ids could be turned into titles only when every title was unique in the project, so these queries were refused (about 15 a day after 3.5.4).
- `qql_search` hints:
  - a result query QQL refuses as too complex points to `qase_list {entity: "result"}` with its run, case, status and end-time filters; the old hint (add a project, narrow the time range) did not help, and three retries in four failed again;
  - a case code sent as the query (`ASC-12`) points to `qase_get`.

## [3.5.4]

### Added

- `qase_list` lists cases linked to a tracker issue: `filters: {"external_issues_type": "jira-cloud", "external_issues_ids": ["PROJ-123"]}`. The type is one of the API's trackers (`jira-cloud`, `jira-server`, `github-app`, `linear`, …); one key may be passed as a string, and each filter is refused without the other.
- `qase_mcp_upstream_requests_total` has a `status` label: the exact code for 400, 401, 402, 403, 404, 409, 422 and 429, the class otherwise, so a permission refusal, a missing record and a rate limit show apart.

### Fixed

- `qase_get` on a record that is not there (about one call in seven, mostly cases read one by one from a list of ids):
  - the error names the entity, the id and the project, and says when it is the project that is missing;
  - the hint points to one `qql_search` with `id in (…)`, which returns only the records that exist, or to `qase_list` for entities QQL cannot search;
  - a case or run is no longer asked for a second time without `include` after a 404, which doubled the requests for every miss.
- "Project code is required" and "id is required" count as `invalid_args` in `qase_mcp_tool_errors_total`, not `other`.

## [3.5.3]

### Fixed

- `qase_result_record` and `qase_ci_report`: a result with only `case_id` takes the case's own title instead of being refused (about one call in eight failed on it after 3.5.0). One read per distinct case; a result with neither `title` nor `case_id` is still refused, and a title the agent passes always wins.
- Case enum fields (`priority`, `severity`, `type`, `layer`, `behavior`, `automation`, `status`) in `qase_case_create`, `qase_case_update`, `qase_case_bulk_create` and the review tools:
  - a label is matched however it is spelled — `not_set`, `not-set` and `NOT SET` all read as "Not set";
  - a JSON number is accepted as the numeric ID, as the descriptions say;
  - a value the workspace does not have is refused before the request, naming the field (`cases.3.behavior`) and the workspace's labels, instead of the API's bare "Allowed values: 1, 2, 3, 4".
- `qql_search` corrects more mistakes before sending:
  - SQL forms: `SELECT … WHERE …`, `SELECT … FROM case WHERE …`, a SELECT list without parentheses, and a trailing `LIMIT N` (moved into `limit`);
  - on a result, `run = N` / `case = N` → `runId` / `caseId`; everywhere `project.code` → `project`; `created_at` / `updated_at` → `created` / `updated`;
  - suite ids in square-bracket lists (`suiteId in [1, 2]`).
- `qql_search` answers `entity = "suite"` queries — project with title (`~` or `=`, OR-ed), id and parent conditions — from the suites list, since QQL has no suite entity.

### Added

- Metrics:
  - `qase_mcp_tool_errors_total{tool, kind}` — why a call failed, from a fixed list (`invalid_args`, `not_found`, `unauthorized`, `plan_forbidden`, `forbidden`, `rate_limited`, `api_4xx`, `api_5xx`, `network`, `confirmation_refused`, `qql_*`, `other`);
  - `qase_mcp_error_followups_total{tool, kind, result}` — whether the next call of the same tool by the same caller recovered or failed again (per pod, so a sample);
  - `qase_mcp_upstream_requests_total{method, route, status_class}` and `qase_mcp_upstream_duration_seconds_sum/count{route}` — every Qase API request;
  - `qase_mcp_tool_duration_seconds_bucket{tool, le}` — percentiles per tool;
  - `qase_mcp_qql_corrections_total{kind}`.

## [3.5.2]

### Fixed

- `qql_search` corrects mistakes whose meaning is unambiguous before sending the query, instead of letting the API reject it:
  - wrong field names: `run_id`/`run.id` → `runId` and `case_id` → `caseId` on a result, `suite_id`/`suiteId` → `suite` on a result, `case_id` → `id` on a case, `startTime`/`start_time` → `started` and `end_time` → `ended` on a run, `tag` → `tags` everywhere;
  - `tags ~ "x"` → `tags = "x"` (and `!~` → `!=`): tags match whole values only;
  - a suite id on a case (`suite = 70`, `suite_id = 70`, `suiteTree = 70`, `suite in (…)`) → the suite's title, when no other suite in the project has the same title. Otherwise the query is sent as written and the hint explains the fix.

  The response carries `corrected_query` and `corrections`, so the agent sees what ran and learns the right form.

- A rejected query is logged by its shape only (values replaced), so the remaining failures can be studied without logging user data.

## [3.5.1]

### Fixed

- `qase_api` reads the method in any case: `delete` is a DELETE and asks for confirmation like one, `get` is a GET. A method other than GET, POST, PUT, PATCH or DELETE is refused before any request is made.

## [3.5.0]

### Changed

- **Results are written through Qase API v2**, the way the Qase reporters send them. `qase_result_record` and `qase_ci_report` now take the reporter shape, which changes their input:
  - `title` is **required** for every result — the test's name. For an existing case pass its title (`qase_get`). **New behaviour:** in a project with "update test cases from results" turned on, the case now takes the title, steps and case fields sent with the result, as it does for the Qase reporters. Through v1 these tools sent only the case ID, so results never changed a case. Pass the case's own title and steps to leave it as it is.
  - `status` is a result status of the workspace: passed, failed, blocked, skipped, invalid, or one the workspace added. A title such as "Not ready" is sent as its slug `not_ready`; an unknown status is refused before anything is written, with the list of valid ones. It was a fixed list.
  - Steps carry their own `action` (plus `expected_result`, `input_data`, a status, comment, attachments and nested steps). The `position`-only step form is gone.
  - `case_id` is optional in `qase_ci_report` too: a result without it finds or creates a case by title when the project auto-creates cases from results, and `suite` gives its suite path. The run is opened on the cases the results name.
  - New: `fields` (case fields by name; custom fields by title, option slugs comma-separated), `params`, `param_groups`, `suite` and `id`. Every result gets an idempotency `id` unless one is passed. `custom_field` still takes values keyed by custom field ID; they are sent by title.
  - A self-hosted Qase without API v2 gets the same results through v1.
- **Custom fields are read through API v2** in `qase_get`, `qase_list` and `qase_project_context`. A field's options (`value`) come back as an array, with snake_case keys, instead of a JSON string.

- **`qase_list` takes `run_id` as a filter on results**, as an alias of `run`: it is the name of the field on a result, and agents reach for it.

### Unchanged

- `qase_result_update`, `qase_result_delete` and custom field create, update and delete stay on API v1, which has no v2 counterpart.

## [3.4.5]

### Fixed

- **API errors name the field they refused.** On a 400 the Qase API puts the field in `errorFields`, on a 422 in `errors`, and the top-level message alone ("Data is invalid.", "The selected field value is invalid") does not say which. Every tool's error now carries them, e.g. `Data is invalid. cases.0: The cases.0 must be an integer.`
- **`qase_list` result filters `from_end_time` / `to_end_time` take the usual date forms.** The API accepts only `YYYY-MM-DD HH:MM:SS` in UTC; a date, `YYYY-MM-DD HH:MM`, ISO 8601 with a zone and unix seconds are now converted, and anything else is refused with the format.
- **`qql_help` called without a topic returns the overview** instead of an error.
- **`qase_get` explains a missing argument.** Without `code` it shows a call with the code and points to `qase_list {entity: "project"}`; without `id` it says so instead of the client library's message.

## [3.4.4]

### Fixed

- **`qase_attachment_upload` on a remote server answers `file_path` clearly.** A remote server, the hosted connector included, cannot see the caller's files, so a path never pointed at the file the agent meant. It is now refused up front with a pointer to `file_base64`, in `files` and through the legacy `file` argument too. Over stdio `file_path` works as before.

## [3.4.3]

### Fixed

- **A rejected `qql_search` query says how to fix it.** The Qase API names the problem ("unavailable attribute: run_id") but not the fix, and about 6% of queries failed on guessed field names. The error now carries a hint: the right field (`runId`, `caseId`, `started`/`ended` on a run), that a case has no suite id field and how to list cases by suite with `qase_list`, that `suite` and `milestone` on a case take the title, the accepted values of a status, which units `now()` takes, that suites are not searchable with QQL, the GROUP BY rule for aggregates, and how to narrow a query that is too complex. An unknown field also lists the entity's fields.

## [3.4.2]

### Fixed

- **`qase_list` result filters `run` and `case_id` take numbers.** `filters: {run: 363}` was refused: the API takes a comma-separated string, and agents pass a number or an array just as often. A number, an array of ids or a string are all accepted now.
- **A refused filter value says what the filter takes**, e.g. `Expected: a run id, or several as an array or a comma-separated string`, instead of only echoing the value.
- **`qase_list` accepts the plural entity name** (`"suites"`, `"environments"`) as well as the singular.
- **`qase_tool_help` finds a tool named with a client prefix** such as `mcp__qase__qase_run_update`, as some clients show tool names.

## [3.4.1]

### Fixed

- **`qase_list` result filter `api` works.** `filters: {api: true}` was refused with "Data is invalid": the API takes `1` / `0` and rejects `true` / `false`. The boolean is now sent as the number.

### Added

- **`include` on `qase_list`** embeds related records where the list endpoint can: `"cases"` on run lists (one entry per result) and `"external_issues"` on case lists. The included field is kept alongside the compact field set. Reading run case lists was only possible through `qase_api`, which is deprecated.

## [3.4.0]

### Added

- **`qase_list`** — one page of any record type, newest first by default: cases, runs, results, defects, suites, milestones, plans, environments, shared steps, reviews and configurations in a project; projects, users, authors, attachments, custom fields, shared parameters and system fields in the workspace. Takes the filters each list endpoint supports (an unknown one is refused with the allowed list), returns a compact field set unless `fields` asks for more, pages with `next_offset`, and caps a page at about 50 KB. The API lists oldest first, so newest first costs one extra call to count.
- **Separate create and update tools for every upsert** — `qase_{case,suite,run,defect,plan,milestone,environment,shared_step,custom_field}_create` and `_update`. A create is annotated as non-destructive, so clients that ask before destructive calls no longer ask before adding a record. An update sends only the fields passed, refuses a misspelt field by name, treats `null` as not passed, and refuses a call with nothing to change. `qase_defect_update` changes fields and status in one call; `qase_custom_field_update` refuses `entity` and `type`, which cannot change.
- **Tools for what only `qase_api` could do:** `qase_result_update`, `qase_run_publicity`, `qase_project_access_grant` / `_revoke`, `qase_shared_parameter_create` / `_update` / `_delete` (the delete asks for confirmation) and `qase_configuration_group_create` / `qase_configuration_create`.

### Deprecated

- **`qase_api`, `qase_review_list` and the nine `*_upsert` tools.** They work as before, but the tool list marks them (`(deprecated)` in the title, `DEPRECATED — use …` in the description, `io.qase/deprecated` in `_meta`), search lists them last, `qase_tool_help` says so, and every answer ends with the call to make instead — for `qase_api`, the dedicated tool for the route it was called with. Timeline: in 4.0.0, 14 days after this release, they stop calling the API and answer only with that pointer; 14 days later they are removed. Descriptions, help, prompts and server instructions no longer point at them.

### Fixed

- **`qase_get` reads a shared parameter without a project code.** Shared parameters belong to the workspace and the endpoint takes only the ID, but the tool demanded `code` for them.
- **`qase_api` calls without a `method` are counted as GET.** The schema's default never reached the handler, so the `method` label of `qase_mcp_api_escape_total` was empty for them; the request itself was already a GET.
- **Changing only the title or only the steps of a shared step works.** The endpoint takes both together and refused either alone, which broke `qase_shared_step_upsert` without `steps`. The half left out is now read from the current shared step and sent back.

## [3.3.0]

### Changed

- **Annotations now say what each tool actually does.** Every tool declares its effect (read, create, update, upsert, delete) and its annotations are derived from it, instead of a preset picked by the verb in its name. The 9 upserts, `qase_review_update`, `qase_run_complete`, `qase_external_issue_link` and `qase_api` are now `destructiveHint: true`: they can overwrite existing data, for example a case's steps. Clients that read the hint, ChatGPT among them, may ask before these calls. A test lists every tool's effect so the hints cannot drift again.
- **The server's own confirmation no longer follows `destructiveHint`.** It is a separate per-tool setting and still applies to deletes only, so marking updates honestly does not make them prompt.
- **`qase_discover_tools` categories follow the declared effect.** `category: "delete"` lists deletions only, not every tool that can overwrite.

### Added

- **Deleting works in clients that cannot show a confirmation prompt.** Claude.ai and 2025-era clients over HTTP used to be refused outright. Now the first call returns what would be deleted and a `confirm_token`; the agent asks the user in the conversation and repeats the same call with the token. The token is bound to the caller, the tool and the exact arguments, and expires in 10 minutes. Deleting a project or a workspace custom field still requires a real prompt; so does `qase_api` `DELETE` on those paths.
- **Per-call telemetry.** `qase_mcp_tool_calls_total` gains `client` and `outcome` labels; new counters for call duration, response size, `qase_api` method and route template, and the entity `qase_get` read or the tool `qase_tool_help` explained. Each call writes one JSON log line (`"evt":"tool_call"`) with the same fields, replacing `[Server] Executing tool`. No user or workspace identifiers are recorded.
- **2025-era clients over HTTP are no longer all `unknown` in metrics.** They do not send their name, so the `client` label of `qase_mcp_requests_total` and `qase_mcp_tool_calls_total` now falls back to the product token of the request's User-Agent, prefixed `ua-` (`Cursor/1.7.2 (darwin arm64)` → `ua-cursor`). A name the client declared always wins. Header-derived names have their own cap of 20, past which they count as `other`. This is the traffic that decides when the 2025 era can be dropped: about half of hosted requests.
- **The User-Agent names the tool:** `qase-mcp/3.3.0 tool/qase_get`. The source and version before the space are unchanged.

### Fixed

- **`qase_project_context` no longer reports an unreadable project as an empty one.** A rejected token, a project the caller cannot see or a mistyped code came back as a successful context with zero suites, milestones and users, and that answer was cached for five minutes. The tool now fails with the API's reason, for example "Authentication failed" or "Project not found". When only one collection fails, the rest still arrive, the failed one is marked `failed: true` in `coverage` and named in the summary, and the result is not cached.

## [3.2.1]

### Fixed

- **`qase_discover_tools` answers a sentence, not only two or three exact words.** A query used to match only tools containing every one of its words, so a request phrased as a sentence ("tool help QQL search project context") found nothing, and the agent decided the tool did not exist. When no tool contains every word, the closest partial matches now come back, the most words first, at most eight. Queries that did match keep their result.
- **The server instructions cover clients that defer part of the tool list.** ChatGPT showed the model 27 of the 42 tools and kept the rest, `qql_search` and `qase_triage_defect` among them, behind its own tool search. The instructions now tell the agent to look a named tool up with that search before concluding it is unavailable.

## [3.2.0]

### Added

- **The hosted server can pass the OpenAI plugin directory's domain check.** With `OPENAI_APPS_CHALLENGE_TOKEN` set, `GET /.well-known/openai-apps-challenge` returns that token as plain text, which is how the directory confirms the server's domain. Without the variable the route does not exist.

### Changed

- **Every tool states `readOnlyHint`, `destructiveHint` and `openWorldHint` explicitly in `tools/list`.** Hints equal to the MCP defaults used to be left out to save bytes, so delete tools carried none of the three. The meaning for clients is unchanged, but the OpenAI plugin directory rejects tools that do not state them. `idempotentHint` is still left out when it equals the default. `tools/list` grows by about 2 KB.
- **`openWorldHint` is `false` for every tool except `qase_api`.** The tools act only inside the caller's Qase workspace, which the spec calls a closed domain. `qase_api` can reach any endpoint and stays `true`.

## [3.1.0]

### Added

- **Test case parameters in `qase_case_upsert`, `qase_case_bulk_create`, `qase_review_create` and `qase_review_update`.** The `parameters` field takes a single parameter `{title, values}`, a group `{items: [...]}` of at least two parameters whose values go together, or a shared parameter `{shared_id}`. Before this the field was missing from the tool schemas, so clients never sent it in a form the API accepts, and parameters could not be set or proposed in a review at all. The descriptions state that sending `parameters` replaces the case's whole list, `[]` clears it, and leaving it out keeps it, as verified against the API.
- Parameters copied from a case read (`{type: "single", item: {...}}`, or a shared parameter with its contents inlined) are rewritten into the shape the API writes, which it otherwise rejects with a bare "Data is invalid.".

### Fixed

- **A rejected review proposal no longer blames the project setting.** The API's "Data is invalid." answer to a malformed proposal got the hint to enable "Test case review" in the project settings, which sent people checking a setting that was already on.

## [3.0.7]

### Fixed

- **The hosted server's authorization-server metadata names the issuer exactly as the authorization server does.** `/.well-known/oauth-authorization-server` on `mcp.qase.io` advertised `https://auth.qase.io/` with a trailing slash, and the server's own `/authorize` error redirects carried the same value in `iss`. The authorization server's issuer has no slash, so once it starts returning `iss` in authorization responses (RFC 9207, needed for ChatGPT), clients that discovered it through this document would reject every sign-in as an issuer mismatch. Both now use the issuer unchanged.

## [3.0.6]

### Fixed

- **The registry listing shows the Qase icon.** The icon was sent to connected clients in `serverInfo` but missing from `server.json`, so the MCP Registry and the directories that read it showed no icon. Both now carry the same icon, with its size.

## [3.0.5]

### Fixed

- **The hosted server's `/register` relays the authorization server's rejection instead of a generic error.** When `auth.qase.io` refused a dynamic client registration (for example `invalid_redirect_uri`), clients registering through `mcp.qase.io/register` got `500 server_error` with "Client registration failed: 400". They now get the same `400` with the original `error` and `error_description` as clients that register with `auth.qase.io` directly ([#126](https://github.com/qase-tms/qase-mcp-server/issues/126)).

## [3.0.4]

### Fixed

- **`qql_help` with `topic: "examples"` returns the example queries.** The topic held query-builder functions, which JSON serialization drops, so it came back as an empty object. It now returns ready-made queries for recent failures, open blockers, flaky and not-automated cases, cases by author or milestone, and runs in progress.
- **`qase_regression_run` reports the real case count for a run built from a plan.** Qase expands `plan_id` into cases itself, so `cases_added` counted only explicit and suite cases and read 0 for every plan-based run. The tool now reads the created run back for the count; if that read fails, the run is still returned and the summary says the count could not be confirmed.
- **`qase_project_context` lists only the custom fields that apply to the project.** The API returns every custom field in the workspace, including fields scoped to other projects; those are now filtered out, and `coverage.custom_fields` counts the project's fields.

## [3.0.3]

### Changed

- **MCP SDK updated to 2.4.0** (`@modelcontextprotocol/server`, `server-legacy`, `client`, `core`; `@modelcontextprotocol/node` to 2.1.2). Nothing changes for clients: no tool uses `x-mcp-header`, and `outputSchema` is not sent on the wire, so none of the SDK's upgrade notes apply.

## [3.0.2]

### Fixed

- **A rejected OAuth token now tells the user to reconnect, not to check `QASE_API_TOKEN`.** When the hosted connector or an MCP gateway calls a tool with a per-request Bearer token that the Qase API rejects with 401 (the token expired or was revoked), the error and its suggestion now say to reconnect or re-authorize the Qase connector in the MCP client or gateway. A self-run server using `QASE_API_TOKEN` keeps the existing advice.

## [3.0.1]

### Changed

- **The hosted connector is open to every paid plan, not Enterprise only.** When a workspace on the Free plan calls a tool through `https://mcp.qase.io/mcp` or `https://mcp-eu.qase.io/mcp`, the plan refusal now tells the model the connector needs a paid plan, rather than claiming it is Enterprise-only — which after the rollout would send paying customers off to buy an upgrade they do not need. The README, the connect guide and the troubleshooting entry say the same. Running the server yourself with `QASE_API_TOKEN` still works on every plan, Free included.

## [3.0.0]

### Required deployment step

- **Set `QASE_MCP_REQUEST_STATE_KEY` before deploying more than one replica.** It is the HMAC key that signs a pending destructive-action confirmation, it must be at least 32 bytes, and it must be identical on every replica. There are no sessions any more, so the request that asks for confirmation and the request that carries the answer can land on different replicas; without a shared key the second replica cannot verify what the first one minted, and the deletion is refused. Nothing is ever deleted unconfirmed as a result — but destructive tools stop working until the key is set. A single replica needs nothing: one is generated at startup.

### Changed

- **The server speaks the 2026-07-28 revision of MCP, and still serves clients on 2025-11-25.** The endpoint is now built by the SDK's `createMcpHandler`, which is per-request by construction: a client that negotiates the new revision is served it, and a client that has not moved is served the old one through the handler's stateless legacy path. Byte-for-byte dumps of both handshakes, both tool lists, the prompt list and every error surface were taken against the previous release and compared: every tool's input schema, output schema and annotations are identical, and the only differences are two pieces of text this release rewrote on purpose.

- **Sessions are gone, and with them `mcp-session-id`.** The server no longer issues a session id, and `GET` and `DELETE` on the MCP endpoint — the two session operations of the old revision — answer `405`. `mcp-session-id` is still accepted as a request header, so a client that still sends one is not broken by a CORS preflight; it is simply ignored. `Access-Control-Allow-Methods` no longer advertises `DELETE` either, for the same reason: it was the session-end operation, and there is no session left to end.

- **Every tool is listed from the first request — nothing is hidden behind discovery any more.** Twenty-four tools used to stay out of the tool list until `qase_discover_tools` switched them on, to keep the list small; on a stateless connection there is no way to tell a client that its list changed, so the switched-on tool was callable server-side and absent client-side until the client happened to reconnect. With the list itself now a third smaller than the old core-only one, hiding no longer pays for the confusion it caused: the full catalogue is sent every time, the list never changes while the server runs, and `qase_discover_tools` stays as a search over it. The per-caller activation store, its Redis use and the `tools/list_changed` announcements went with it.

- **The integration marker is read per request on the Streamable HTTP transport.** It used to be captured once when a session opened and remembered for that session's lifetime. `X-Qase-Integration` and `?integration=` are now read on the request that carries them, and never attributed to the next one. The SSE transport keeps a long-lived stream and is unchanged: it still reads the marker when the stream opens and remembers it for that stream.

- **Destructive actions are confirmed through a multi-round-trip request.** The old flow called `elicitInput` and waited inside the call for an answer, which only a stateful connection can deliver. The handler now returns a request for input and reads the answer when the client retries. The state that travels through the client is HMAC-signed, bound to the caller and the method, and bound to the arguments it was shown for — so a confirmation for one deletion cannot be replayed against another. It expires after ten minutes, a human's pace rather than the protocol's minute. A client that drops the prompt rather than answering it is reported as a cancellation, not as a refusal — saying "declined by the user" about a prompt nobody was shown told testers they had refused deletions they were never asked about. A client that never declares it can show a prompt is refused by name before the request is sent, instead of failing with a protocol error from inside the SDK.

- **`tools/list` is marked uncacheable and `prompts/list` cacheable.** The tool list now depends on who is asking, so it is emitted as `private` with a zero lifetime. The prompt catalogue is the same for everyone and never changes while the server runs, so a shared cache may hold it for five minutes. Responses to 2025-era clients carry no cache metadata at all — that revision has no place to put it.

- **The handler is given an explicit request-body bound.** `createMcpHandler` and its Node adapter default to 4 MiB, which would have silently undone the 10 MB attachment limit 2.7.5 shipped. Both are now fed from the same `QASE_MCP_BODY_LIMIT_MB`-derived value `express.json()` already used, so the two caps cannot drift apart.

### Added

- **Two counters on `/metrics`:** `qase_mcp_tool_calls_total` by tool name, and `qase_mcp_requests_total` by protocol revision and client name.

- **`qase_mcp_requests_total` answers who is still on the old revision.** This release serves two protocol revisions at once, and the decision to stop serving the older one cannot be read out of the code — only out of traffic. On 2026-07-28 every request carries a `_meta` envelope naming the revision and identifying the client, so both labels come from the request itself; a 2025-era request carries no envelope and is counted as `protocol="legacy"`, with the client named only where an `initialize` established it (stdio, SSE) and `unknown` on a stateless HTTP leg — which is precisely the traffic a modern-only endpoint would refuse. The client label is normalised and capped at 20 distinct values per process, because it arrives from the wire and every distinct value would otherwise be a series nothing evicts.

### Removed

- **`QASE_MCP_SESSION_TTL_MINUTES`.** It tuned how long an idle HTTP session was kept in memory before eviction. There are no sessions left to evict (above), so it is read nowhere any more. An operator with it set in a deployment can drop it whenever convenient — leaving it in place is harmless, it is simply ignored.

- **`qase_discover_tools` no longer counts tools that were already visible.** It reported every match as activated, core tools included — so a search that turned nothing on could still answer `activated: 5`, inflate the activation counter, and announce `tools/list_changed` for a list that had not changed. It now records only the matches that were actually hidden from that caller, which is what the number was always meant to mean. `found` still reports everything that matched.

### Fixed

- **`qql_help` said that results have no run-ID field.** QQL has filtered results by `runId` since September 2026. The value is the run number from the run URL, so `/run/DEMO/dashboard/42` is `runId = 42`. The help told the model the opposite and sent it to `qase_api` with `filters[run]`, so it never wrote the direct query. The result entry now lists `runId` and says that run numbers restart in every project: without `project = "CODE"`, `runId = 42` matches run 42 of every project, and `GROUP BY runId` merges them into one group. The aggregation examples gain a per-run status breakdown.

- **`isManual` was missing from the result fields.** The entry lists it now, with the values it takes: `"Manual"` or `"Automated"` with `=` or `!=`. A boolean does not work there: `isManual = true` selects only the "to be automated" cases.

- **Tool descriptions are short, and the long documentation moved behind `qase_tool_help`.** Every byte of a tool's description is sent to the model on every request, and the forty-one descriptions had grown to 28 KB of traps, limits and field semantics — all of it read on every turn whether or not the tool was about to be called. Each description now says what the tool is for, when not to use it, and what it costs; the rest is kept word for word as the tool's `help`, served by the new `qase_tool_help` tool when an agent first reaches for it. The server instructions tell the agent to read it before a first call. Measured on a running server, the full tool list went from 79,628 to 66,285 bytes.

### Breaking

- **A 2025-era client on a stateless HTTP connection can no longer confirm a deletion, and so cannot delete.** Confirmation on that revision needs the capabilities a client declares during `initialize`, and a stateless request never sent one. Such a call is refused with an explanation naming the reason and the two ways out: use a client that negotiates 2026-07-28, or delete in the Qase UI. This affects the HTTP transports only. Over stdio and SSE the connection is long-lived and the client's capabilities are known, so a 2025-era client confirms there exactly as before — but a **stdio** client that itself negotiates 2026-07-28 does not: it gets the same input-required result an HTTP client gets and must retry the call carrying the answer, rather than the old single round-trip push.

## [2.7.5]

### Fixed

- **Attachment uploads over HTTP were capped at about 75kb of file.** `qase_attachment_upload` carries file content as base64 inside the request body — on a network transport that is the only option, since the server cannot see the caller's filesystem — but `express.json()` ran with its 100kb default on both HTTP transports. Anything larger was refused with `413` no matter what the tool's description promised, including the multi-file form added in 2.7.4. The cap is now 10 MB, which fits roughly 7 MB of file after base64, and is tunable with `QASE_MCP_BODY_LIMIT_MB`. Qase's own limits (20 files, 32 MB each) are reachable over stdio with `file_path`, where no body carries the bytes; the tool now says so rather than advertising a number the transport cannot deliver.

- **An oversized body answered with an HTML stack trace.** Body parsing happens before the auth guard, so any caller who could reach the port — with no token — got back an express error page carrying a `PayloadTooLargeError` stack and absolute `node_modules` paths. It now returns a JSON-RPC error (`-32600` on HTTP 413), the same treatment unparsable JSON already had.

### Changed

- **The MCP SDK packages moved to their current releases** — `server` and `server-legacy` to 2.2.0, `node` to 2.1.0, `client` and `core` to 2.2.0. Nothing changes on the wire: dumps of the protocol and OAuth surfaces taken before and after are byte-identical.

## [2.7.4]

### Added

- **`qase_attachment_upload` uploads several files in one request.** A new `files` argument takes one entry per file — each with its own `filename` and either `file_base64` or `file_path` — and sends them as a single `multipart/form-data` request, returning the hashes in the same order. Uploading the screenshot, the log and the HAR of one failure used to cost three round trips; it now costs one. The single-file arguments (`file_base64`, `file_path`, the deprecated `file`) keep working unchanged, so existing callers need no edit. `filename` is consequently no longer on the schema's top-level `required` list — it is required inside every `files` entry, and the handler still refuses a single-file upload that arrives without one.

- **Qase's upload limits are enforced before anything is sent.** Qase accepts at most 20 files, 32 MB per file and 128 MB per request. A request breaking any of those is now refused locally, with the offending file named and its size given, instead of being read, base64-decoded, uploaded and rejected by the API. An oversized `file_base64` is measured from the string's length, so a 45 MB payload is turned away before it is decoded into memory.

- **HTTP 507 is explained rather than passed through.** An upload that exhausts the team account's storage now comes back as `Insufficient storage: … The Qase team account has no free space left for attachments.` with the suggestion to free space or upgrade the plan, so an agent stops retrying a request that cannot succeed until someone acts.

### Security

- **`js-yaml` moves onto its patched releases.** GHSA-2883-xcg3-v3hh: `maxTotalMergeKeys` does not count empty mappings, so a document can merge a long sequence of them repeatedly and spend `O(N*K)` CPU without ever reaching the configured limit. `js-yaml` reaches this project through dev dependencies only — eslint on the 4.x line, ts-jest's coverage tooling on 3.x — and both were already pinned by an override, so the pins move to 4.3.2 and 3.15.2. No production dependency is affected, and nothing in the published package changes.

## [2.7.3]

### Fixed

- **A plan refusal was reported to the model as a permissions problem.** The hosted connector at `https://mcp.qase.io/mcp` is available on the Enterprise plan only, and the plan is checked per request: a workspace below Enterprise completes the OAuth sign-in, sees all 41 tools listed, and meets the boundary only when the first call is made. The API answers that call with a 403 whose body says the feature is not available on the current plan — and the server wrapped it as `Access forbidden: <message>. You don't have permission to perform this action.`, with the suggestion `Verify you have the required permissions for this operation.` So the assistant was told in one breath that the plan is wrong and that the user lacks rights. The second claim is false, and it is the one that reads like a lead: the same user's own API token keeps working against the same endpoints, because the public API carries no equivalent gate, so there is no role, license or permission anywhere to correct.

  A 403 that is a plan restriction is now rendered as a plan restriction — `Plan restriction: <message>` — with no permissions language anywhere in it, and it names the remedy the reader can actually act on: run the server yourself with your own `QASE_API_TOKEN`, which works on every plan. The accompanying suggestion links [docs/self-run.md](docs/self-run.md) instead of pointing at permissions. A 403 that really is a permissions problem is unchanged, wording and suggestion alike.

  **An HTTP `402 Payment Required` is now read as a plan refusal on its own**, without consulting the message at all. That is the status the Qase API already uses for plan gates elsewhere (`ApiCheckFeatureAccess` and the rest of that family), and the hosted connector's gate is moving onto it. Both paths — the 402 status and a 403 recognized by code or text — produce byte-identical wording, so the two cannot drift apart as the backend migrates. Until it does, the 403 path keeps carrying every refusal.

  The two are told apart by the message text — `current plan`, `your plan`, `upgrade`, `plan tier` — and by a machine-readable `errorCode` of `plan_required` on the response body, which takes precedence when it is present. Today every such refusal is recognized by its text; the code is read so that a future API release can make the classification independent of the wording. The text pattern is deliberately narrow: a 403 on a _test_ plan ("you do not have access to this test plan") is still a permissions error, and a test holds that line.

## [2.7.2]

### Added

- **The MCP endpoint is now rate-limited.** Requests to `/mcp` are capped per client IP, and a caller over the budget gets HTTP `429` carrying a JSON-RPC error (`code: -32000`, `Too many requests`) rather than express's plain-text default, so an MCP client can parse the rejection like any other response. The limiter runs ahead of the auth guard, so a flood is rejected before the server spends a JWT signature verify on it. The default budget is 600 requests per minute — generous on purpose, since an office behind NAT shares one address and an MCP session sends one request per tool call. Tune it with `QASE_MCP_RATE_LIMIT_PER_MINUTE`, or set it to `0` to turn the limiter off; a value that is not a non-negative integer falls back to the default rather than failing startup. This affects the `streamable-http` transport only. Deployments that already cap inbound traffic at a proxy can leave the limiter on — the budget is a ceiling on abuse, not a fair-use quota.

### Fixed

- **Request logging could garble its own output.** The streamable HTTP transport logged each request by interpolating the method and path into the first argument of `console.error`, which Node treats as a format string when further arguments follow. A request path containing `%s` or `%d` consumed the query object that was meant to be logged beside it, so the log line lost data the operator was supposed to see. The method and path are now passed as format arguments instead. Reported by CodeQL (`js/tainted-format-string`).

## [2.7.1]

### Fixed

- **Security fixes.** This release fixes security issues reported privately against 2.7.0. Upgrading is recommended. Report security issues to security@qase.io — see [SECURITY.md](SECURITY.md).

## [2.7.0]

### Changed

- **The server now runs on the v2 line of the MCP TypeScript SDK.** The monolithic `@modelcontextprotocol/sdk` package was replaced by `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `@modelcontextprotocol/server-legacy` and `@modelcontextprotocol/client`. Nothing changes on the wire: the protocol version served is still `2025-11-25`, every tool schema is byte-for-byte what it was, and all three transports behave as before. The v1 line stopped receiving releases when v2 shipped, so this is a move onto the line that is still maintained — and the prerequisite for adopting the 2026-07-28 revision later.

- **One error message lost a redundant prefix.** A request carrying an unknown pagination cursor is still refused with JSON-RPC code `-32602`, but its `message` is now `Unknown pagination cursor` where it used to read `MCP error -32602: Unknown pagination cursor`. The v1 SDK's error class pasted the numeric code into the human-readable text; v2's does not, and neither MCP nor JSON-RPC prescribes that text. The `code` field — the part a client is supposed to branch on — is unchanged. This is the only error in the server whose message came from that class.

- **The authorization server metadata document gained one field.** `/.well-known/oauth-authorization-server` now advertises `authorization_response_iss_parameter_supported: false`. The SDK adds this claim in v2 and the OAuth proxy sets it to `false` on purpose: the proxy forwards the browser to Qase's own authorization server, which issues the callback, so the proxy cannot add an `iss` of its own and does not claim to. Clients that follow RFC 9207 read this as "expect no `iss`", which is what actually happens.

- **`npm install` now prints a deprecation warning for `@modelcontextprotocol/server-legacy`.** That package is where the SSE transport and the OAuth proxy live, and upstream ships it flagged as deprecated on purpose: it is a frozen copy meant only to ease migration, and upstream's stated intent is that new deployments use Streamable HTTP from `@modelcontextprotocol/server` and a dedicated authorization server instead. The warning is upstream signaling that intent, not a sign that this release is broken — the SSE transport and the OAuth proxy both keep working exactly as before, and no removal date or migration timeline has been set.

## [2.6.0]

### Fixed

- **A discovered tool stayed uncallable in the client.** `qase_discover_tools` reported `qase_case_bulk_create` as found and activated, and the server was ready to run it, but the call died inside the client with `TypeError: tools.mcp__qase__qase_case_bulk_create is not a function` ([#93](https://github.com/qase-tms/qase-mcp-server/issues/93)). Activation only changes server-side state; the client learns about it from `notifications/tools/list_changed`, and a client that builds its tool table once at connect time never rebuilds it, so the tool is missing from its own dispatch table no matter how often discovery runs. Two changes: the tools the always-visible text recommends are no longer hidden (below), and the notification now reaches the sessions that need it (below).

- **Only the newest session was told that tools had been activated.** The tool registry is a process-wide singleton, but a `Server` is created per session on the SSE and Streamable HTTP transports, and the change notification was wired into a single callback slot that each new session silently overwrote. With two clients on one server process, discovery run by the first notified only the second: the first kept serving the `tools/list` it had cached at connect time, which is the reported symptom on a fully conformant client. Sessions now subscribe individually and unsubscribe when they close, and one dead transport no longer swallows the notification for the sessions behind it.

- **`qase_suite_upsert`'s `description` and `preconditions` had no documentation.** Both are now described, like every other listed tool input.

### Changed

- **Three tools moved from discoverable to core.** `qase_case_bulk_create`, `qase_suite_upsert` and `qase_run_complete` are listed from the start and no longer need discovery. Each was named in text the model always reads — the server instructions, or a core tool's own description — which pointed it at a tool its client had never been given: `qase_case_upsert` recommends the bulk form for more than one case, `qase_ci_report` names `qase_run_complete`, and a case needs a suite to live in. A test now enforces the rule in both directions: nothing in the server instructions or a core description may name a hidden tool unless the same sentence sends the agent to `qase_discover_tools` first. Core goes from 14 tools to 17; the catalog is unchanged at 41.

- **The server instructions no longer advertise tools the agent cannot call.** Test plans, milestones, environments, shared steps, projects and custom fields are now introduced as things `qase_discover_tools` activates on demand, instead of being named as if they were listed. The paragraph on hidden tools was also stale — it still described attachments and defect triage as hidden, though both became core in 2.2.0 — and it now tells the agent what to do when an activated tool is still missing from its list: reach the endpoint through `qase_api` rather than conclude the capability is absent.

## [2.5.1]

### Security

- **An unparsable request body leaked a stack trace on network transports.** `express.json()` is mounted before the auth guard, so a POST with malformed JSON never reached the guard: it fell through to express's default error handler, which answered with an HTML page whose `<pre>` block carried the `SyntaxError` stack — absolute `node_modules` paths and dependency internals — to a caller with no token at all. The hosted server was unaffected (it runs with `NODE_ENV=production`, where express omits the stack), but the published Docker image set no `NODE_ENV`, so every self-hosted deployment built from it was exposed. Both transports now answer an unparsable body with JSON-RPC `-32700` (`Parse error`) and nothing else, and the image sets `NODE_ENV=production` as a second line of defence.

### Fixed

- **`tools/list` and `prompts/list` accepted any pagination cursor.** Both catalogs are served whole and no `nextCursor` is ever issued, so every cursor a client can send is one the server never handed out — and both handlers ignored the parameter and returned the first page again. A client that paginates on its own would loop over that page forever instead of being told to stop. Both now answer JSON-RPC `-32602` (`Invalid params`) for any cursor.

### Changed

- **The server introduces itself properly.** `initialize` now carries `title` ("Qase Test Management"), `websiteUrl` and an `icons` entry alongside the machine name, so clients list the server under a readable name and icon instead of `qase-mcp-server`. The three values match `server.json`, the registry manifest that already carried them.

- **Every tool and prompt has a display title.** All 41 tools and 5 prompts now ship a `title` — what a client shows in a tool picker or a call confirmation, where it previously printed the raw `qase_case_upsert`. `title` is required on tool registration, so a new tool cannot be added without one.

- **Every tool input property is documented.** 26 properties across `qase_case_upsert`, `qase_run_upsert`, `qase_defect_upsert`, `qase_triage_defect`, `qase_regression_run` and `qase_ci_report` had no description, leaving the model to guess the shape of `custom_field`, `steps_type` or `tags` and to send arguments the API then rejected. All of them now describe their field.

## [2.5.0]

### Security

- **Network transports served unauthenticated requests under the operator's token.** `getEffectiveToken()` falls back to `QASE_API_TOKEN` when a request carries no token of its own — correct for stdio, where the token is the configuration and there is no listener, but on an HTTP transport it meant anyone who could reach the port acted as the operator: every write tool including `qase_project_delete`, plus `qase_api` and its access to any Qase REST endpoint, with the calls indistinguishable from the operator's own in the Qase audit log. The default `streamable-http` configuration was never exposed — OAuth is on unless `QASE_OAUTH_ENABLED=false`, and its guard already answered 401 without a bearer token. But the guard was mounted in exactly one place: `--transport sse` had none at all, and `streamable-http` with OAuth disabled fell back to an empty guard array, so switching OAuth off switched authentication off rather than only switching OAuth off. Both now require `Authorization: Bearer <token>` on the MCP endpoints, `/health` and `/metrics` excepted so container healthchecks keep working.

  **This is breaking for those two configurations.** The fix is not to abandon a shared operator token: opaque Qase API tokens pass the guard unchanged, so the same token keeps working once the client presents it. Move it out of the server's environment and into the client config as `"headers": {"Authorization": "Bearer <token>"}`. Servers started on a network transport with `QASE_API_TOKEN` set now say so at startup, before the first 401 arrives.

  Reported privately by an external researcher against 2.4.0. The repository now has a `SECURITY.md` — at the time of the report there was nowhere to send it.

### Changed

- **The SSE transport is deprecated.** It was deprecated in the MCP specification on 2025-03-26 and superseded by streamable-http; it now warns at startup and will be removed in 3.0. It keeps working meanwhile, and gained the bearer-token requirement above.

- **Each SSE client gets its own session.** The transport kept one connection per process, so the second client to open `/sse` took over the first one's stream and the original session silently stopped answering. Streams are now tracked by the session id the SDK already hands the client, each with its own server instance, the way streamable-http has always worked. A POST naming a session that is gone answers 404 instead of 503, so the client reconnects.

### Fixed

- **`is_flaky` could not be set at all.** The field was declared a boolean in the case schemas and forwarded to the API as a JSON boolean, but the API treats it like every other dictionary field — `GET /v1/system_field` returns it with `input_type: 3` and the options `{id: 0, slug: "no"}` / `{id: 1, slug: "yes"}`, the same shape as priority, severity, type, behavior, status, layer and automation. Both `true` and `false` therefore came back as `The selected field value is invalid. Allowed values: 0, 1.` — an error that names no field, so it was expensive to place inside a multi-field payload. `is_flaky` was simply missing from the list of fields the enum normaliser walks; the other seven were all there.

  It now normalises like its siblings: `"yes"`, `"no"`, `"Yes"`, `"1"`, `"0"` and numeric IDs all resolve through the same cached system-field lookup, custom options included. A boolean is accepted too and folded into the option ID, because the name invites one — that coercion is deliberately kept out of the shared `normalizeEnumValue`, since for the other enum fields a boolean is a genuine caller mistake and silently turning `priority: true` into High would be worse than the API rejecting it. The advertised type stays a single `string` rather than a `["string","boolean"]` union: a type array is valid JSON Schema that not every MCP client handles.

  Affects `qase_case_upsert`, `qase_case_bulk_create`, `qase_review_create` and `qase_review_bulk_create`, which all build their case body through the same normaliser. Confirmed against the live API: a case created with `is_flaky: 1` reads back as `is_flaky: 1`, where the boolean was refused outright. The smoke test had frozen the broken behaviour by asserting the schema declares a boolean; it now lists `is_flaky` with the other enum fields.

## [2.4.1]

### Fixed

- **The bulk results endpoint takes 200 results per request, and nothing said so.** `qase_result_record` advertised no ceiling while its description told agents to "pass several results in one call rather than calling once per test", so a larger batch reached the API and came back as an error with no hint of what the limit was. It now states the cap, and refuses an oversized batch before anything is written. The cap is enforced rather than described: the registry turns a tool's schema into JSON Schema for the protocol but never validates a call against it, so `.max()` alone would have been advertising with nothing behind it — the handler parses its own arguments, which also means an empty results array and an unknown status are now rejected instead of being passed through to the API.

- **`qase_ci_report` splits a large batch instead of failing on it.** A finished suite of more than 200 tests is the ordinary case for this tool, and refusing it would push an agent back onto the create-run, record, complete sequence the tool exists to replace. Results are now sent in batches of 200, up to 2000 in one report — a bound on the call rather than an open-ended loop, because a call that outlives the client's timeout is the one failure that says nothing about how far the recording got. Splitting is done here and deliberately not in `qase_result_record`: a retry of a CI report builds a new run, so a half-written attempt leaves a junk run behind, while a retry against an existing run records the first batch a second time and leaves a live run with a believable but wrong pass rate. If a batch does fail part way, the error names the run that exists, how many results reached it, and how to record the rest without creating a second run.

- **`qase_ci_report` now honours its own defaults.** `complete` and `is_autotest` were declared as defaulting to true, but nothing ever applied the defaults: arguments reach a handler exactly as the client sent them. A report that omitted `complete` left the run active despite the description promising it would be completed, and one that omitted `is_autotest` created a manual run. Both now default as documented.

## [2.4.0]

### Added

- **Projects can be created and deleted.** `qase_project_create` takes a title and a code, plus optional description, access level (`all` / `group` / `none`, with a group hash required for `group`) and settings. There is deliberately no upsert: the API has no update endpoint for a project, and an `id`-style switch would imply an edit that cannot happen. `qase_project_delete` takes a code and removes the project with every case, suite, run, result, defect and milestone in it — the most destructive call in the API, and it goes through the confirmation gate like every other deletion.

- **Custom fields have a full lifecycle.** `qase_custom_field_upsert` creates a field or, given an `id`, updates one; `qase_custom_field_delete` removes it along with the values entered for it. Reading them already worked through `qase_project_context` and `qase_get`.

  The tools speak labels where the API speaks numbers: `entity` is `case` / `run` / `defect` and `type` is `number` / `string` / `text` / `selectbox` / `checkbox` / `radio` / `multiselect` / `url` / `user` / `datetime`, mapped to their codes on the way out. Nothing has to know that a selectbox is a 3. Option lists are given as plain strings and wrapped into the objects the API expects.

  Updating carries over what the call did not mention. The endpoint replaces the record rather than patching it, so a rename that sent only a title used to empty `projects_codes` and unscope the field from every project it belonged to, and a select-type field rejected the update outright with nothing but `Data is invalid` to explain itself. The current placeholder, default value, flags, project scoping and options are read and sent back, option ids included — dropping those would recreate the options and orphan the values already chosen on cases.

  `entity` and `type` are fixed when a field is created. The update endpoint has no field for either, so passing a different `type` to an update returns a warning saying the field kept its shape and what to do instead, rather than silently accepting a change that never happened.

- **Every tool description now says what it does, when to use something else, and what the call costs.** Descriptions averaged 202 characters against the 2000 Claude will read, twenty-one of them under 200, the shortest eighteen — and not one mentioned latency or pointed at a cheaper alternative. Agents behaved accordingly: 518K single-record calls against 242K list calls over thirteen weeks. They now average 578 characters and each ends with a measured `Cost:` line, taken from timing the tools against the live API rather than estimated. The pairs an agent gets wrong cross-reference each other in both directions, with the numbers attached: ten `qase_get` calls measured 5.3s against 1.2s for one `qql_search` returning the same ten records, and ten `qase_case_upsert` calls 5.6s against 1.2s for one `qase_case_bulk_create`. `descriptions.test.ts` holds the line: length bounds, a cost statement in every description, and the cross-references.

- **The server now ships `instructions`.** Sent once with the `initialize` response and read before any tool is chosen, they say where to start (`qase_project_context`), when to search rather than fetch (`qql_search`), that hidden tools exist and how to reach them (`qase_discover_tools`), and that batch calls beat loops. Previously the server said nothing about itself and every agent had to infer the map from tool names.

### Fixed

- **No defect could be created at all.** `qase_defect_upsert` and `qase_triage_defect` advertise severity as a label — "blocker", "major" — and forwarded it to an API that takes only the numeric ID from the workspace's `severity` system field, so every attempt came back as a bare `Data is invalid`. Cases have had label normalisation since v2; defects never got it. Both tools now map the label through the same cached system-field lookup, custom options included. Confirmed against the live API on two projects, before and after: `severity: "major"` went from a flat rejection to a created defect. The existing triage test had frozen the broken behaviour by asserting the label was forwarded verbatim; it now asserts the numeric ID.

- **`qase_discover_tools` found nothing for the most natural queries.** The search matched the whole query as one literal substring, so `delete project` returned zero results — that exact phrase appears in no tool, even though `qase_project_delete` contains both words. `create custom field` and `delete test case` were empty too. Single words worked, which is why this went unnoticed. It matters more than it looks: every `*_delete` tool and both new pairs are `discoverable`, meaning search is the only way to reach them, so a miss hides them entirely. The query is now split into words, and a tool matches when all of them appear in its name or description.

- **`qase_api` could delete without asking.** The escape hatch is annotated `destructiveHint: false` — correctly, since most calls through it read, and a `GET` must not prompt — but that also placed it outside the confirmation gate that every `*_delete` tool goes through. A `DELETE /v1/project/DEMO` therefore removed an entire project unasked, which became harder to justify now that `qase_project_delete` exists and does ask. The handler now requests confirmation itself whenever the method is `DELETE`, naming the path in the prompt. Other methods are untouched.

## [2.3.1]

### Fixed

- **Entities were deleted without the confirmation the server thought it was asking for.** On the HTTP transports — that is, on the hosted connector — the destructive-action gate never worked. A client that does not declare the `elicitation` capability was waved straight through (`return true`), and a client that _does_ declare it fared no better: the prompt was sent without a `relatedRequestId`, so the SDK routed it to the standalone SSE stream opened by `GET /mcp`, which MCP clients do not open. With no event store configured the request was dropped in silence, `elicitInput()` waited out its 60-second timeout, and the `catch` around it treated the timeout as a reason to proceed. Every deletion therefore either happened unasked, or froze for a minute and then happened unasked. The confirmation users did see in some clients came from the client's own `destructiveHint` gate, never from this server.

  Three changes make the prompt arrive and make an unanswered prompt mean _no_: `confirmDestructiveAction()` now passes `relatedRequestId`, so the request travels on the stream of the very `tools/call` that triggered it; the streamable-http transport no longer sets `enableJsonResponse`, because a JSON response cannot carry a server→client request mid-call; and the gate is now fail-closed — it returns a reason (`declined`, `unsupported`, `undeliverable`) instead of a bare boolean, and only an explicit yes lets the deletion run.

  The prompt asks for no form fields. Accepting it _is_ the confirmation, and the client's own decline button is the refusal — an extra "Confirm deletion" checkbox inside the form (which is what this originally sent) only produced false refusals: people accepted the dialog, left the box at its default `false`, and were told they had declined. Verified against Claude Code, which does declare the `elicitation` capability.

  A refusal explains itself. `unsupported` (the client cannot be asked) and `undeliverable` (the prompt went unanswered) come back with `isError: true` and say what to do about it; a plain `declined` does not, because a human saying no is a decision rather than a failure. Clients that cannot be asked are refused in milliseconds instead of hanging for a minute.

- **The legacy HTTP+SSE transport was dead on arrival — every client call failed.** `express.json()` consumes the request body, but `handlePostMessage()` was called without the parsed body, so the SDK tried to read a spent stream and answered `HTTP 400: stream is not readable` to every `tools/call`. Nothing behind `--transport sse` worked, confirmation included. The body is now handed over. The transport is deprecated in the MCP spec (Streamable HTTP replaced it in revision 2025-03-26) and the hosted connector does not use it, but while it ships it should not be broken. It had no test coverage at all; `sse.test.ts` now drives it over real HTTP.

- **Two tool descriptions promised behaviour the API does not have**, both found by running the tools against the live API rather than reading the code. `qase_run_complete` claimed a completed run stops accepting results — it does not; results recorded afterwards are accepted and change the run's counts, so completion is a reporting state and not a lock. `qase_suite_delete` claimed that without `delete_cases` the cases move up to the parent suite — they do not; they are deleted with the suite. The `delete_cases` parameter has no effect at all: the server sends `after_delete_case`, a field this endpoint does not accept, so the outcome is the same whether it is true, false or omitted. The endpoint's real mechanism is a destination suite to move cases into, which the tool does not expose. Both descriptions now say what actually happens, and the dead parameter says so in its own description; making it work is left for a separate change.

### Changed

- **Responses on the streamable-http transport are now SSE rather than JSON**, the default the spec assumes. Any client that ever worked already declares `Accept: application/json, text/event-stream` — the SDK rejects the request otherwise — so no supported client loses the transport.
- **The 11 `*_delete` tools now refuse to run on clients without the `elicitation` capability.** This is the point of the fix: previously they deleted unasked. Deletions from such a client have to move to a client that supports elicitation, or to the Qase UI.

## [2.3.0]

### Added

- **Per-producer attribution.** An integration built on top of this server can now say not only _who_ it is but _which of its parts_ made the call — a skill, a slash command, an agent — and where that call sits in the run. Two hidden arguments carry it: `_qase_integration` (`<name>/<version>`, the same marker the session header takes) and `_qase_producer` (`<producer>/<seq>/<entrypoint>`, entrypoint being one of `skill`, `command`, `agent`). They become three headers on the outbound Qase API request, beside the existing pair: `X-MCP-Integration-Producer`, `X-MCP-Integration-Seq`, `X-MCP-Integration-Entrypoint`.

  The arguments travel in the call rather than in a header because a header cannot vary per call — the HTTP transport captures the integration marker once, when the session opens, and one session runs many producers in sequence. They are deliberately absent from every tool's input schema: they are not parameters, and no model should be asked to supply them. Both are stripped before the tool handler runs.

  Call arguments now outrank the session header as a source of the integration marker, which in turn outranks `QASE_MCP_INTEGRATION` — a per-call claim is the more specific one. The session and env paths are untouched, only outranked.

  A producer is never sent without an integration: alone it would say "some skill did this" without saying whose, and since the integration name is allowlisted (`ALLOWED_INTEGRATIONS`) while the producer is only shape-checked (`^[a-z0-9][a-z0-9-]{1,47}$`), the integration is what keeps an arbitrary client out of the analytics dimension. Producers are validated by shape rather than by list on purpose, so a new plugin skill does not need a server release to be counted; cardinality is bounded by that pattern, by the `seq` cap of 500, and by the integration allowlist. Anything malformed, oversized or unknown is dropped silently and the API call still succeeds.

  Nothing is sent when neither argument is supplied, so clients that send neither are unaffected, and a client that sends them to an older server simply has them ignored.

## [2.2.3]

### Fixed

- **`qql_help` claimed `result.status` has no `"untested"` value — it does.** `entities.result` and `enumValues.resultStatus` said flatly that no `"Untested"` status exists on the result entity, which was true when written but was made false by the untested-results feature that shipped weeks later. `untested` is a built-in status (ID 0) present in every workspace, matched case-insensitively like every other value here. It is excluded by default to preserve old query behavior.
- **The exclusion rule is now stated precisely.** Any condition on `status` lifts the default exclusion, but untested results only appear if the condition actually matches them: `status != "passed"` and `status is not empty` return them, while `status = "failed"` and `status in ["passed", "failed"]` do not, even though both are conditions on `status`. Saying "any condition brings them back" would have been the same class of falsehood as the claim it replaced — a model would add pointless `status != "untested"` guards to the ordinary `status = "failed"` queries this file recommends elsewhere.
- **`enumValues.resultStatus` listed four of the nine built-in statuses.** `blocked`, `retest`, `deleted` and `in_progress` were missing, so a model had no way to reach them — the same gap that hid `untested`. A workspace can also define statuses of its own, which no static list can cover, so both this section and the ID map now point at `GET /v1/system_field` (`result_status`, whose options carry `read_only: true` for the built-ins) for the authoritative set.
- **The aggregate status ID map stopped at four entries and had no way to signal its own limits.** It now covers all nine built-in IDs (0 = Untested through 8 = Invalid) and states that any higher ID is a workspace-defined status whose meaning must be read from `system_field` rather than guessed from a table.
- **`GROUP BY status` returned rows nothing could tell apart.** The documented example `SELECT (COUNT(id)) ... GROUP BY status` comes back as bare `{count_id}` rows with no status key, because a grouped field is only returned when it is also in `SELECT`. The example now reads `SELECT (status, COUNT(id))`, and the pitfall is spelled out.
- **Untested results carry no execution data**, which `entities.result` did not mention: `comment`, `stacktrace`, `steps` and `end_time` come back empty and `timeSpent` is 0. `timeSpent` aggregates skip them, but `COUNT` does not — so the same query can report more rows without moving its averages.

- **The attachment tests could fail the release build on an unrelated suite.** A path input becomes `createReadStream(path)`, which opens the file on a later tick; tests that only assert on `.path` never read the stream, so the open landed after `afterAll` had removed the scratch directory. With no `error` listener on the stream, that `ENOENT` surfaced as an unhandled failure attributed to whichever suite the worker was running by then — `integration-headers.test.ts`, which touches no files — and the open handle kept the worker alive past the end of the run. It only reproduced when Jest had few workers, which is exactly the CI runner, and it blocked the 2.2.3 publish job three runs in a row.

## [2.2.2]

### Added

- **Integration marker** — a product built on top of this server (a plugin, an agent, a wrapper CLI) can identify itself, and the server forwards that identity to the Qase API as `X-MCP-Integration-Name` / `X-MCP-Integration-Version`. This is a third identity axis, independent of the two already on the wire: the `User-Agent` says which deployment of the server is running (`qase-mcp` vs `qase-mcp-hosted`), `X-MCP-Client-*` says which AI host is connected — neither can carry it, since the same integration runs on any host, on either deployment. Set `QASE_MCP_INTEGRATION=<name>/<version>` (version optional); over HTTP transports the marker can instead travel per request, as an `X-Qase-Integration` header or `?integration=` on the MCP endpoint (captured when the session is created, then remembered for it). Precedence: request header → session value → env var. The name must be on the allowlist in `src/utils/integration-marker.ts`, which bounds the cardinality of the analytics dimension — anything unlisted, malformed or oversized is dropped silently and the API call still succeeds. Nothing is sent when no marker is supplied, so existing setups are byte-for-byte unaffected on the wire. For integration authors only; see [docs/self-run.md](docs/self-run.md#integration-marker-for-integration-authors).

### Security

- Raised the dev-dependency `overrides` to clear all open Dependabot alerts: `js-yaml` to 3.15.1 / 4.3.1 (quadratic-CPU DoS in merge-key and `!!omap` handling), `@babel/core` to ^7.29.6 (arbitrary file read via a `sourceMappingURL` comment), and `yaml` to ^2.8.3 (stack overflow on deeply nested collections). All four are development-only and reached the tree through eslint, jest and lint-staged — `npm audit --omit=dev` already reported zero, so nothing shipped to consumers of the package was affected. Note that the previous `js-yaml@3` override pinned 3.14.2, which was itself vulnerable.

## [2.2.1]

### Fixed

- **Requests were attributed to the SDK instead of the MCP server.** The `User-Agent` was set as an axios instance default, but `qase-api-client` puts its own `qase-api-client-js/<version>` into `Configuration.baseOptions`, and the generated code merges those headers over the instance defaults. Every call made through the SDK — which is all of them except the `qase_api` escape hatch — therefore reached Qase as `qase-api-client-js/1.1.14`, so neither the MCP source nor the split between self-run (`qase-mcp`) and hosted (`qase-mcp-hosted`) was visible in metrics. The header is now set in a request interceptor, which runs after that merge, and is covered by tests that assert what a real HTTP server receives.

### Added

- **`QASE_API_PROTOCOL`** — the scheme used to reach `QASE_API_DOMAIN`, defaulting to `https`. Requests were previously hardcoded to HTTPS, so a self-hosted or on-premise Qase API served over plain HTTP could not be reached at all: `QASE_API_DOMAIN` takes a bare domain and rejects anything carrying a scheme. Only `http` and `https` are recognised (case-insensitive, with or without a trailing `://`); any other value falls back to `https`, so a typo cannot silently downgrade the connection. Existing setups are unaffected. See [docs/self-run.md](docs/self-run.md#self-hosted-deployments-over-plain-http).

## [2.2.0]

### Changed

- Updated `qase-api-client` to 1.1.14, which adds the reviews API.

### Fixed

- **Attachments could not be added to test cases.** ([#74](https://github.com/qase-tms/qase-mcp-server/issues/74)) `qase_attachment_upload` was registered as `discoverable`, so it was absent from `tools/list` until an agent happened to call `qase_discover_tools`. Meanwhile the `attachments` field on visible tools (`qase_case_upsert`, `qase_result_record`, `qase_ci_report`, `qase_triage_defect`, `qase_defect_upsert`) asks for hashes that only that hidden tool can produce — so agents reached for `qase_api`, hit the endpoint's `multipart/form-data` requirement, and reported that uploads were impossible on the connector. The tool is now a core tool, listed by default, and every `attachments` field says where its hashes come from. `qase_api`'s own description now states that it sends JSON only and points at the upload tool.
- **Plain text files were uploaded as binary noise.** The single `file` argument guessed base64-vs-path with `/^[A-Za-z0-9+/=\s]+$/`, which matches any letters-digits-spaces string: `"Test data 123"` was treated as base64 and decoded into garbage, silently. Base64 is now confirmed by decode/re-encode round-trip, and non-base64 content passed through `file` is uploaded verbatim.
- **A wrong `file` path silently uploaded noise** instead of reporting the missing file: a path that did not exist fell through to base64 handling. `file_path` now fails with the path it tried and a note that a remote server cannot read your filesystem.

### Added

- **Test case review support** — the pull-request workflow for test cases, via five new discoverable tools:
  - **`qase_review_create`** — opens a review. With `case_id` it proposes changes to an existing case (an `edit` review, send only what changes); without it, a new-case draft (a `create` review, `title` required). Case fields are named and normalised exactly as in `qase_case_upsert`, so enum labels (`priority: "high"`) and shared step references work identically.
  - **`qase_review_update`** — changes the proposal, reassigns reviewers, or both. Changing the proposal **resets every approval already given**, while updating only `reviewers` keeps them; the tool says so up front and reports `approvals_reset` in its result, since this is easy to trigger by accident.
  - **`qase_review_list`** — filters by status, type, reviewed case, author, reviewer, and title, and reports the total alongside what was returned. This is also how per-reviewer approval status is read, as QQL has no review entity.
  - **`qase_review_delete`** — deletes a proposal (merged reviews cannot be deleted; this is not the same as declining).
  - **`qase_review_bulk_create`** — opens several at once. The API validates the batch as a whole, so items missing a required `title` are rejected locally before anything is sent. Its result flattens the API's `items[].review_id` into a top-level `review_ids` list, matching the shape `qase_review_create` returns, and names the created IDs in the summary — reading the nested key wrongly is an easy way to lose track of what was just created.
  - All four non-delete review tools declare an `outputSchema`, so the response shape is part of the contract.
  - `qase_get` accepts `entity: "review"`, and `qase_case_upsert` now mentions that changes may need to go through a review when the project has the feature enabled.
  - **Scope**: approving, requesting changes, merging, and declining have **no public API endpoints** — they exist only in the Qase UI (which does emit webhooks). Every review tool states this, so an agent does not report a merge it cannot perform.
  - Reviewers are **author UUIDs**, not user IDs — a distinction that is easy to get wrong. Email addresses are accepted and resolved to UUIDs. The `reviewers` field also documents that a review cannot be reviewed by its author: the review is created by whoever owns the API token, so passing that person's own address fails, and the resulting error now explains it.
  - Any review call fails when "Test case review" is disabled for the project; that failure now carries a hint pointing at the project setting instead of a bare 4xx.
- **`qase_attachment_upload` takes explicit `file_base64` and `file_path` arguments**, so which one is meant is no longer inferred from the value. `file_base64` is the only option when the server is remote — including the hosted connector, which cannot see the caller's filesystem, the situation behind the original report. The old `file` argument keeps working as a deprecated alias.

## [2.1.1]

### Fixed

- **The aggregation examples added in 2.1.0 were themselves invalid QQL.** They placed `SELECT (...)` after the conditions (`entity = "result" and ... SELECT (COUNT(id))`), which the API rejects with a bare `Query is invalid` that does not say what is wrong — so a model copying the form from `qql_help` had no way to recover. `SELECT (...)` must come first: `SELECT (COUNT(id)) entity = "result" and project = "DEMO" GROUP BY status`. All four examples, `overview.structure`, and `aggregation.syntax` are corrected, and the position requirement is now stated as explicitly as the mandatory parentheses already were. `overview.structure` also shows the filtering and aggregating forms separately instead of as one combined line, since the combined form is what suggested the wrong order.
- A regression test now asserts that every query string in every `qql_help` topic which uses `SELECT (` starts with it — verified to fail against the 2.1.0 text.

## [2.1.0]

### Breaking Changes

- **`qase_triage_defect` no longer accepts `run_id` or `failed_result_ids`.** Both were read from the arguments and then ignored — the tool only ever created the defect. `POST /v1/defect/{code}` accepts `title`, `actual_result`, `severity`, `milestone_id`, `attachments`, `custom_field`, and `tags`; there is no field for runs or results, and no endpoint to attach them afterwards. The `runs`/`results` arrays visible on a defect are populated by the test runner when a result is reported as a defect. Reference failing results in `actual_result` instead.
- **`qase_triage_defect` now requires `actual_result` and `severity`**, which the API has always required. Marking them optional produced requests the API rejects, with nothing in the tool contract to warn about it.
- **`qql_help` now requires `topic`** and returns that one section. Previously omitting `topic` returned every section at once, which sends the whole reference into the context on each call — and the reference grew substantially in this release. `overview` is now a topic of its own, so the old default is still reachable as `topic: "overview"`. An omitted or unknown topic returns an error listing the valid ones.

### Fixed

- **`qase_triage_defect` reported linking it never performed.** The summary printed `Linked results: N` and the structured result carried `linked_results: N`, both derived from the length of the ignored `failed_result_ids` argument — so the tool reported work it had not done. Both are gone, along with `linked_results` from `TriageDefectOutput`. The tool description no longer promises "create defect → link to failing tests" either.
- **`qase_project_context` no longer truncates collections silently.** Suites, milestones, environments, custom fields, and users were each capped at the first 100 entities with no indication in the response — a project with 2 711 suites reported "Suites: 100" and the consumer had no way to learn it was seeing 3.7% of the data. The result now carries a `coverage` field with `{ total, loaded, truncated }` per collection, and the summary spells out `100 of 2711 ⚠️ truncated` plus how to get the rest. The "Top-level suites (N of M total)" header no longer presents the loaded slice as the project total.
- `qase_project_context` requested users with no `limit` at all, so the API's own (smaller) default applied. It now asks for a full page like every other collection.
- **`qql_search` no longer advertises an invalid QQL query.** The `recentFailures` example filtered failed results with `created >= now("-7d")`, but the `result` entity has no `created` field — the only timestamp it exposes is `ended`. The broken query was surfaced both in the `qql_search` tool description and in `qql_help` output, so models were being taught the error at the schema level. It now reads `ended >= now("-7d")`.
- `qql_help` claimed that "queries are case-sensitive for field values". Enum values in fact accept either the display label or its slug (`severity = "Blocker"` and `severity = "blocker"` match the same value); only `status` and `type` on the `requirement` entity are case-sensitive. The help text now says so, and additionally documents which date fields each entity exposes and that boolean fields accept both `is true` and `= true`.
- `qql_help` omitted the `!~` operator and the `startOfWeek` / `endOfWeek` / `startOfMonth` / `endOfMonth` functions.

### Added

- **`qql_help` now documents aggregation.** QQL supports `SELECT (...)` with `COUNT`/`MIN`/`MAX`/`AVG`/`SUM`/`FIRST`/`LAST`, plus `GROUP BY` and `HAVING`, but the help never mentioned it — so a count that one query can answer was being computed by paging through rows. The parentheses after `SELECT` are mandatory (the query fails without them), which is not guessable, and two response quirks that quietly corrupt reports are now called out: aggregates return enums as numeric IDs (`result.status` 1 = Passed, 2 = Failed, 5 = Skipped, 8 = Invalid; `automation` 0/1/2), and grouping by a string field returns it with a `_title` suffix (`GROUP BY suite` → `suite_title`).
- **`qql_help` now lists the fields of each entity**, replacing six label-only lines. Field names are not uniform across entities, which is the main source of failing queries, so the traps are stated explicitly: `case.suite` is a title but `result.suite` is a numeric ID; `result` has no run-ID field (`run` matches the run title, so results cannot be tied to a run ID in QQL); `result` has no `environment`; `requirement` has no link to cases; and `case.suiteTree` (a suite plus all descendants) is documented for the first time.
- **`qql_help` gained an `enumValues` topic** covering the valid values per field, including two that fail when guessed: `priority` has no `"critical"` (that is a `severity`), and `run.status` is `In Progress`/`Passed`/`Failed`/`Aborted` — `"active"` is not a status. `result.status` has no `Untested`.
- **`qase_project_context` accepts `full: true`** to page through every collection instead of fetching only the first 100 of each. Full and partial responses are cached under separate keys, and pagination stops early if a page comes back empty rather than looping.

### Changed

- `qql_search` accepts queries up to 2 000 characters, matching what the REST endpoint allows. The previous 1 000-character cap halved how many IDs fit in an `in (...)` clause — roughly 80 instead of 170 — doubling the round-trips needed for any set-based analysis.

## [2.0.3]

### Changed

- `tools/list` and `prompts/list` now return entries in deterministic, name-sorted order instead of registration order, per the MCP spec's guidance for improving client-side caching and LLM prompt cache hit rates.
- The Streamable HTTP transport now allows the `Mcp-Method` and `Mcp-Name` request headers via CORS, ahead of client adoption of MCP spec [2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/).

## [2.0.2]

### Added

- **Shared steps can now be referenced from a test case.** `qase_case_upsert` and `qase_case_bulk_create` document a `shared` property on step objects, taking the hash returned by `qase_shared_step_upsert`; `action` is not required for such a step and nesting works at any depth. `shared_step_hash` — the name the API uses when reading a case back — is accepted as an alias and translated to `shared` before the request is sent, so the field seen on read now also works on write. ([#66](https://github.com/qase-tms/qase-mcp-server/issues/66))

### Changed

- Updated `qase-api-client` to 1.1.13, which adds `shared` to the test step create model.

## [2.0.1]

### Added

- **`qase_external_issue_link`** — Link or unlink test cases and test runs to issues in an external tracker (Jira Cloud / Jira Server), wrapping `POST /v1/case/{code}/external-issue/attach`, `.../detach`, and `POST /v1/run/{code}/external-issue`. A case can hold several links; a run holds one, and detaching clears it. ([#64](https://github.com/qase-tms/qase-mcp-server/issues/64))
- **`qase_get`** now requests external issue links for cases and runs by default (`include=external_issues` / `include=external_issue`), so a link created via `qase_external_issue_link` can be verified without leaving the MCP client. The new `include` parameter overrides the default; if a deployment rejects the value, the request is retried without it. ([#65](https://github.com/qase-tms/qase-mcp-server/issues/65))

- **`qase_case_bulk_create`** — Create up to 100 test cases in a single request, restoring the bulk creation that v1 offered as `bulk_create_cases`. Unlike the v1 tool it normalises enum labels per case, so `priority: "high"` works the same as in `qase_case_upsert`.

### Fixed

- `qase_discover_tools` no longer skips activation when the `activate` argument is omitted. Tool handlers receive raw MCP arguments, so the schema default never applied and matched tools stayed hidden from the client's tool list.

## [2.0.0]

### Breaking Changes

- **All 83 v1 tool names have been removed.** The tool set has been consolidated from 83 tools to 29. See [docs/migration.md](docs/migration.md) for a complete v1→v2 tool mapping table.
- Response format is now compact JSON with null values stripped (no indentation). This reduces token usage but changes the raw string format of responses.

### Added

- **`qase_project_context`** — Bootstrap tool that fetches project details, suites, milestones, environments, custom fields, and users in a single call. Result is cached for 5 minutes (tenant-safe two-tier cache: in-memory + optional Redis).
- **`qase_get`** — Universal entity getter for all entity types (`case`, `suite`, `run`, `result`, `plan`, `defect`, `milestone`, `environment`, `shared_step`, `shared_parameter`, `configuration`, `attachment`, `author`, `user`, `custom_field`). Supports field projection via the `fields` parameter.
- **`qql_search`** / **`qql_help`** — Unified QQL search across all entity types (retained from v1 with identical interface).
- **Composite tool `qase_ci_report`** — Reports CI/CD test results in one call: creates a run, bulk-records results, and optionally completes the run. Replaces the 3–4 step `create_run → create_results_bulk → complete_run` workflow.
- **Composite tool `qase_triage_defect`** — Creates a defect from a test failure and optionally links it to failed result hashes. Streamlines triage workflows.
- **Composite tool `qase_regression_run`** — Sets up a regression run in one call. Accepts case selection by suite IDs, explicit case IDs, or plan ID.
- **`qase_api`** — Escape hatch for direct Qase REST API access. Allows calling any endpoint not covered by the named tools.
- **Upsert+delete tools** for all major entities: `qase_case_upsert`, `qase_case_delete`, `qase_suite_upsert`, `qase_suite_delete`, `qase_run_upsert`, `qase_run_complete`, `qase_run_delete`, `qase_result_record`, `qase_result_delete`, `qase_plan_upsert`, `qase_plan_delete`, `qase_defect_upsert`, `qase_defect_delete`, `qase_milestone_upsert`, `qase_milestone_delete`, `qase_environment_upsert`, `qase_environment_delete`, `qase_shared_step_upsert`, `qase_shared_step_delete`, `qase_attachment_upload`, `qase_attachment_delete`.
- **HTTP keep-alive, automatic retry, and in-flight request deduplication** in the API client layer.
- **Tenant-safe two-tier cache** — in-memory LRU cache with optional Redis L2. Cache keys are scoped per-tenant (token hash + API domain) eliminating the cross-tenant data leak present in v1.
- **OAuth 2.1 support (streamable-http transport)** — the server proxies authorization, token, and dynamic client registration to the Qase authorization server, and verifies access-token JWTs locally against the upstream JWKS before forwarding them to the Qase API. Legacy opaque api-tokens continue to work. Protected-resource metadata is served per RFC 9728. This powers the hosted Qase MCP, available as the official **Qase Test Management** connector in Claude's directory (see the README).

### Fixed

- **Security: cross-tenant cache data leak eliminated.** v1 cached responses globally; v2 scopes every cache key to the authenticated tenant.

## [1.1.6]

### Added

- Support for nested substeps in `create_case`, `update_case`, and `bulk_create_cases` tools ([#42](https://github.com/qase-tms/qase-mcp-server/issues/42))

## [1.1.5]

### Fixed

- Replaced hardcoded version in console output with dynamic version from `package.json` ([#35](https://github.com/qase-tms/qase-mcp-server/issues/35))

## [1.1.4]

### Changed

- Updated `qase-api-client` from 1.1.3 to 1.1.5

### Added

- Pre-commit hook to verify version consistency across `package.json` and `server.json`

## [1.1.3]

### Changed

- Updated default headers for API clients: all requests now include `User-Agent: qase-mcp/{version}`
- Server `version` in MCP handshake now uses the auto-generated `VERSION` constant instead of a hardcoded string

## [1.1.2]

### Added

- Tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on all tools for MCP Directory compliance ([#27](https://github.com/qase-tms/qase-mcp-server/issues/27))
- Gherkin step support: `TestStepSchema` now includes `value` field for Gherkin scenarios (`Given/When/Then`)
- `LICENSE` file (MIT)
- Privacy policy URL in `server.json` manifest
- `icon.png` — Qase logo for MCP Directory listing

### Changed

- Updated `qase-api-client` from 1.1.2 to 1.1.3 (adds `steps_type` enum and `value` to TestStep in OpenAPI spec)
- Guarded `prepare` script to prevent husky failures in production installs

## [1.1.0]

### Added

- Per-request authentication: clients can pass `Authorization: Bearer <token>` to use their own Qase API token instead of the shared `QASE_API_TOKEN` environment variable (supported on both Streamable HTTP and SSE transports)
- `create_case`, `update_case`: Added `steps_type` field (`classic` / `gherkin`) ([#17](https://github.com/qase-tms/qase-mcp-server/issues/17))
- 87 schema-API contract tests to prevent future type drift between Zod schemas and SDK expectations

### Changed

- **Breaking (internal):** Replaced deprecated `qaseio` SDK with `qase-api-client` — the new auto-generated OpenAPI client for Qase API v1
- `QaseApiClient` wrapper now instantiates all 18 API classes (`ProjectsApi`, `CasesApi`, `ConfigurationsApi`, `SystemFieldsApi`, `UsersApi`, `SharedParametersApi`, etc.) instead of relying on the old `QaseApi` facade
- `list_users`, `get_user`: Now use `UsersApi` from the SDK instead of direct HTTP calls
- `list_shared_parameters`, `get_shared_parameter`: Now use `SharedParametersApi` from the SDK instead of direct HTTP calls
- `list_system_fields`: Now uses `SystemFieldsApi` from the SDK instead of direct HTTP calls
- `list_configurations`, `create_configuration_group`: Now use `ConfigurationsApi` from the SDK instead of direct HTTP calls
- `qql_search`: Updated to positional arguments `search(query, limit, offset)` per new SDK signature
- Case enum resolution (`normalizeCaseEnums`): Now fetches system fields via `SystemFieldsApi` instead of direct HTTP calls
- `create_case`, `update_case`: Enum fields (`severity`, `priority`, `type`, `layer`, `behavior`, `status`) now accept human-readable string labels instead of numeric IDs; `normalizeCaseEnums` resolves labels to IDs via system fields ([#13](https://github.com/qase-tms/qase-mcp-server/issues/13))

### Fixed

- `list_defects`: Corrected API call signature (status as single value, not array) and removed unsupported severity filter
- `list_custom_fields`: Fixed argument order — was passing `(limit, offset)` where SDK expects `(entity, type, limit, offset)`
- `list_environments`: Fixed argument order — was passing `(code, limit, offset)` where SDK expects `(code, search, slug, limit, offset)`
- `list_authors`: Fixed argument order — was passing `(limit, offset)` where SDK expects `(search, type, limit, offset)`
- `TestCaseexternalIssuesTypeEnum` → `TestCaseExternalIssuesTypeEnum`: Fixed enum name casing for the new SDK
- `upload_attachment`: Fixed "file.forEach is not a function" crash — now correctly converts base64 string or file path into the `[{name, value}]` array format expected by the SDK's multipart upload ([#14](https://github.com/qase-tms/qase-mcp-server/issues/14))
- `create_defect`, `update_defect`: `severity` now accepts human-readable labels (`blocker`, `critical`, `major`, `normal`, `minor`, `trivial`) instead of numeric IDs; converted to numbers internally ([#18](https://github.com/qase-tms/qase-mcp-server/issues/18))
- `create_run`: Changed `start_time` / `end_time` from number to string (RFC 3339 format) matching SDK type
- `qql_search`: Removed non-existent fields from response to prevent confusion
- `list_attachments`: Added default `limit=10` to prevent slow responses on accounts with large numbers of attachments

## [1.0.0] - 2025-10-08

### Added

#### Core Infrastructure

- Initial release of Qase MCP Server
- Full TypeScript implementation with strict type checking
- Comprehensive error handling with user-friendly messages
- Input validation using Zod schemas
- Tool registry system for MCP protocol integration
- Support for custom enterprise domains via `QASE_API_DOMAIN`
- Singleton API client with authentication management

#### Entity Operations (83 tools total)

**Projects Management** (6 tools)

- List, get, create, and delete projects
- Grant and revoke project access

**Test Cases** (8 tools)

- Full CRUD operations for test cases
- Bulk creation support
- External issue integration (Jira, GitHub, etc.)
- Support for test steps, attachments, and custom fields

**Test Suites** (5 tools)

- Hierarchical suite organization
- Full CRUD operations

**Test Runs** (7 tools)

- Create and manage test runs
- Complete runs and track progress
- Public link sharing support

**Test Results** (6 tools)

- Record test execution results
- Bulk result creation for performance
- Step-by-step execution tracking
- Attachment and stacktrace support

**Test Plans** (5 tools)

- Define and manage test plans
- Link test cases to plans

**Defects** (7 tools)

- Full defect lifecycle management
- Severity and status tracking
- Resolution workflow

**Milestones** (5 tools)

- Sprint and release organization
- Due date tracking

**Environments** (5 tools)

- Test environment configuration
- Link runs to environments

**Shared Steps** (5 tools)

- Reusable test step definitions
- Cross-case step sharing

**Shared Parameters** (5 tools)

- Data-driven testing support
- Reusable test data parameters

**Attachments** (4 tools)

- File upload and management
- Base64 encoding support

**Authors** (2 tools)

- Author information retrieval

**Custom Fields** (5 tools)

- Custom metadata definitions
- Support for multiple field types

**System Fields** (1 tool)

- System field configuration viewing

**Configurations** (3 tools)

- Browser, OS, device configurations
- Configuration group management

**Users** (2 tools)

- User information retrieval

#### QQL (Qase Query Language) Support

- `qql_search` tool for powerful cross-project queries
- `qql_help` tool with comprehensive syntax documentation
- QQL query builder utility for programmatic query construction
- Pre-built query examples for common scenarios:
  - Recent failures
  - Blocker defects
  - Flaky tests
  - Non-automated tests
  - Active runs
  - Tests by author/milestone

#### Testing & Quality

- 72 unit tests with Jest
- 82.48% code coverage
- Comprehensive test coverage for:
  - API client configuration
  - Error handling
  - Input validation
  - Tool registry
  - QQL helpers
- Mock utilities for testing

#### Development Tools

- ESLint configuration with TypeScript support
- Prettier code formatting
- MCP Inspector integration for debugging
- Comprehensive build system
- Test coverage reporting

#### Documentation

- Comprehensive README with installation guides
- Integration instructions for:
  - Claude Desktop
  - Cursor
  - Claude Code
- Usage examples and best practices
- QQL query examples
- Troubleshooting guide
- API reference for all 83 tools

### Technical Details

- **Language**: TypeScript 5.3+
- **Target**: ES2022
- **Package Manager**: NPM
- **Dependencies**:
  - `qaseio`: ^2.4.1 (Official Qase API client)
  - `@modelcontextprotocol/sdk`: ^1.0.4 (MCP protocol)
  - `zod`: ^3.24.1 (Runtime validation)
  - `neverthrow`: ^8.3.0 (Functional error handling)
  - `zod-to-json-schema`: ^3.24.1 (Schema conversion)
- **Dev Dependencies**:
  - `jest`: ^29.7.0 (Testing)
  - `ts-jest`: ^29.2.5 (TypeScript testing)
  - `eslint`: ^9.18.0 (Linting)
  - `prettier`: ^3.4.2 (Formatting)

### Supported Platforms

- Node.js 18+
- macOS, Windows, Linux
- Compatible with all MCP clients

### Known Limitations

- QQL search requires Business or Enterprise Qase subscription
- Some API client properties require `any` type casting due to library limitations
- Results are identified by hash, not numeric ID
- Custom fields accessed via bracket notation in QQL: `cf["Field Name"]`

[1.1.4]: https://github.com/qase-tms/qase-mcp-server/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/qase-tms/qase-mcp-server/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/qase-tms/qase-mcp-server/compare/v1.1.0...v1.1.2
[1.1.0]: https://github.com/qase-tms/qase-mcp-server/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/qase-tms/qase-mcp-server/releases/tag/v1.0.0
