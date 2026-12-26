# Repository workspace and API

Use the same Bearer token as the single-file API. All paths below are relative to `/api/v1/projects`. Responses use `{success, data, error}`. The FastAPI /docs page describes request bodies. Scratch analysis and existing Python workspaces do not require a project.

## Ingestion and storage

| Request | Input / result |
|---|---|
| POST /preview | JSON {"files":[{"path":"src/main.py","code":"import math"}]}. Returns eligible files, hashes, byte counts, duplicate paths and an exclusion count. |
| POST /zip | Raw ZIP body, not multipart. Preview only. |
| POST /github | JSON {"repository":"owner/name","branch":"main"}. Resolves a commit, reads its tree and source blobs. Returns preview, repository, branch and commit. |
| POST /snapshots | Send title and files as for preview (only path and code). Omit previous to create a project. To append a complete replacement snapshot, set previous to the current snapshot UUID. Optional origin is {repository,branch}, with commit separately. |
| GET / | Use the prefix itself without a trailing slash. Lists projects, newest first. |
| GET /{pid}/snapshots | Snapshot history. Both lists accept a zero-based page, 20 rows per page. |
| GET /snapshots/{sid} | Snapshot metadata plus authorized, revalidated source files. |
| DELETE /{pid} | Deletes the project, snapshots, source blobs, jobs and reports. Backups have their own retention. |

Preview does not write source. **Save new project** and **Append** store the complete eligible source set, not just changes. Paths are relative, NFC-normalized and case-insensitively unique. Recognized extensions are .py, .java, .js, .mjs, .cjs and .ts. Hidden paths, dependency and build directories, .min.js, .d.ts, binary/control data and likely secrets are filtered. Some invalid inputs reject the whole request. Exclusion is heuristic: inspect files before saving. Empty projects are rejected. Uploads do not consent to AI.

Default PROJECT_FILES=16 (maximum 64), PROJECT_BYTES=192000 (maximum 512000), 32,000 characters/file, 1 MiB HTTP body including JSON framing. ZIP budgets include declared uncompressed sizes and at most four times the configured file count in entries. Only stored/deflated members with at most 100:1 expansion are accepted. Paths, special files, encryption, nested archive indicators and read sizes are checked. No extraction to disk, dependency installation, hooks, builds or configuration discovery. GitHub retrieval is limited to api.github.com, GET, no redirects or ambient proxy credentials, a 3 MB transfer budget, a 30-second deadline checked between reads and 6-second HTTP timeouts. Truncated trees fail closed. Unsupported files, submodules and symlinks are not fetched as source.

For a private repository only, supply a short-lived, single-repository fine-grained GitHub token with Contents read access in X-GitHub-Token. Use TLS outside loopback. The application checks token format, **not its actual grants**. The UI clears the field on fetch; the API forwards it only to GitHub, not storage or AI. Scrub this header and Authorization from proxies and tracing. Refresh fetches a new preview; no polling or GitHub write operations. The preview identifies the fetched commit. Persisted origin is supplied by the client and is not proof that the saved contents exactly match GitHub.

## Data model

The [additive migration](../supabase/migrations/20261219000100_projects.sql) leaves Phase 5 tables untouched.

