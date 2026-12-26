# DevParser release and recovery notes

Status: local preparation only. No remote migration, public deployment or paid service creation. [CI](../.github/workflows/checks.yml) builds and tests; it does not publish. Do not use real user data in CI.

## Environments and dependencies

- Development: follow the [README](../README.md). Use a dedicated local Supabase stack with Mailpit. Keep PMD outside the repository source tree, in the documented virtual environment tools directory or PMD_HOME. The Python backend also needs Node and the backend npm dependencies.
- Test: use synthetic fixtures and local PostgreSQL. Run both suites, lint, TypeScript, Vite build, in-memory SQL tests and the optional two-user loopback integration script. Never point that script or its backend at production. Use the pinned npm lockfiles and direct Python versions. Transitive Python packages, OS packages and base-image tags are not fully locked; review them and record the tested image digest before release.
- Staging/production: use separate projects, signing keys, secrets and email delivery settings. Configure exact HTTPS callback URLs, asymmetric JWT signing and a same-origin TLS proxy routing /api to the application. Serve the frontend dist directory statically. Set only the public URL, publishable key and /api path at frontend build time. Do not copy local configuration into images. Inject secrets at runtime. Restrict API docs and readiness probes at the proxy as appropriate.

## Build and verification

From the repository root with Docker Desktop running:

~~~powershell
npm.cmd --prefix frontend ci --ignore-scripts
npm.cmd --prefix frontend run build
docker build -t devparser-local:phase6 backend
Get-Content -Raw backend/tests/container_smoke.py | docker run --rm -i --network none --read-only --cap-drop ALL --memory 1g --pids-limit 128 --tmpfs /tmp:rw,nosuid,size=64m devparser-local:phase6 python -
~~~

If a Windows security policy prevents reading cache directories during context enumeration, use a clean checkout or create a source-only build context from the backend Dockerfile, requirements.txt, package.json, package-lock.json, and app/*.py and app/*.cjs. Never include local environment files. The non-root image uses Python 3.14, Node, a Java runtime, PMD with checksum verification and libatomic for Node. The smoke test verifies each tool status and an expected finding. No app secrets, external API or submitted programs are needed.

GET /api/v1/health checks process liveness. GET /api/v1/ready checks configured signing keys, Data API reachability, tool paths and dependencies, not schema completeness, authorization correctness, provider health or analyzer behavior. The container health check is liveness only. Run the analyzer and local platform tests separately. Container loopback is not the developer host; a backend in another machine or container cannot reach a laptop's Ollama via 127.0.0.1. Use a colocated model process or keep Ollama disabled. Do not publicly expose an unauthenticated inference server.

## Release gates

1. Obtain approval for hosting, costs and remote changes. Establish a backup, verify restoration in a separate environment and record the prior schema and image versions. Review both [migrations](../supabase/migrations/) in timestamp order. Use Supabase CLI migration history, not a second migration system. Verify the target project reference and pending SQL before any approved remote action. Never reset a shared project.
2. Test on isolated staging first: sign-up, verification, password recovery, two-account isolation, stale saves, report deletion, job interruption, patch review, readiness and all language tools. Inspect RLS, column grants and security advisors. An empty advisor report is not a penetration test.
3. Deploy an approved immutable image and matching static bundle. Run non-root, drop capabilities, use a read-only filesystem and bounded writable temporary space. Set CPU, process, memory and request limits at the host as well as in the app. Allow only required outbound destinations. Keep a single API process until shared quotas and distributed scheduling are implemented. Check long-request proxy timeouts against the provider and validation budgets; do not retry writes blindly.
4. Monitor status, route template, request ID and duration; correlate with X-Request-ID. Disable raw access logs. Never log source, provider messages, query strings, email links, Authorization, X-GitHub-Token or API keys. Watch failure rates, partial analyses, timeouts, 429s, disk growth and job leases. Direct authenticated Data API writes are not metered by FastAPI; introduce storage quotas and abuse monitoring before an open signup rollout.

## Backup and rollback

Set an explicit recovery objective and backup window. Encrypt backups and limit access to operators. Include auth identities and application tables consistently; test restoration into an isolated project before an incident. Check project ownership, content digests, snapshot chains, RLS and user sign-in before cutover. For application regressions roll back to the tested previous image and bundle, leaving compatible additive tables intact. For data errors pause writes and use reviewed forward migrations or restore into a separate project; reconcile newer changes before switching traffic. Rotate compromised credentials and invalidate sessions. Deletions do not erase historical backups immediately.

## Budget example, not a purchase

A small single-process pilot could start at about USD 50/month: [Render 1 CPU / 2 GB](https://render.com/pricing) at USD 25 plus [Supabase Pro](https://supabase.com/pricing) at USD 25, using one project within included usage. This is an estimate, not a capacity guarantee. Start with MAX_ACTIVE=1 on a small host and load-test Java and Node memory peaks. Additional environments, egress, email, storage, backups, monitoring and AI charges are excluded. Recheck prices and limits before provisioning.
