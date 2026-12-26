# Produce a source-only directory for the Vercel project. Configure SUPABASE_URL,
# SUPABASE_PUBLISHABLE_KEY and their VITE_ counterparts in Vercel, not here.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$stage = Join-Path ([IO.Path]::GetTempPath()) ("devparser-vercel-" + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path "$stage/backend/app", "$stage/frontend", "$stage/api"
Copy-Item "$PSScriptRoot/index.py" "$stage/api/"
Copy-Item "$PSScriptRoot/vercel.json" $stage
$utf8 = [Text.UTF8Encoding]::new($false)
$build = [IO.File]::ReadAllText("$PSScriptRoot/build.sh").Replace("`r`n","`n")
[IO.File]::WriteAllText("$stage/build.sh", $build, $utf8)
[IO.File]::WriteAllText("$stage/.python-version", '3.14', $utf8)
$requirements = [IO.File]::ReadAllText("$root/backend/requirements.txt")
[IO.File]::WriteAllText("$stage/requirements.txt", "$requirements`njdk4py==25.0.5.1`n", $utf8)
Get-ChildItem -File -Path "$root/backend/app/*" -Include '*.py','*.cjs' |
    Copy-Item -Destination "$stage/backend/app"
Copy-Item "$root/backend/package*.json" "$stage/backend"
foreach ($file in 'package.json','package-lock.json','tsconfig.json','index.html','vite.config.js') {
    Copy-Item -LiteralPath "$root/frontend/$file" -Destination "$stage/frontend"
}
foreach ($dir in 'src','public') {
    $null = New-Item -ItemType Directory -Path "$stage/frontend/$dir"
    Get-ChildItem -File -Path "$root/frontend/$dir/*" -Include '*.tsx','*.ts','*.css','*.svg' |
        Copy-Item -Destination "$stage/frontend/$dir"
}
Write-Output $stage