~~~mermaid
erDiagram
    AUTH_USERS ||--o{ PROJECTS : owns
    PROJECTS ||--o{ PROJECT_SOURCES : deduplicates
    PROJECTS ||--o{ SNAPSHOTS : contains
    SNAPSHOTS o|--o| SNAPSHOTS : parent
    SNAPSHOTS ||--o{ PROJECT_JOBS : indexes
    SNAPSHOTS ||--o{ PROJECT_RUNS : reviews
~~~

A file revision is a path and SHA-256 digest in a snapshot manifest. Blobs are deduplicated only within a project. The invoker RPC append_snapshot writes blobs and a complete immutable manifest transactionally. Only one root and one successor per parent are allowed. A stale parent returns 409; reload and rebase manually. Manifest hashes are JSON references, not individual foreign keys: the API looks up content inside the same project and rejects missing entries. Composite foreign keys prevent jobs, reports and parent links crossing projects.

RLS uses auth.uid() and project ownership. The publishable key is not an ownership credential. No client can edit stored source or snapshots in place through the API. Direct authenticated Data API access is also subject to RLS; owners can still submit their own metadata and job results. Treat them as user data, not tamper-proof audit evidence. Recompute static evidence for questions and revalidate patches before saving.

## Analysis and progress

1. POST /snapshots/{sid}/jobs creates a queued job. GET the same collection to list the latest ten jobs. GET /jobs/{jid} reads progress without starting work.
2. POST /jobs/{jid}/advance claims a versioned 90-second lease and analyzes one file. The UI repeats until completed, failed or cancelled. Progress is the number of persisted file records divided by the snapshot size. Results survive process restarts. After an interruption, reopen the snapshot and select the job to resume after any lease expires.
3. POST /jobs/{jid}/cancel changes its version and status. A worker already analyzing a file can finish that bounded operation but cannot overwrite cancellation. DELETE /jobs/{jid} removes the saved analysis. A version conflict can return 409; reload before retrying.

This is **client-driven**, not an always-running scheduler. Closing the browser stops further advances. A single process allows one expensive project request per account and shares MAX_ACTIVE slots with other analyses. File steps consume the static rate limit; 429 requires waiting before resuming. No Redis or Celery is needed for this scope. Unattended execution would need an independently authorized worker, durable dispatch and shared rate limits.

Each record carries a path, language, analyzer statuses, findings, symbols and references. Symbols inherit the job's snapshot ID and file metadata; entries add kind, name, range, parent and parameters/types where available. The index is JSON inside the job, not a separate graph database. Up to 300 symbols, 500 references and 200 findings per file are kept; check truncated. Completed means traversal finished, **not** that every analyzer passed. Look at individual statuses.

Imports are syntactic evidence; links to a unique plausible path or same-language symbol are inferred. Ambiguous and external targets remain unresolved. Dynamic imports, overloading, reflection, aliases and package resolution can defeat name matching. Cycle candidates use inferred import reachability only. Four outgoing modules trigger the coupling heuristic; declarations of at least 50 lines are listed. No incoming edge does not prove dead code. Equal content hashes are exact-file duplicate candidates. The browser shows the first 300 relationship rows.

## Questions and patch review

- POST /snapshots/{sid}/ask accepts question, optional focus path, provider (omit for ranges only), cloud_consent, propose and save. Example: {"question":"Which files depend on helpers.py?","focus":"helpers.py"}. Omitted save means no separate report. GET /snapshots/{sid}/runs lists ten reports per page; DELETE /runs/{rid} removes one.
- The API reparses the authorized snapshot, ranks exact file/symbol hits, direct neighbors and keywords, then selects up to five excerpts. The context uses up to 15 lines per range, 400 characters per line, limited symbols and relationships, and a 48 KB cap. No embeddings or cross-snapshot cache. Static index construction has a 45-second deadline checked between files. Large or unsupported inputs can reduce coverage.
- Gemini requires both account and request consent. Excerpts, paths, question and evidence may leave the machine. Likely credentials are blocked or redacted; detection is not comprehensive. Ollama never falls back to Gemini. The selected provider receives untrusted source as data. Structured output must cite supplied paths and lines. This checks the location, not whether an explanation is true. Findings are inferred or unverified.
- POST /snapshots/{sid}/patches accepts patches containing path, digest, changes and accepted IDs, plus optional save_proposal or apply. Changes carry line ranges, exact original, replacement, source, dependencies, rationale, risk and impact. Up to five existing files and twelve changes each. IDs and explicit dependencies are local to a file; the reviewed file group commits atomically. The UI reviews the whole group. No arbitrary file creation, removal or filesystem writes.
- The server reconstructs against the saved text, checks for overlaps, unknown IDs, missing dependencies and stale hashes, then compares static reports. Acceptance revalidates and appends one snapshot. Static warnings require human review. No build or behavior check is performed, and passing per-file checks does not establish cross-file type compatibility. Draft edits are transient until accepted. Saving a proposal or job may store source fragments.
