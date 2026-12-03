[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = Split-Path -Parent $PSScriptRoot
$tag = 'osiris-llm-unit-' + [guid]::NewGuid().ToString('N')
$appImage = "${tag}:app"
$coverageImage = "${tag}:coverage"
$images = @()

$coverageDockerfile = @'
ARG APP_IMAGE
FROM ${APP_IMAGE}
USER root
RUN apk add --no-cache php84-pecl-xdebug \
    && php -d zend_extension=/usr/lib/php84/modules/xdebug.so --ri xdebug >/dev/null
USER www-data
'@

$runner = @'
php -v
php -d zend_extension=/usr/lib/php84/modules/xdebug.so -r 'echo "Xdebug ", phpversion("xdebug"), PHP_EOL;'
for suite in test-ai-provider test-model-catalog test-workspace-policies; do
    printf '\n%s\n' "Running $suite"
    php -d zend_extension=/usr/lib/php84/modules/xdebug.so -d xdebug.mode=coverage -d opcache.enable_cli=0 \
        scripts/llm-unit-coverage.php "scripts/$suite.php" "/tmp/$suite.json"
done
php scripts/llm-unit-coverage.php --report /tmp/test-ai-provider.json /tmp/test-model-catalog.json /tmp/test-workspace-policies.json
'@

Push-Location -LiteralPath $root
try {
    docker build -q -f backend/Dockerfile -t $appImage .
    if ($LASTEXITCODE -ne 0) { throw 'Osiris unit application image build failed.' }
    $images += $appImage
    $coverageDockerfile | docker build -q -f - --build-arg "APP_IMAGE=$appImage" -t $coverageImage .
    if ($LASTEXITCODE -ne 0) { throw 'Xdebug coverage image build failed.' }
    $images += $coverageImage

    $mount = "type=bind,src=$PSScriptRoot,dst=/app/scripts,readonly"
    $runner | docker run --rm -i --network none --mount $mount $coverageImage sh -ec "tr -d '\r' | sh -e"
    if ($LASTEXITCODE -ne 0) { throw 'Focused PHP units or coverage report failed.' }
} finally {
    [array]::Reverse($images)
    foreach ($image in $images) { docker image rm $image | Out-Null }
    Pop-Location
}
