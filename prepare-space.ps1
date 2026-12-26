# Build an upload allowlist, never copy local env files or a prebuilt local UI.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$stage = Join-Path ([IO.Path]::GetTempPath()) ("devparser-space-" + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $stage
foreach ($name in 'requirements.txt','package.json','package-lock.json') {
    Copy-Item -LiteralPath (Join-Path $root "backend/$name") -Destination $stage
}
$null = New-Item -ItemType Directory -Path "$stage/app","$stage/web"
Get-ChildItem -File -Path "$root/backend/app/*" -Include '*.py','*.cjs' |
    Copy-Item -Destination "$stage/app"
foreach ($name in 'package.json','package-lock.json','tsconfig.json','index.html','vite.config.js') {
    Copy-Item -LiteralPath "$root/frontend/$name" -Destination "$stage/web"
}
Copy-Item -LiteralPath "$root/frontend/src","$root/frontend/public" -Destination "$stage/web" -Recurse
$frontend = @'
FROM node:26.5.0-bookworm-slim AS ui
WORKDIR /web
COPY web/package*.json ./
RUN npm ci --ignore-scripts --no-audit
COPY web/ ./
ARG SUPABASE_URL
ARG SUPABASE_PUBLISHABLE_KEY
RUN node -e "if(new URL(process.env.SUPABASE_URL).protocol!=='https:' || !process.env.SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_')) process.exit(1)" && VITE_SUPABASE_URL="$SUPABASE_URL" VITE_SUPABASE_PUBLISHABLE_KEY="$SUPABASE_PUBLISHABLE_KEY" npm run build
'@
$backend = Get-Content -Raw -LiteralPath "$root/backend/Dockerfile"
$backend = $backend.Replace('USER 10001', "COPY --from=ui /web/dist /srv/site`nCOPY site_entry.py /srv/site_entry.py`nUSER 10001").Replace('"app.main:app"','"site_entry:app"')
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText("$stage/Dockerfile", "$frontend`n$backend", $utf8)
[IO.File]::WriteAllText("$stage/site_entry.py", @'
from fastapi.staticfiles import StaticFiles
from app.main import app

app.mount("/", StaticFiles(directory="/srv/site", html=True), name="website")
'@, $utf8)
[IO.File]::WriteAllText("$stage/README.md", @'
---
title: DevParser
sdk: docker
app_port: 8000
---
DevParser static code analysis workspace.
'@, $utf8)
Write-Output $stage
