# Tool Reference

The Qase MCP Server exposes **62 tools** across 5 groups: Read (3), QQL (2), Write (52, including 7 review tools), Composite (3), and Meta (2).

## All tools are listed

Since 3.0.0 every tool is in the client's tool list from the first request — there is no activation step and no `notifications/tools/list_changed` to wait for. `qase_discover_tools` remains as a search over the catalogue for when the right tool's name is not known, and `qase_tool_help` returns the full documentation of a tool on demand; the descriptions in the list are deliberately short.

Every tool's schema uses "label or numeric ID" strings for Qase's configurable enum fields (`priority`, `severity`, `type`, `layer`, `behavior`, `status`, `automation` on cases); the server resolves labels against the workspace's actual system-field configuration at call time. See [Case enum values](#case-enum-values) below.

## Read tools

| Tool | Description | Key params |
| --- | --- | --- |
| `qase_get` | Get any Qase entity by type and ID. Supports field projection via `fields`. `code` is required for project-scoped entities (case, suite, run, result, plan, defect, milestone, environment, shared_step, configuration, review); optional for global entities (user, author, attachment, custom_field, shared_parameter). Cases and runs automatically request their external issue links (`external_issues` / `external_issue`); override with `include`. | `entity` (enum: case, suite, run, result, plan, defect, milestone, environment, shared_step, shared_parameter, configuration, attachment, author, user, custom_field, review), `code` (optional), `id` (number or hash string), `fields` (optional string array — pass `["*"]` for all), `include` (optional string) |
| `qase_list` | One page of records of one type, newest first by default (`order: "oldest"` reverses it). Page with `offset` = the returned `next_offset` (null on the last page). Records come back with a compact field set; `fields` names others, `["*"]` returns everything. A page is capped at about 50 KB — `truncated: true` marks a cut page. `filters` accepts only what the list endpoint supports; an unknown filter is refused with the allowed list. Cases linked to a tracker issue: `filters: {"external_issues_type": "jira-cloud", "external_issues_ids": ["PROJ-123"]}` (both together). | `entity` (case, run, result, defect, suite, milestone, plan, environment, shared_step, review, review_comment, configuration — need `code`; project, user, author, attachment, custom_field, shared_parameter, system_field — workspace-wide), `code`, `filters`, `order`, `limit` (1-100, default 25), `offset`, `fields` |
| `qase_project_context` | Get full project context in one call: project details, suites tree, milestones, environments, custom fields, and users. Cached for 5 minutes. Recommended as the first call when starting work with a project. Each collection returns its first 100 entities by default — check the `coverage` field (`{ total, loaded, truncated }` per collection) before treating a list as complete, and pass `full: true` to page through everything. | `code`, `full` (optional bool, default false) |

## QQL tools

| Tool | Description | Key params |
| --- | --- | --- |
| `qql_search` | Search entities using Qase Query Language (QQL) with powerful filtering and cross-project queries. Aggregate with `SELECT (COUNT(id)) …` instead of paging rows to count — note `SELECT` comes **first**, before the conditions. Unambiguous mistakes (`run_id` → `runId`, `run = N` → `runId`, `tag` → `tags`, `tags ~` → `tags =`, a suite id on a case → its unique title, SQL forms and a trailing `LIMIT`) are corrected before sending and reported in `corrections`; a simple `entity = "suite"` query is answered from the suites list, and cases filtered only by suite ids (`suiteId in (…)`, up to 30) from the cases list. | `query` (1-2000 chars, matching the REST limit), `limit` (optional, max 100, default 10), `offset` (optional) |
| `qql_help` | Get one section of the QQL reference. `topic` is **required** — the whole reference is large, so ask for the section you need. Read `entities` before querying an unfamiliar entity: field names are not uniform (only `case`/`defect`/`plan`/`requirement` have `created`; `run` has `started`/`ended`, `result` only `ended`). | `topic` (required enum: overview, syntax, entities, operators, functions, examples, aggregation, enumValues) |

