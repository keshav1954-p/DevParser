# DevParser architecture
The browser owns a transient Monaco document. Language grammars and the editor worker are bundled locally. The separate [repository workspace](PROJECTS.md) keeps per-file drafts against an immutable snapshot. Refreshing clears edits. Typing does not send source anywhere or execute it.

React checks GET /api/v1/health through Axios. Vite proxies /api to FastAPI (default http://127.0.0.1:8000). A same-origin path avoids CORS setup; a future production host must forward that path. FastAPI uses Pydantic to publish and enforce the health response contract. Health means the process responds, not that any analysis engine exists.

## Language adapters (6.1)
GET /api/v1/languages requires a bearer token. Python-only example (6.1; live catalog also includes Java, JavaScript and TypeScript):

~~~json
{"success":true,"data":[{"language":"python","parser":"ast","analysis_types":{"bugs":"ruff","complexity":"radon","security":"bandit"},"operations":["parse","analyze","explain","review","refactor","apply","validate"]}],"error":null}
~~~

The catalog describes implemented functionality, not tool health or provider availability. Check /api/v1/providers separately. Review uses the explain route with task=review. Validation is static, not runtime verification.

[The registry](../backend/app/languages.py) uses exact IDs and trusted callables, never user-specified plugins. Source requests default to python. Each adapter accepts Source for structure or Request for selected checks, returns a Report keyed by its parser and tools, and registers only supported optional handlers. Omitted analysis_types selects all adapter checks. Unsupported languages, operations and mixed selections return 422 rather than a partial pass. A parse-only adapter advertises no analyze operation. Test fixtures do not register production languages.

Reports identify language, share Finding and Node records, retain Python metrics, and optionally carry named scalar language_metrics. Lines and diagnostic start columns are one-based Unicode character positions, not UTF-8 bytes. Bandit offsets are converted before reporting. Frontend navigation uses lines; precise Monaco columns would require UTF-16 conversion. Internal refactoring edit coordinates are unchanged.

Legacy workspace revisions, the single-file upload API and default language preference remain Python-only. Project persistence uses a separate additive migration. The backend derives project languages from authorized snapshot paths.

## Java adapter (6.2)
The existing parse, analyze, explain (including review), refactor, refactor/apply and validate POST routes accept language=java in JSON. Omit revision_id: the single-file database remains Python-only. No migration. Java security checks are unsupported (422). Parse success means only a structural parse, not type checking, compilation or behavioral equivalence.

The trusted Python worker parses UTF-8 in isolated mode (8 seconds). Nodes retain one-based lines and columns, exclusive end columns, parent scope, declaration types and modifiers. Exact repeated method bodies with multiple named children are duplication candidates, not proof of redundancy. Method counts and symbol depth are structural metrics; PMD complexity rules report threshold violations, not Big-O or complete per-method scores.

PMD reads a temporary Input.java with fixed rule IDs, trusted classpath, one thread, 256 MiB heap and a 15-second timeout. No submitted build, class files, plugins or dependency installation. Missing or incomplete PMD results are failed or timed out, not clean. Single-file type resolution is limited. These resource controls are not a hostile-code sandbox.

AI uses the Java report and numbered source; Gemini input masks comments and literals and omits raw node text. Redaction is not a guarantee. Java plans require an AI provider for edits; PMD never modifies source. Review original hashes, exact line patches and potential interface changes. Validation rechecks candidates statically and flags source changes as unverified.

## JavaScript and TypeScript (6.3)
The [script adapter](../backend/app/scripts.py) runs a trusted [Node worker](../backend/app/scripts.cjs) in a fresh directory with a 15-second deadline and 224 MiB V8 old-space limit. TypeScript builds the source tree. ESLint uses in-memory rules, no inline overrides or project config, and the pinned TypeScript parser/plugin where appropriate. No project install, build, script, emit, library lookup or module resolution occurs. Selected diagnostics cover local mismatches, not whole-project type safety. Missing globals may be environment-specific. Complexity is a threshold check, not an algorithmic estimate.

Scratch supports parse and analyze (bugs and complexity). Unsupported operations return 422. The project patch route can still compare static reports for script files. See [project data flow and API](PROJECTS.md) and the [runtime boundary](RUNTIME.md).

## Python static analysis
Analyze Python sends the current snapshot only on demand. POST /api/v1/parse accepts language (python) and code. POST /api/v1/analyze additionally accepts analysis_types: a nonempty list of bugs, complexity and/or security. Omit it for all checks.

FastAPI caps request bodies at 64 KiB and source at 32,000 characters. Oversized bodies return 413; invalid fields return 422. Three concurrent pipelines per API process may run. Each stage receives stdin in a fresh temporary working directory with fixed arguments and an eight-second timeout. Python isolated mode excludes the current directory and user site. Only trusted installed tools and plugins should be present in the virtual environment. This is not an OS sandbox.

AST returns one-based locations and structural depth. Syntax errors are report data (HTTP 200); dependent checks are skipped. Parser failures return 503 or 504. Other failures preserve successful results: inspect data.statuses even when success is true. Passed means the tool ran, not that there were no findings. Ruff emits JSON without applying edits; Radon measures paths and maintainability, not Big-O. Bandit reports rule metadata rather than raw snippets. Scratch analysis is transient; explicit workspace saves persist source. Editing invalidates the displayed report.

## Local setup (PowerShell, from repository root)
```powershell
npm.cmd --prefix backend ci --ignore-scripts
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --reload --reload-dir backend/app --no-access-log
```

In another terminal:
```powershell
cd frontend
npm ci
npm run dev
```

Open the URL printed by Vite. Type Python into the editor and confirm the API reports Connected. Stop FastAPI, click Check connection, then restart and retry; the editor should retain its contents.

Copy the frontend .env.example to .env.local to override API_TARGET and restart Vite. Supabase configuration is required for authenticated operations; see the root README.

## Checks
From backend run `..\.venv\Scripts\python.exe -m pytest`. From the project root run `.venv\Scripts\ruff.exe check backend`. From frontend run `npm run lint`, `npm run typecheck` and `npm run build`.



## Optional AI (Python 3.14)
GET /api/v1/providers reports configuration, not verified connectivity. Set backend process environment variables before launching Uvicorn. The backend also loads backend/.env without overriding process variables. Restart the backend and reload the UI after changes.

- Ollama: set OLLAMA_MODEL to an installed structured-output model served at 127.0.0.1:11434. Use a local model, not a cloud-backed tag.
- Gemini: set GEMINI_MODEL to a structured-output model ID without models/ and GEMINI_API_KEY via a secret manager or the backend environment. Never put keys in Vite. Cloud requests can incur charges.
- AI_TIMEOUT_SECONDS: HTTP operation timeout, default 60, maximum 180.

POST /api/v1/explain accepts code, provider (ollama or gemini), level (beginner, intermediate, advanced), task (explain or review), and cloud_consent (required true for Gemini). The static analyze route never calls AI. Each AI action recomputes all static evidence for the exact submitted snapshot. Syntax errors stop dispatch. Missing analyzer evidence is disclosed through statuses. No provider fallback.

Gemini receives numbered source with strings and comments masked and selected identifier patterns redacted, plus compact static evidence. This can obscure semantics and does not guarantee anonymity. Local requests include original code. Neither instruction separation nor schema checks prove model claims correct. Review evidence manually. Responses are bounded to 128 KiB transport and 48,000 bytes of generated JSON. Function names and lines must match the AST. Other citations must fall within the source. Exact static duplicates are filtered, not semantic paraphrases.

Automated tests use mocked providers. Evaluate a configured model separately against the controlled cases before relying on its reasoning. Check trigger, cited lines, explanation and false positives on guarded inputs.

## Refactoring API
All routes use POST, JSON, and the success/data/error envelope. Start with:

    /api/v1/refactor
    {"code":"import os\nprint(1)\n","mode":"balanced"}

Optional selected is an array of finding IDs from analysis of that exact snapshot. Conservative requires selection and rejects signature changes. Balanced defaults to non-overlapping single-edit safe Ruff fixes. Aggressive raises AI risk to high. For deeper changes add provider (ollama or gemini), instructions and optionally ai_findings from a matching review. Gemini requires cloud_consent true. Never include credentials in instructions. Gemini cannot patch masked lines. If AI fails, warnings explain the fallback to deterministic changes only, never another provider.

The changes array is the plan. Each item includes exact line fragments with terminators, one-based inclusive bounds, related findings, source, risks, assumptions and dependencies. Changes are checked against the original and applied bottom-up in memory. Diff is unified text; Monaco compares both complete snapshots. The revision is a SHA-256 freshness check, not proof of authorship. Clients must supply the current original, not the last preview.

    /api/v1/refactor/apply
    {"code":"import os\nprint(1)\n","revision":"<data.revision>","changes":[],"accepted":[]}

Replace changes with the complete returned data.changes array and accepted with included IDs, e.g. ["ruff-0"]. Send all dependencies together. Missing dependencies, conflicting selections or stale source return 409. Invalid syntax blocks application (422). No endpoint writes to disk. The browser confirms replacement separately and keeps a restore snapshot until reload or another apply.

    /api/v1/validate
    {"code":"def f(x=1): return x","candidate":"def f(x=2): return x"}

Validation compares two independent static reports. Compare tool statuses before interpreting results. Finding counts are matched by tool, rule and description, ignoring line shifts; identical diagnostics can mask moved issues. AST fingerprints flag signature, import, return, exception, call, assignment, condition and statement-order changes. These are heuristic risks, not semantic equivalence. Radon aggregate is ComplexityVisitor.total_complexity (module plus function and class contributions); maximum depth uses extracted AST entries. Neither measures Big-O. Runtime verification is always not performed.

Source limit: 32,000 characters per version. Body limit: 64 KiB for planning, 256 KiB for apply and validate. AI output limit: 48,000 bytes. Use smaller excerpts for large batches. See /docs for typed schemas.

## Authentication and persistence
See [setup](../README.md). The Supabase JS SDK alone owns browser sessions, refresh and recovery. The account boundary remounts all state when identity changes. The authenticated Axios client rechecks identity on each request and sends the current Bearer token only to same-origin API paths. Deploy behind the same HTTPS origin with /api forwarded to FastAPI. No cross-origin browser access is granted by FastAPI. Health is public. Protected endpoints use PyJWT, an asymmetric allowlist, issuer, audience, expiry, subject and authenticated role. Cached JWKS expires in five minutes; unknown signing keys trigger lookup. No legacy shared-secret acceptance. A signed JWT can remain valid until expiration after logout.

FastAPI forwards the token plus the publishable key in a per-request HTTP call. There is no shared mutable session. RLS checks auth.uid() and workspace membership. Column grants exclude server IDs, hashes, sequence numbers, timestamps and ownership. Revisions are append-only; only workspace deletion removes snapshots. Private runs are deletable, not editable. Usage is append-only. User-scoped Data API clients can submit their own report and telemetry content, so these records are not trusted audit or billing evidence. Enforcement does not rely on usage rows.

~~~mermaid
erDiagram
    AUTH_USERS ||--o{ WORKSPACES : owns
    AUTH_USERS ||--o| PREFERENCES : configures
    AUTH_USERS ||--o{ USAGE_EVENTS : records
    WORKSPACES ||--o{ REVISIONS : contains
    REVISIONS o|--o{ REVISIONS : parent
    REVISIONS ||--o{ RUNS : analyzed
    REVISIONS o|--o{ RUNS : resulting
~~~

Analysis and refactoring share one runs table to provide a single paginated timeline. Composite foreign keys enforce workspace consistency. The save_revision invoker RPC and trigger lock the owning workspace, check the parent against the latest revision, compute SHA-256 over UTF-8, allocate a revision number, and optionally insert the accepted run in one transaction. Conflicts return 409. Reload before retrying; never silently replace another user's or tab's work.

## API additions (prefix /api/v1)
- GET /users/me, GET /usage, GET/PATCH /preferences. History and Gemini permission default off. Usage is best effort and contains operational metadata only.
- POST /workspaces with name, description, code and filename; GET /workspaces; GET/PATCH/DELETE /workspaces/{id}. GET includes current snapshot. PATCH accepts name and description.
- GET/POST /workspaces/{id}/revisions; send parent_revision_id, code, filename and change_summary. GET /revisions/{id}; POST /revisions/{id}/restore?parent=current-id creates a new revision.
- GET /history with optional workspace_id, analysis_type, since and until (UTC dates); GET/DELETE /history/{id}. Lists use zero-based page, 20 entries per page. Historical JSON is read-only and never presented as current analysis.
- POST /upload?filename=example.py expects raw UTF-8 bytes, not multipart. No file is written. Binary/control data and unsafe names are rejected. Invalid Python syntax can be edited before parsing.
- Existing analysis POSTs accept revision_id and optional workspace_id query parameters. The backend verifies ownership and exact content; no revision means no report. save_history overrides the account default for that request. On /refactor/apply use save_revision=true to commit the candidate, mode and origin for report metadata. X-Revision-Id identifies the saved result. Scratch changes are not auto-saved.
- Errors: 401 missing/invalid identity, 403 denied or cloud permission missing, 404 hidden or absent record, 409 stale revision, 413 too large, 422 invalid input, 429 limited, 503 backend dependency unavailable.

## Privacy and operational limits
Loading a file does not consent to storage or AI. Explicit saves include all source and may include credentials. Saving history stores results and potentially patches, source fragments and AI text. Disabling history stops future default saves, not earlier records. Delete a report or delete its workspace and all revisions. Account deletion cascades; backups may retain data until the Supabase project's backup window expires. Local inference is distinct from remote storage. Do not log HTTP bodies, Authorization headers, query strings or credentials at proxies.

Per-user rolling 60-second limits and concurrent operation slots are per backend process, not distributed. Deploying multiple replicas needs shared enforcement. No public deployment, runtime execution or OAuth is enabled. See [operations](OPERATIONS.md) for readiness and deployment constraints.
