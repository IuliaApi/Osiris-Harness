<?php

declare(strict_types=1);

const GITHUB_CONTEXT_MAX_BYTES = 65536;

function githubRepositoryName(?string $repositoryUrl): ?string
{
    if ($repositoryUrl === null || strlen($repositoryUrl) > 180 || !preg_match(
        '~\Ahttps://github\.com/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)/([a-z0-9_.-]{1,104})/?\z~iD',
        $repositoryUrl, $match
    )) {
        return null;
    }
    $repo = preg_replace('/\.git\z/i', '', $match[2]);
    if ($repo === '' || $repo === '.' || $repo === '..' || strlen($repo) > 100) {
        return null;
    }
    return $match[1] . '/' . $repo;
}

/** Only process configuration selects a transport. No request parameter, URL or header does. */
function fetchGitHubRepository(?string $repositoryUrl): array
{
    $none = ['source' => 'none', 'provenance' => 'none', 'repository' => null];
    if ($repositoryUrl === null || $repositoryUrl === '') {
        return $none + ['status' => 'not_configured'];
    }
    $name = githubRepositoryName($repositoryUrl);
    if ($name === null) {
        return $none + ['status' => 'unavailable', 'reason' => 'unsupported_repository_url'];
    }
    $mode = getenv('OSIRIS_GITHUB_MODE', true);
    if ($mode === 'offline') {
        return $none + ['status' => 'unavailable', 'reason' => 'upstream_disabled_for_demo'];
    }
    if ($mode === false || $mode === '' || $mode === 'online') {
        if (!function_exists('curl_init')) {
            return $none + ['status' => 'unavailable', 'reason' => 'upstream_transport_unavailable'];
        }
        $response = githubLiveRequest($name);
        $origin = ['source' => 'GitHub REST API', 'provenance' => 'live'];
    } else {
        $response = githubFixtureResponse($mode, $name);
        if ($response === null) {
            return $none + ['status' => 'unavailable', 'reason' => 'invalid_server_mode'];
        }
        $origin = ['source' => 'GitHub transport fixture', 'provenance' => 'fixture'];
    }
    return $origin + githubInterpretResponse($name, $response);
}

/** Fixed HTTPS origin, certificate/hostname verification, no redirects, credentials or automatic retries. */
function githubApiGet(string $apiPath, int $maxBytes = GITHUB_CONTEXT_MAX_BYTES, int $timeoutMs = 2000): array
{
    $handle = curl_init('https://api.github.com' . $apiPath);
    if ($handle === false) { return ['error' => 'upstream_transport_unavailable']; }
    $body = '';
    $headerBytes = 0;
    $tooLarge = false;
    $quota = false;
    $hasNext = false;
    $configured = curl_setopt_array($handle, [
        CURLOPT_HTTPGET => true,
        CURLOPT_HTTPHEADER => ['Accept: application/vnd.github+json', 'X-GitHub-Api-Version: 2022-11-28'],
        CURLOPT_USERAGENT => 'Osiris-Harness',
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_CONNECTTIMEOUT_MS => min(2000, $timeoutMs),
        CURLOPT_TIMEOUT_MS => $timeoutMs, // Whole request, not a resettable per-read timeout.
        CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$headerBytes, &$tooLarge, &$quota, &$hasNext): int {
            $size = strlen($line);
            $headerBytes += $size;
            if ($headerBytes > 32768) { $tooLarge = true; return 0; }
            if (str_starts_with($line, 'HTTP/')) { $quota = $hasNext = false; }
            if (preg_match('/\A(?:x-ratelimit-remaining:\s*0\s*|retry-after:\s*\S[^\r\n]*\s*)\z/i', $line)) {
                $quota = true;
            }
            if (stripos($line, 'Link:') === 0 && str_contains($line, 'rel="next"')) { $hasNext = true; }
            return $size;
        },
        CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body, &$tooLarge, $maxBytes): int {
            $size = strlen($chunk);
            if (strlen($body) + $size > $maxBytes) { $tooLarge = true; return 0; }
            $body .= $chunk;
            return $size;
        },
    ]);
    if (!$configured) { return ['error' => 'upstream_transport_unavailable']; }
    if (curl_exec($handle) === false) {
        if ($tooLarge) { return ['error' => 'upstream_response_too_large']; }
        return ['error' => curl_errno($handle) === CURLE_OPERATION_TIMEDOUT ? 'upstream_timeout' : 'upstream_network_error'];
    }
    return ['status' => curl_getinfo($handle, CURLINFO_RESPONSE_CODE), 'body' => $body, 'quota' => $quota, 'hasNext' => $hasNext];
}

