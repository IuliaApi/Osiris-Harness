[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$prefix = 'osiris-postman-' + [guid]::NewGuid().ToString('N')
$db = "$prefix-db"
$api = "$prefix-api"
$appImage = "${prefix}:api"
$database = 'osiris_test_populated'
$dbPassword = [guid]::NewGuid().ToString('N')
$rolePassword = [guid]::NewGuid().ToString('N')
$ownerPassword = 'QA-' + [guid]::NewGuid().ToString('N')
$npx = if ($PSVersionTable.PSEdition -eq 'Desktop' -or $IsWindows) { 'npx.cmd' } else { 'npx' }
$environmentFile = Join-Path ([IO.Path]::GetTempPath()) "$prefix.postman_environment.json"
$containers = @()
$networkCreated = $false
$imageBuilt = $false
$cleanupFailed = $false

function Invoke-Docker([string[]]$DockerArgs) {
    & docker @DockerArgs
    if ($LASTEXITCODE -ne 0) { throw "Docker $($DockerArgs[0]) failed (exit $LASTEXITCODE)." }
}

function Read-DatabaseCounts {
    Invoke-Docker ($psql + @('-At','-c',"SELECT (SELECT count(*) FROM projects), (SELECT count(*) FROM sessions), (SELECT count(*) FROM messages), (SELECT count(*) FROM tasks), (SELECT count(*) FROM workspace_files), (SELECT count(*) FROM tool_runs), (SELECT count(*) FROM chat_dispatches)"))
}

Push-Location -LiteralPath $repo
try {
    Write-Host "Postman owner workflow started $([DateTime]::UtcNow.ToString('o'))"
    Invoke-Docker @('build','-q','-f','backend/Dockerfile','-t',$appImage,'.')
    $imageBuilt = $true
    # Host Newman needs a published loopback port. Only the API publishes one.
    Invoke-Docker @('network','create',$prefix) | Out-Null
    $networkCreated = $true
    Invoke-Docker @('run','-d','--name',$db,'--network',$prefix,'--network-alias','db',
        '--mount',"type=bind,src=$repo/database,dst=/fixtures,readonly",'--tmpfs','/var/lib/postgresql/data',
        '-e','POSTGRES_USER=osiris_dev','-e',"POSTGRES_PASSWORD=$dbPassword",'-e',"POSTGRES_DB=$database",
        '--health-cmd',"pg_isready -h 127.0.0.1 -U osiris_dev -d $database",'--health-interval','1s',
        '--health-timeout','3s','--health-retries','40','postgres:16-alpine') | Out-Null
    $containers += $db

    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        $health = Invoke-Docker @('inspect','--format','{{.State.Health.Status}}',$db)
        if ($health -eq 'healthy') { break }
        if ($health -eq 'unhealthy' -or [DateTime]::UtcNow -ge $deadline) { throw 'PostgreSQL did not become ready.' }
        Start-Sleep -Milliseconds 300
    } while ($true)

    $psql = @('exec',$db,'psql','-Xq','-v','ON_ERROR_STOP=1','-U','osiris_dev','-d',$database)
    Invoke-Docker ($psql + @('-c',"CREATE ROLE osiris_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$rolePassword'"))
    Invoke-Docker ($psql + @('--single-transaction','-f','/fixtures/schema.sql','-f','/fixtures/seeds/demo.sql'))
    foreach ($migration in (Get-ChildItem -LiteralPath database/migrations -File -Filter '*.sql' | Sort-Object Name)) {
        Invoke-Docker ($psql + @('-f',"/fixtures/migrations/$($migration.Name)"))
    }
    Invoke-Docker ($psql + @('-f','/fixtures/app-grants.sql'))
    $before = Read-DatabaseCounts

    Invoke-Docker @('run','-d','--network',$prefix,'--name',$api,'-p','127.0.0.1::8080',
        '--add-host','api.openai.com:127.0.0.1','--add-host','api.anthropic.com:127.0.0.1',
        '-e','http_proxy=','-e','https_proxy=','-e','all_proxy=','-e','HTTP_PROXY=','-e','HTTPS_PROXY=','-e','ALL_PROXY=',
        '-e',"DATABASE_URL=postgres://osiris_app@db:5432/$database",'-e','OSIRIS_GITHUB_MODE=offline',
        '-e',"QA_ROLE_SECRET=$rolePassword",'-e','OSIRIS_DB_PASSWORD_FILE=/tmp/qa-role.key',
        '-e','OPENAI_API_KEY=','-e','ANTHROPIC_API_KEY=','-e','OSIRIS_OLLAMA_ENABLED=0',
        $appImage,'sh','-ec','umask 077; printf %s "$QA_ROLE_SECRET" > /tmp/qa-role.key; unset QA_ROLE_SECRET; exec php -d expose_php=0 -S 0.0.0.0:8080 -t backend/public backend/public/index.php') | Out-Null
    $containers += $api
    $ownerPassword | docker exec -i -e "DATABASE_URL=postgres://osiris_dev:${dbPassword}@db:5432/$database" $api php scripts/provision-user.php usr_demo_one demo_one owner
    if ($LASTEXITCODE -ne 0) { throw 'Could not provision the synthetic Postman owner.' }

    $base = 'http://' + (Invoke-Docker @('port',$api,'8080/tcp'))
    $environment = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'Osiris.qa.postman_environment.json') -Raw | ConvertFrom-Json
    foreach ($entry in $environment.values) {
        if ($entry.key -eq 'baseUrl') { $entry.value = $base }
        if ($entry.key -eq 'password') { $entry.value = $ownerPassword }
    }
    [IO.File]::WriteAllText($environmentFile, ($environment | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
    Write-Host "Newman 6.2.3 using the disposable QA owner environment at $base"
    & $npx --yes newman@6.2.3 run (Join-Path $PSScriptRoot 'Osiris.local.postman_collection.json') `
        -e $environmentFile --reporters cli --reporter-cli-no-console --color off --disable-unicode `
        --timeout-request 10000 --timeout 90000 --ignore-redirects
    $newmanExit = $LASTEXITCODE
    $after = Read-DatabaseCounts
    Write-Host "SQL counts (projects|sessions|messages|tasks|files|tool runs|dispatches): $before -> $after"
    if ($newmanExit -ne 0) { throw "Newman failed (exit $newmanExit)." }
    if ($before -ne $after) { throw 'Postman cleanup or no-dispatch database check failed.' }
} finally {
    if (Test-Path -LiteralPath $environmentFile) { Remove-Item -LiteralPath $environmentFile }
    [array]::Reverse($containers)
    foreach ($name in $containers) { & docker rm -fv $name | Out-Null; if ($LASTEXITCODE -ne 0) { $cleanupFailed = $true } }
    if ($networkCreated) { & docker network rm $prefix | Out-Null; if ($LASTEXITCODE -ne 0) { $cleanupFailed = $true } }
    if ($imageBuilt) { & docker image rm $appImage | Out-Null; if ($LASTEXITCODE -ne 0) { $cleanupFailed = $true } }
    Pop-Location
    if ($cleanupFailed) { throw 'Postman QA cleanup failed.' }
}
Write-Host 'Postman workflow passed and disposable resources were removed.'
