# DevParser
DevParser analyzes Python, Java, JavaScript and TypeScript without executing submitted code. Use scratch analysis without saving, keep a versioned Python workspace, or save a small multi-file project. AI is optional; results are not runtime proof.

## Try the repository workflow
1. After local setup, sign in and expand **Repository workspace**. Choose files, a ZIP with relative paths, or a GitHub owner/repository and branch. Fetching a preview does not save a project. For private repositories use only a short-lived fine-grained token scoped to that repository with Contents read permission. Never paste it into source, chat or the question field.
2. Review included files and the exclusion count. Save the preview explicitly to Supabase. Default limits: 16 files, 192,000 total UTF-8 bytes, 32,000 characters per file. Use ZIP to preserve nested paths. A GitHub refresh is a new preview; check the destination project before appending.
3. Select **Analyze and save job**. Keep the page open for automatic progress, or reopen the snapshot and select the job to resume. Inspect tool statuses and click dependency or issue lines. Try two files, a.py containing "import b" and b.py containing "import a", to see a cycle candidate.
4. Ask a question with evidence only, Ollama or explicitly consented Gemini. Edit up to five files together or request a proposal. Review each diff before accepting a group as a new snapshot. Nothing pushes to GitHub.

See [project contracts and limits](docs/PROJECTS.md), [release and recovery](docs/OPERATIONS.md), [runtime review proposal](docs/RUNTIME.md) and [evaluation](docs/EVALUATION.md).

## Language selection (6.1)
With a signed-in session, GET /api/v1/languages lists implemented operations and tools. Select any registered language in scratch. Legacy single-document persistence remains Python-only; projects support all four languages. Omit language for compatibility or send {"language":"python","code":"x = 1"} to POST /api/v1/parse. Unsupported languages and checks return 422; they never fall back to Python. See [API and adapter contracts](docs/ARCHITECTURE.md).

## Java scratch analysis (6.2)
Install the Python requirements below (Tree-sitter 0.27.0, Java grammar 0.23.5). Install a compatible JDK with java on PATH (tested JDK 26.0.1). Extract [PMD 7.17.0 binary distribution](https://github.com/pmd/pmd/releases/tag/pmd_releases%2F7.17.0) under .venv/tools/pmd-bin-7.17.0 or set PMD_HOME to its root containing lib. Use only trusted distributions. Backend tests include a real PMD check.

Send authenticated POST /api/v1/analyze with {"language":"java","code":"class A { void f(){ int result=0; } }","analysis_types":["bugs","complexity"]}. Check both tree-sitter-java and pmd statuses. Parsing alone needs no JDK. Java compilation, execution and security scanning are not supported.

## Development setup (PowerShell)
Use Python 3.14, Node 26 and Docker Desktop. Run from the project root. For an isolated local project, start Docker and run:

```powershell
npx.cmd supabase start -x studio,realtime,storage-api,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
npm.cmd --prefix backend ci --ignore-scripts
npm.cmd --prefix frontend ci --ignore-scripts
```

For an existing **local** stack, check the migration list and apply pending reviewed migrations with `npx.cmd supabase migration up --local`. Do not reset existing data. Install the Java prerequisites above for PMD and readiness checks.

Copy [backend settings](backend/.env.example) to backend/.env and [frontend settings](frontend/.env.example) to frontend/.env.local if absent. Set SUPABASE_URL and VITE_SUPABASE_URL to the same project URL, and SUPABASE_PUBLISHABLE_KEY and VITE_SUPABASE_PUBLISHABLE_KEY to the matching sb_publishable_ key. Use local CLI status for local values. Never copy a secret or service-role key. Leave issuer and JWKS blank for standard Supabase defaults. Only HTTPS or loopback HTTP is supported. Do not commit local configuration.

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --no-access-log
```
In another terminal:
```powershell
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```
Open http://127.0.0.1:5173. Register, verify the email in local Mailpit (http://127.0.0.1:54324), and sign in. For password recovery use Reset password and follow the email link. For a dedicated hosted DevParser project enable email confirmation, allow only the intended site and reset URLs, use asymmetric signing (ES256 or RS256), and expose public through the Data API with explicit grants. Apply [both migrations](supabase/migrations/) in timestamp order only after review and separate authorization. Never link a shared or unrelated project. Use Supabase CLI migrations only; develop new migrations locally and test them before remote rollout.

## Verification
```powershell
.\.venv\Scripts\ruff.exe check backend
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run build
node frontend/database.test.mjs
Set-Location backend
..\.venv\Scripts\python.exe -m pytest -q
```
The database test runs in-memory PostgreSQL with a simulated auth.uid(). Separately, with local Supabase, Mailpit and the local backend running, run `node --env-file=frontend/.env.local frontend/platform.test.mjs` from the root. It uses only loopback services, creates two disposable local accounts and deletes the fixture workspace. The accounts and messages remain local. Use a fresh development stack; do not run against shared services. Run `npx.cmd supabase db advisors --type security --level info` against the local stack (no remote flag).

See [architecture and API](docs/ARCHITECTURE.md) and [milestones](docs/ROADMAP.md). Open /docs on the backend for request schemas.


<!-- to run supbase -->
<!-- npx.cmd supabase start -x studio,realtime,storage-api,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta -->


 <!-- http://127.0.0.1:54324 - mailpit -->