## Write tools

<details>
<summary>Write tools (45, excluding review — see below)</summary>

| Tool | Description | Key params |
| --- | --- | --- |
| `qase_case_create` | Create a test case. | `code`, `title` (1-255 chars), `description`, `preconditions`, `postconditions`, `severity`, `priority`, `type`, `layer`, `behavior`, `automation`, `status`, `is_flaky` (all label-or-ID strings; `is_flaky` is 0=No / 1=Yes and also accepts a boolean), `is_muted` (boolean), `suite_id`, `milestone_id`, `steps` (array, supports nesting; a step may reference a shared step via `shared` — the shared step hash — instead of `action`), `steps_type` (enum: classic, gherkin), `tags`, `attachments`, `custom_field` |
| `qase_case_update` | Change an existing test case by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `description`, `preconditions`, `postconditions`, `severity`, `priority`, `type`, `layer`, `behavior`, `automation`, `status`, `is_flaky` (all label-or-ID strings; `is_flaky` is 0=No / 1=Yes and also accepts a boolean), `is_muted` (boolean), `suite_id`, `milestone_id`, `steps` (array, supports nesting; a step may reference a shared step via `shared` — the shared step hash — instead of `action`), `steps_type` (enum: classic, gherkin), `tags`, `attachments`, `custom_field` — all fields except `id` and `code` optional |
| `qase_case_bulk_create` | Create up to 100 test cases in a single request. Use instead of calling `qase_case_create` repeatedly when importing or generating several cases at once. Enum fields accept labels or numeric IDs. Creates only — use `qase_case_update` to change a case. Returns the IDs of the created cases in submission order. | `code`, `cases` (array, 1-100 — same fields as `qase_case_create`, including `shared` step references) |
| `qase_case_delete` | Delete a test case by project code and case ID. | `code`, `id` |
| `qase_defect_create` | Create a defect. | `code`, `title` (1-255 chars), `actual_result`, `severity` (enum, see [below](#case-enum-values)), `status` (enum: open, in_progress, resolved, invalid), `tags`, `attachments`, `custom_field` |
| `qase_defect_update` | Change an existing defect by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `actual_result`, `severity` (enum, see [below](#case-enum-values)), `status` (enum: open, in_progress, resolved, invalid), `tags`, `attachments`, `custom_field` — all fields except `id` and `code` optional |
| `qase_defect_delete` | Delete a defect by project code and defect ID. | `code`, `id` |
| `qase_run_create` | Create a test run. | `code`, `title` (1-255 chars), `description`, `environment_id`, `milestone_id`, `plan_id`, `cases` (case ID array), `tags`, `is_autotest`, `start_time`/`end_time` (RFC3339), `custom_field` |
| `qase_run_update` | Change an existing test run by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `description`, `environment_id`, `milestone_id`, `plan_id`, `cases` (case ID array), `tags`, `is_autotest`, `start_time`/`end_time` (RFC3339), `custom_field` — all fields except `id` and `code` optional |
| `qase_run_complete` | Mark a test run as complete. | `code`, `id` |
| `qase_run_delete` | Delete a test run. | `code`, `id` |
| `qase_result_record` | Record one or more test results into a run through Qase API v2, the way the Qase reporters do. A single entry uses the single-result endpoint, several use bulk. Every result needs `case_id` or `title` (the test's name); with only `case_id` the case's own title is used. With the project's "update cases from results" setting on, the case takes the title, steps and fields sent here. Without `case_id` a case is found or created by title when the project auto-creates cases from results. **At most 200 results per call**; a longer list is refused before anything is written (results are append-only, so a half-written batch could not be unwound). Each result gets an idempotency `id` unless one is passed. On a self-hosted Qase without API v2 the call falls back to v1. | `code`, `run_id`, `results` (array, 1-200) — each result: `title` (required), `status` (result status slug, built-in or the workspace's own), `case_id`, `comment`, `stacktrace`, `time_ms`, `defect` (bool), `attachments`, `steps` (array: `action`, `status`, `expected_result`, `input_data`, `comment`, `attachments`, nested `steps`), `fields` (case fields by name; custom fields by title, option slugs comma-separated), `custom_field` (by custom field ID), `params`, `param_groups`, `suite` (suite path for a new case), `id` |
| `qase_result_delete` | Delete a test result by run ID and result hash. | `code`, `run_id`, `hash` |
| `qase_suite_create` | Create a test suite. | `code`, `title` (1-255 chars), `description`, `preconditions`, `parent_id` (for nesting) |
| `qase_suite_update` | Change an existing test suite by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `description`, `preconditions`, `parent_id` (for nesting) — all fields except `id` and `code` optional |
| `qase_suite_delete` | Delete a test suite. If `delete_cases` is true, removes all cases in the suite; if false or omitted, cases are moved to the parent suite. | `code`, `id`, `delete_cases` (optional bool) |
| `qase_milestone_create` | Create a milestone. | `code`, `title` (1-255 chars), `description`, `status` (enum: active, completed), `due_date` (Unix timestamp) |
| `qase_milestone_update` | Change an existing milestone by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `description`, `status` (enum: active, completed), `due_date` (Unix timestamp) — all fields except `id` and `code` optional |
| `qase_milestone_delete` | Delete a milestone by project code and milestone ID. | `code`, `id` |
| `qase_plan_create` | Create a test plan. | `code`, `title` (1-255 chars), `description`, `cases` (case ID array) |
| `qase_plan_update` | Change an existing test plan by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `description`, `cases` (case ID array) — all fields except `id` and `code` optional |
| `qase_plan_delete` | Delete a test plan by project code and plan ID. | `code`, `id` |
| `qase_shared_step_create` | Create a shared step. | `code`, `title` (1-255 chars), `steps` (array: `action`, `expected_result`, `data`, `attachments`) |
| `qase_shared_step_update` | Change an existing shared step by `hash`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `hash`, `title` (1-255 chars), `steps` (array: `action`, `expected_result`, `data`, `attachments`) — all fields except `hash` and `code` optional |
| `qase_shared_step_delete` | Delete a shared step by project code and hash. | `code`, `hash` |
| `qase_environment_create` | Create a environment. | `code`, `title` (1-255 chars), `description`, `slug`, `host` |
| `qase_environment_update` | Change an existing environment by `id`. Only the fields passed are sent; a call with nothing to change is refused. | `code`, `id`, `title` (1-255 chars), `description`, `slug`, `host` — all fields except `id` and `code` optional |
| `qase_environment_delete` | Delete a test environment by project code and environment ID. | `code`, `id` |
| `qase_attachment_upload` | Upload one or more files and get back their hashes, which every `attachments` field accepts. This is the only way to obtain such a hash — the endpoint needs `multipart/form-data`, which no other tool sends. Pass `files` to send several in a single request; hashes come back in the same order. Use `file_base64` whenever the server is not on the same machine as the file, including the hosted connector, where it is the only option. **Qase accepts at most 20 files, 32 MB per file and 128 MB per request** — a request over any of those is refused before anything is uploaded, so split it across calls. A 507 from the API means the team account is out of attachment storage. | `code`, `files` (array, 1-20 — each: `filename`, `file_base64`, `file_path`); or the single-file form: `filename`, `file_base64` (base64 content), `file_path` (absolute path, local servers only), `file` (deprecated alias accepting either) |
| `qase_attachment_delete` | Delete an attachment by its hash. | `hash` |
| `qase_external_issue_link` | Link or unlink test cases and test runs to issues in an external tracker (Jira Cloud or Jira Server). A case can be linked to several issues; a run can have only one link, and attaching a new issue replaces the previous one. Detaching a run clears its link. Read linked issues back with `qase_get`. | `code`, `entity` (enum: case, run), `action` (enum: attach, detach), `type` (enum: jira-cloud, jira-server), `links` (array: `id`, `issues` — issue keys such as `PROJ-1234`) |
| `qase_result_update` | Change a result already recorded in a run — status, comment, stack trace, time, step results, attachments. | `code`, `run_id`, `hash`, `status` (in_progress, passed, failed, blocked, skipped), `comment`, `stacktrace`, `time_ms`, `defect`, `steps`, `attachments` |
| `qase_run_publicity` | Turn a run's public report link on or off; returns the URL when turned on. | `code`, `id`, `public` (boolean) |
| `qase_project_access_grant` | Give a workspace user access to a project. Asks for confirmation; a client that cannot show a confirmation prompt cannot grant access. | `code`, `member_id` (user ID) |
| `qase_project_access_revoke` | Take a user's access to a project away; their records stay. | `code`, `member_id` (user ID) |
| `qase_shared_parameter_create` | Create a shared parameter — a named set of values parameterised cases reuse. | `title`, `type` (single, group), `parameters` (array: `title`, `values`), `is_enabled_for_all_projects`, `project_codes` |
| `qase_shared_parameter_update` | Change a shared parameter by ID; `parameters` replaces the whole set. | `id` (UUID), `title`, `parameters`, `is_enabled_for_all_projects`, `project_codes` |
| `qase_shared_parameter_delete` | Delete a shared parameter by ID. Asks for confirmation. | `id` (UUID) |
| `qase_configuration_group_create` | Create a configuration group (e.g. Browser) in a project. | `code`, `title` |
| `qase_configuration_create` | Add a configuration (e.g. Chrome) to a group. | `code`, `group_id`, `title` |
| `qase_project_create` | Create a project. The code must be unique in the workspace and cannot be changed afterwards. | `title`, `code`, `description`, `access` (all, group, none), `group`, `settings` |
| `qase_project_delete` | Delete a whole project with everything in it. Cannot be undone; asks for confirmation. | `code` |
| `qase_custom_field_create` | Create a workspace-wide custom field. `entity` (case, run, defect) and `type` are fixed once created. | `title`, `entity`, `type`, `value` (options), `placeholder`, `default_value`, `is_filterable`, `is_visible`, `is_required`, `is_enabled_for_all_projects`, `projects_codes` |
| `qase_custom_field_update` | Change a custom field by ID; what you leave out is kept. | `id`, the fields of `qase_custom_field_create` except `entity` and `type` |
| `qase_custom_field_delete` | Delete a custom field from every project, with its values. Cannot be undone; asks for confirmation. | `id` |

</details>

To insert a shared step into a test case, pass its hash as `shared` on a step object in `qase_case_create`, `qase_case_update` or `qase_case_bulk_create`: `{"steps": [{"shared": "<hash>"}]}`. `action` is not required for such a step, and nesting is supported. The read side of the API reports the link as `shared_step_hash`; that spelling is accepted on write too and is translated automatically.

### Review tools

Test case review is the pull-request workflow for test cases: an author proposes a new case or a change to an existing one, reviewers approve or request changes, and merging applies the proposal. Every tool that writes a review or a comment requires **"Test case review" to be enabled in the project settings** — otherwise the call fails, and the error points at that setting. Reading reviews and comments works without it.

**Scope**: the public API covers authoring and comments. **Approving, requesting changes, merging, and declining have no API endpoints** — they exist only in the Qase UI (which does emit webhooks). No tool here can perform them; read the current state with `qase_list` (`entity: "review"`) or `qase_get`.

| Tool | Description | Key params |
| --- | --- | --- |
| `qase_review_create` | Open a review. With `case_id` it proposes changes to an existing case (an `edit` review — send only the fields that change); without it, a new-case draft (a `create` review — `title` required). Case fields are named and normalised exactly as in `qase_case_create`. Returns `{ review_id, type, case_id, status }`. | `code`, `case_id` (optional), `reviewers` (optional), plus any `qase_case_create` case field |
| `qase_review_update` | Change the proposal, reassign reviewers, or both. **Changing the proposal resets every approval already given**; updating only `reviewers` keeps them. The result reports `approvals_reset`. | `code`, `id`, `reviewers` (optional — replaces the list; `[]` removes everyone), plus any case field |
| `qase_review_delete` | Delete a review. Merged reviews cannot be deleted. This removes the proposal — it does **not** decline it, which is UI-only. | `code`, `id` |
| `qase_review_bulk_create` | Open several reviews at once. The API validates the batch as a whole, so one invalid item rejects all of them; items missing a required `title` are caught locally before anything is sent. Returns a flat `review_ids` list (the API nests them as `items[].review_id`). | `code`, `reviews` (array, min 1 — same fields as `qase_review_create` without `code`) |
| `qase_review_comment_create` | Add a comment to an open review, as the owner of the API token. It does **not** approve or decline the review. Returns the comment with its `hash`. | `code`, `review_id`, `content` (Markdown, up to 5000 characters), `attachments` (optional — up to 10 hashes from `qase_attachment_upload`) |
| `qase_review_comment_update` | Change the text or the attachments of a comment. Only the fields you pass change. Only the author of the comment can edit it. | `code`, `review_id`, `hash`, `content` (optional), `attachments` (optional — replaces the list; `[]` removes all) |
| `qase_review_comment_delete` | Delete a comment. Only its author or the workspace owner can do it. | `code`, `review_id`, `hash` |

Reviewers are **author UUIDs**, not user IDs (`qase_get { entity: "author" }` or `qase_list { entity: "author" }`). Email addresses are accepted and resolved to UUIDs. A review cannot be reviewed by its author, and the review is created by whoever owns the API token — so that person cannot appear in `reviewers`; leave the list empty and assign in the UI if needed.

Read a single review, including its `proposed_case`, with `qase_get { entity: "review", code, id }`. Its comments are not part of the record.

Read the comments of a review with `qase_list { entity: "review_comment", code, filters: { "review_id": 12 } }`. `review_id` is required. Newest comments come first, each with its attachments.

## Composite tools

Composite tools chain several underlying operations into one call, so an agent avoids multi-step round-trips for common workflows.

| Tool | Description | Key params |
| --- | --- | --- |
| `qase_ci_report` | Report CI/CD test results in one call: creates a run, records all results through Qase API v2, and optionally completes the run. Replaces the 3-4 step manual workflow of create_run → record results → complete_run. **Batches larger than 200 are split across requests automatically**, up to 2000 results in one report; beyond that, report the suite as several runs. The run is opened on the cases the results name. If a batch fails part way the error names the run that exists and how many results reached it, so the rest can be recorded with `qase_result_record` rather than by repeating this call, which would create a second run. | `code`, `title` (1-255 chars), `environment_id` (optional), `results` (array, 1-2000, same shape as in `qase_result_record`: `case_id` or `title`), `complete` (default true), `is_autotest` (default true) |
| `qase_regression_run` | Set up a regression test run in one call. Accepts case selection by suite IDs, explicit case IDs, or plan ID. Creates the run and adds all matching cases. Replaces the multi-step workflow of find cases → create run → add cases. | `code`, `title` (1-255 chars), `description`, `environment_id`, `milestone_id`, `plan_id`, `suite_ids` (array), `include_cases` (array) |
| `qase_triage_defect` | Create a defect from a test failure. `title`, `actual_result`, and `severity` are all required by the API. The API offers no way to attach runs or results to a defect — the `runs`/`results` arrays seen on a defect are populated by the test runner when a result is reported as a defect — so reference failing results in `actual_result` instead. (`run_id` and `failed_result_ids` were removed in 2.1.0: they were accepted and ignored.) | `code`, `title` (1-255 chars), `actual_result` (required), `severity` (required, enum, see [below](#case-enum-values)), `description`, `tags`, `attachments`, `custom_field` |

## Removed tools

Deprecated in 3.4.0, stopped running in 4.0.0, and left the tool list in 4.1.0. A call to one now fails as an unknown tool; use the tool in the right column.

| Removed | Use instead |
| --- | --- |
| `qase_case_upsert` | `qase_case_create` / `qase_case_update` |
| `qase_defect_upsert` | `qase_defect_create` / `qase_defect_update` |
| `qase_run_upsert` | `qase_run_create` / `qase_run_update` |
| `qase_suite_upsert` | `qase_suite_create` / `qase_suite_update` |
| `qase_milestone_upsert` | `qase_milestone_create` / `qase_milestone_update` |
| `qase_plan_upsert` | `qase_plan_create` / `qase_plan_update` |
| `qase_shared_step_upsert` | `qase_shared_step_create` / `qase_shared_step_update` |
| `qase_environment_upsert` | `qase_environment_create` / `qase_environment_update` |
| `qase_custom_field_upsert` | `qase_custom_field_create` / `qase_custom_field_update` |
| `qase_review_list` | `qase_list` with `entity: "review"` (same filters) |
| `qase_api` | the dedicated tool for the endpoint — `qase_list`, `qase_get`, a `_create` / `_update` / `_delete` tool, or one of the tools added in 3.4.0. An endpoint no tool covers is not reachable through this server. |

## Meta

| Tool | Description | Key params |
| --- | --- | --- |
| `qase_discover_tools` | Search the tool catalogue by what you are trying to do and get back the matching tools with their descriptions. Every tool is already listed and callable; use this when you do not know which one fits. | `query` (optional, matches tool name/description), `category` (optional enum: read, write, delete, composite, all) |
| `qase_tool_help` | The full documentation of one tool — argument semantics, limits, what cannot be undone, which tool to use instead. Descriptions in the tool list are deliberately short; read this before calling a tool for the first time in a session. | `tool` (the tool name exactly as listed) |

## Case enum values

Test case enum fields (`priority`, `severity`, `type`, `layer`, `behavior`, `status`, `automation`) are **workspace-configurable system fields**, not fixed literals in the tool schema — each Qase workspace can rename/reorder its own options. Tool calls accept either the field's label (e.g. `"high"`, `"blocker"`), its slug, or its numeric ID as a string; the server resolves the value against the workspace's live system-field configuration (fetched from the Qase API and cached for 5 minutes — see `src/utils/case-enums.ts`) before sending the request.

The `automation` field is the one exception with a fixed, documented mapping (translated internally to the API's `isManual`/`isToBeAutomated` fields for cases, and to `is_manual`/`is_to_be_automated` for review proposals, which is what the review endpoint expects):

| Value | Meaning |
| --- | --- |
| `0` | Manual (not automated) |
| `1` | To be automated |
| `2` | Automated |

`priority` has a conventional (but still workspace-configurable) numeric mapping:

| Value | Meaning |
| --- | --- |
| `0` | Not set |
| `1` | High |
| `2` | Medium |
| `3` | Low |

These fields take fixed values, not the workspace's system fields:

- **Defect `severity`** (`qase_defect_create`, `qase_defect_update`, `qase_triage_defect`): `undefined`, `blocker`, `critical`, `major`, `normal`, `minor`, `trivial`.
- **Defect `status`** (`qase_defect_create`, `qase_defect_update`): `open`, `in_progress`, `resolved`, `invalid`.
- **Result step `status`** (`qase_result_record`, `qase_ci_report`): `passed`, `failed`, `blocked`, `skipped`, `in_progress`, `invalid`. The result's own `status` is not fixed: it takes a status slug or title — `passed`, `failed`, `blocked`, `skipped`, `invalid`, or one the workspace added (`qase_list` with `entity: "system_field"`, field `result_status`).
- **Milestone `status`** (`qase_milestone_create`, `qase_milestone_update`): `active`, `completed`.
