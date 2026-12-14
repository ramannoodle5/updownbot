# Runs the DexUp website locally (http://localhost:3000) against the local dev database and engine.
$env:DATABASE_URL = 'postgres://dexup:dexup@localhost:5433/dexup_dev'
$env:NEXT_PUBLIC_LIVE_URL = 'ws://localhost:8080/live'
$env:NEXT_PUBLIC_SITE_URL = 'http://localhost:3000'
# Dev-only: log in as a local Pro/admin user (ignored in production or when Supabase is configured).
$env:LOCAL_USER = 'pro'
Set-Location $PSScriptRoot\..
npm run web:dev
