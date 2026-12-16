# Phase 4 architecture
The browser owns a transient Monaco document. Its Python grammar and editor worker are bundled locally. Refreshing clears edits. Typing does not send source anywhere or execute it.

React checks GET /api/v1/health through Axios. Vite proxies /api to FastAPI (default http://127.0.0.1:8000). A same-origin path avoids CORS setup; a future production host must forward that path. FastAPI uses Pydantic to publish and enforce the health response contract. Health means the process responds, not that any analysis engine exists.

## Static analysis
Analyze Python sends the current snapshot only on demand. POST /api/v1/parse accepts language (python) and code. POST /api/v1/analyze additionally accepts analysis_types: a nonempty list of bugs, complexity and/or security. Omit it for all checks.

FastAPI caps request bodies at 64 KiB and source at 32,000 characters. Oversized bodies return 413; invalid fields return 422. Three concurrent pipelines per API process may run. Each stage receives stdin in a fresh temporary working directory with fixed arguments and an eight-second timeout. Python isolated mode excludes the current directory and user site. Only trusted installed tools and plugins should be present in the virtual environment. This is not an OS sandbox.

AST returns one-based locations and structural depth. Syntax errors are report data (HTTP 200); dependent checks are skipped. Parser failures return 503 or 504. Other failures preserve successful results: inspect data.statuses even when success is true. Passed means the tool ran, not that there were no findings. Ruff emits JSON without applying edits; Radon measures paths and maintainability, not Big-O. Bandit reports rule metadata rather than raw snippets. No source is stored by the application. Editing invalidates the displayed report.

## Local setup (PowerShell, from repository root)
```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --reload
```

In another terminal:
```powershell
cd frontend
npm ci
npm run dev
```

Open the URL printed by Vite. Type Python into the editor and confirm the API reports Connected. Stop FastAPI, click Check connection, then restart and retry; the editor should retain its contents.

Copy the frontend .env.example to .env.local to override API_TARGET and restart Vite. No credentials are required.

## Checks
From backend run `..\.venv\Scripts\python.exe -m pytest`. From the project root run `.venv\Scripts\ruff.exe check backend`. From frontend run `npm run lint`, `npm run typecheck` and `npm run build`.



## Optional AI (Python 3.14)
GET /api/v1/providers reports configuration, not verified connectivity. Set backend process environment variables before launching Uvicorn. No dotenv loader is required. Restart the backend and reload the UI after changes.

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