function githubLiveRequest(string $name, string $suffix = '', int $maxBytes = GITHUB_CONTEXT_MAX_BYTES, int $timeoutMs = 2000): array
{
    return githubApiGet('/repos/' . $name . $suffix, $maxBytes, $timeoutMs);
}

/** Transport doubles feed the same response policy as HTTPS. They never open a network connection. */
function githubFixtureResponse(string $mode, string $name): ?array
{
    return match ($mode) {
        'fixture-success' => ['status' => 200, 'body' => json_encode([
            'full_name' => $name, 'html_url' => 'https://github.com/' . $name, 'private' => false,
            'description' => 'Deterministic GitHub transport fixture; not live metadata.',
            'default_branch' => 'main', 'stargazers_count' => 12, 'open_issues_count' => 3,
        ], JSON_THROW_ON_ERROR)],
        'fixture-timeout' => ['error' => 'upstream_timeout'],
        'fixture-malformed' => ['status' => 200, 'body' => '{"full_name":'],
        'fixture-quota' => ['status' => 403, 'quota' => true, 'body' => '{"message":"API rate limit exceeded"}'],
        'fixture-failure' => ['status' => 503, 'body' => 'Service Unavailable'],
        default => null,
    };
}

function githubResponseFailure(array $response, int $maxBytes): ?string
{
    if (isset($response['error'])) { return $response['error']; }
    $status = $response['status'];
    $body = $response['body'];
    if (strlen($body) > $maxBytes) { return 'upstream_response_too_large'; }
    if ($status !== 200) {
        // GitHub may report secondary limits in the error message even without a Retry-After header.
        $message = $status === 403 ? (json_decode($body, true, 16)['message'] ?? null) : null;
        $limited = $status === 429 || ($status === 403 && (($response['quota'] ?? false)
            || (is_string($message) && preg_match('/\b(?:secondary|API) rate limit\b/i', $message))));
        return $limited ? 'upstream_rate_limited' : 'upstream_http_' . $status;
    }
    return null;
}

/** Project a validated, public, identity-matched record; never forward a raw response or redirect URL. */
function githubInterpretResponse(string $name, array $response): array
{
    $failure = ['status' => 'unavailable', 'repository' => null];
    $reason = githubResponseFailure($response, GITHUB_CONTEXT_MAX_BYTES);
    if ($reason !== null) { return $failure + ['reason' => $reason]; }
    $payload = json_decode($response['body'], true, 32);
    $invalid = $failure + ['reason' => 'invalid_upstream_response'];
    if (!is_array($payload) || ($payload['private'] ?? null) !== false
        || !is_string($payload['full_name'] ?? null) || strcasecmp($name, $payload['full_name']) !== 0
        || ($payload['html_url'] ?? null) !== 'https://github.com/' . $payload['full_name']
        || !array_key_exists('description', $payload)
        || !is_string($payload['default_branch'] ?? null) || $payload['default_branch'] === ''
        || !is_int($payload['stargazers_count'] ?? null) || $payload['stargazers_count'] < 0
        || !is_int($payload['open_issues_count'] ?? null) || $payload['open_issues_count'] < 0) {
        return $invalid;
    }
    foreach (['description' => 2048, 'default_branch' => 255] as $field => $maxBytes) {
        $value = $payload[$field];
        if ($value !== null && (!is_string($value) || strlen($value) > $maxBytes
            || preg_match('/[\p{Cc}\x{FFFE}\x{FFFF}]/u', $value))) { return $invalid; }
    }
    return ['status' => 'ok', 'repository' => [
        'fullName' => $payload['full_name'], 'url' => $payload['html_url'],
        'description' => $payload['description'], 'defaultBranch' => $payload['default_branch'],
        'stargazersCount' => $payload['stargazers_count'], 'openIssuesCount' => $payload['open_issues_count'],
    ]];
}
