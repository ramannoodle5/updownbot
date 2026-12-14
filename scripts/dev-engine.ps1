# Runs the DexUp engine locally on live BTC feeds against the local dev database.
$env:DATABASE_URL = 'postgres://dexup:dexup@localhost:5433/dexup_dev'
$env:PUBLIC_MODE = 'false'
$env:LOCAL_VIEWER = 'admin'
$env:GATEWAY_PORT = '8080'
$env:HEALTH_PORT = '8081'
Set-Location $PSScriptRoot\..
npm run engine
