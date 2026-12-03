<?php

declare(strict_types=1);

final class ThreadGitHub
{
    private const RESPONSE_BYTES = 2 * 1024 * 1024;
    private const FILE_BYTES = 64 * 1024;
    private const CHANGED_FILES = 50;
    private const PATCH_BYTES = 24 * 1024;
    private const TREE_ENTRIES = 200;
    private const REQUEST_TIMEOUT_MS = 4500;

    public static function handleRequest(PDO $db, Auth $auth, string $method, string $path): void
    {
        if ($path === '/api/github/search') {
            requireHttpMethod($method, ['GET']);
            self::handleSearch(queryParams());
            return;
        }
        if (!preg_match('~\A/sessions/([A-Za-z0-9_-]{1,100})/github(?:/(diff|refs|tree|file))?\z~D', $path, $match)) { return; }
        $id = $match[1];
        $sub = $match[2] ?? null;
        requireHttpMethod($method, $sub === null ? ['GET', 'PUT'] : ['GET']);
        $query = queryParams();
        if (in_array($sub, [null, 'diff', 'refs'], true) && $query !== []) {
            throw new ApiError(400, 'This GitHub endpoint accepts no query parameters');
        }
        $treePath = '';
        $ref = null;
        if ($sub === 'tree' || $sub === 'file') {
            foreach ($query as $key => $value) {
                if (!in_array($key, ['path', 'ref'], true) || !is_string($value)) {
                    throw new ApiError(400, "Unsupported query parameter: $key");
                }
            }
            $treePath = $query['path'] ?? '';
            if ($sub === 'file' && $treePath === '') {
                throw new ApiError(400, 'File lookup requires a path parameter');
            }
            if ($treePath !== '' && !self::validRepoPath($treePath)) {
                throw new ApiError(400, 'Invalid repository path');
            }
            if (array_key_exists('ref', $query) && $query['ref'] !== '') {
                if (!self::validRef($query['ref'])) {
                    throw new ApiError(400, 'Invalid Git ref');
                }
                $ref = $query['ref'];
            }
        }

        $base = '/sessions/' . rawurlencode($id) . '/github';
        if ($method === 'PUT') {
            inDatabaseTransaction($db, static function () use ($db, $auth, $id): void {
                $auth->requireAccess('sessions', $id, 'write');
                $target = self::validateConnection(readRequestBody());
                executeSql($db, 'UPDATE sessions SET github_url=?, github_branch=? WHERE id=?', [$target['url'] ?? null, $target['branch'] ?? null, $id]);
                $auth->audit($target === null ? 'session.github.disconnect' : 'session.github.connect', $id);
            });
        }

        [$scope, $args] = $auth->relation('sessions');
        $row = executeSql(
            $db,
            "SELECT scoped.github_url, scoped.github_branch, scoped.access_level, p.repository_url AS project_repository_url
             FROM $scope LEFT JOIN projects p ON p.id = scoped.project_id WHERE scoped.id = ?",
            [...$args, $id]
        )->fetch(PDO::FETCH_ASSOC);
        if (!$row) { throw new ApiError(404, 'Thread not found', 'not_found'); }

        $connection = $row['github_url'] === null ? null : ['url' => $row['github_url'], 'branch' => $row['github_branch']];
        $projectRepo = githubRepositoryName(is_string($row['project_repository_url'] ?? null) ? $row['project_repository_url'] : null);
        $suggestedUrl = $projectRepo === null ? null : 'https://github.com/' . $projectRepo;
        $links = ['self' => apiLink($base)];
        if ($connection !== null) {
            $links['diff'] = apiLink($base . '/diff');
            $links['refs'] = apiLink($base . '/refs');
            $links['tree'] = apiLink($base . '/tree');
            $links['file'] = apiLink($base . '/file');
        }
        if ((int) $row['access_level'] >= 2) { $links['setGitHub'] = apiLink($base, 'PUT'); }
        $resource = ['sessionId' => $id, 'connection' => $connection, 'suggestedUrl' => $suggestedUrl, '_links' => $links];

        if ($sub === null) { respond($resource); }
        if ($sub === 'diff') {
            $composed = self::composeDiff($connection);
            $workspace = self::workspaceComposition($db, $id, $composed['changes']['files'] ?? []);
            respond($resource + $composed + ['workspace' => $workspace]);
        }
        if ($sub === 'refs') { respond($resource + self::composeRefs($connection)); }
        if ($sub === 'tree') { respond($resource + self::composeTree($connection, $treePath, $ref)); }
        respond($resource + self::composeFile($connection, $treePath, $ref));
    }

    private static function workspaceComposition(PDO $db, string $sessionId, array $diffFiles): array
    {
        $rows = executeSql(
            $db,
            'SELECT path, octet_length(content) AS bytes FROM workspace_files WHERE session_id=? ORDER BY path COLLATE "C" LIMIT 64',
            [$sessionId]
        )->fetchAll(PDO::FETCH_ASSOC);
        $diffLookup = [];
        foreach ($diffFiles as $file) {
            $p = $file['path'] ?? '';
            if ($p !== '') {
                $diffLookup[$p] = true;
                $diffLookup[basename($p)] = true;
            }
        }
        $files = [];
        foreach ($rows as $row) {
            $path = (string) $row['path'];
            $files[] = [
                'path' => $path,
                'bytes' => (int) $row['bytes'],
                'inDiff' => isset($diffLookup[$path]),
            ];
        }
        return ['files' => $files];
    }

    private static function validateConnection(array $input): ?array
    {
        $url = $input['url'] ?? null;
        $branch = $input['branch'] ?? null;
        if (!array_key_exists('url', $input) || array_diff(array_keys($input), ['url', 'branch'])
            || ($url !== null && !is_string($url)) || ($branch !== null && !is_string($branch))) {
            throw new ApiError(422, 'Supply a GitHub URL and an optional branch', 'validation_error');
        }
        if ($url === null && $branch === null) { return null; }
        $target = $url === null ? null : self::target($url);
        if ($target === null) {
            throw new ApiError(422, 'Use a public GitHub repository, pull request, or commit URL', 'validation_error');
        }
        if ($branch !== null && ($target['pull'] !== null || $target['commit'] !== null || !self::validBranch($branch))) {
            throw new ApiError(422, 'Use a valid Git branch name with a repository URL', 'validation_error');
        }
        $canonical = $target['repository'];
        if ($target['pull'] !== null) { $canonical .= '/pull/' . $target['pull']; }
        elseif ($target['commit'] !== null) { $canonical .= '/commit/' . $target['commit']; }
        return ['url' => $canonical, 'branch' => $branch];
    }

    private static function target(string $url): ?array
    {
        if (strlen($url) > 200 || !preg_match(
            '~\A(https://github\.com/[^/]+/[^/]+)(?:/pull/([1-9][0-9]{0,9})(?:/(?:files|commits))?|/commit/([a-f0-9]{7,40}))?/?\z~iD',
            $url,
            $parts
        )) {
            return null;
        }
        $name = githubRepositoryName($parts[1]);
        if ($name === null) { return null; }
        $pull = isset($parts[2]) && $parts[2] !== '' ? (int) $parts[2] : null;
        $commit = isset($parts[3]) && $parts[3] !== '' ? strtolower($parts[3]) : null;
        return ['repository' => 'https://github.com/' . $name, 'pull' => $pull, 'commit' => $commit];
    }

    private static function validBranch(string $branch): bool
    {
        return $branch !== '' && strlen($branch) <= 200 && isRepresentableText($branch)
            && !in_array($branch, ['HEAD', '@'], true) && !str_starts_with($branch, '-') && !str_ends_with($branch, '.')
            && !str_contains($branch, '..') && !str_contains($branch, '@{')
            && !preg_match('~[\x00-\x20\x7f\~^:?*\[\\\\]|(?:\A|/)\.|//|\A/|/\z|\.lock(?:/|\z)~D', $branch);
    }

    private static function validRef(string $ref): bool
    {
        return preg_match('/\A[a-f0-9]{7,40}\z/iD', $ref) === 1 || self::validBranch($ref);
    }

    private static function validRepoPath(string $path): bool
    {
        if ($path === '' || strlen($path) > 512 || !isRepresentableText($path)
            || str_starts_with($path, '/') || str_ends_with($path, '/') || str_contains($path, '//')
            || str_contains($path, '\\') || preg_match('~[[:cntrl:]]~', $path)) {
            return false;
        }
        foreach (explode('/', $path) as $segment) {
            if ($segment === '' || $segment === '.' || $segment === '..') { return false; }
        }
        return true;
    }

    private static function encodeRepoPath(string $path): string
    {
        return implode('/', array_map('rawurlencode', explode('/', $path)));
    }

    private static function composeDiff(?array $connection): array
    {
        $target = $connection === null ? null : self::target($connection['url']);
        $external = fetchGitHubRepository($target['repository'] ?? null);
        $origin = array_intersect_key($external, array_flip(['source', 'provenance']));
        if ($external['status'] !== 'ok') {
            return $origin + array_intersect_key($external, array_flip(['status', 'reason']))
                + ['repository' => null, 'changes' => null];
        }
        $repository = $external['repository'];
        $changes = match (true) {
            $target['pull'] !== null => self::pullRequest($external, $target['pull']),
            $target['commit'] !== null => self::singleCommit($external, $target['commit']),
            $connection['branch'] !== null && $connection['branch'] !== $repository['defaultBranch'] => self::comparison($external, $connection['branch']),
            default => self::latestCommit($external),
        };
        return $origin + ['repository' => $repository] + $changes;
    }

    private static function composeRefs(?array $connection): array
    {
        $target = $connection === null ? null : self::target($connection['url']);
        $external = fetchGitHubRepository($target['repository'] ?? null);
        $origin = array_intersect_key($external, array_flip(['source', 'provenance']));
        if ($external['status'] !== 'ok') {
            return $origin + array_intersect_key($external, array_flip(['status', 'reason']))
                + ['repository' => null, 'refs' => null];
        }
        $repository = $external['repository'];
        $defaultBranch = $repository['defaultBranch'];
        $branchResp = self::request($external, '/branches?per_page=20');
        if (isset($branchResp['reason'])) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'refs' => null, 'reason' => $branchResp['reason']];
        }
        $branches = [];
        if (is_array($branchResp['data']) && array_is_list($branchResp['data'])) {
            foreach (array_slice($branchResp['data'], 0, 20) as $row) {
                $name = $row['name'] ?? null;
                $sha = $row['commit']['sha'] ?? null;
                if (is_string($name) && self::validBranch($name) && is_string($sha) && preg_match('/\A[a-f0-9]{40}\z/D', $sha)) {
                    $branches[] = ['name' => $name, 'sha' => $sha];
                }
            }
        }

        $pulls = [];
        $pullResp = self::request($external, '/pulls?state=open&per_page=15');
        if (!isset($pullResp['reason']) && is_array($pullResp['data']) && array_is_list($pullResp['data'])) {
            foreach (array_slice($pullResp['data'], 0, 15) as $row) {
                $number = $row['number'] ?? null;
                $title = $row['title'] ?? null;
                if (!is_int($number) || $number < 1 || !is_string($title) || !isRepresentableText($title)) { continue; }
                $pulls[] = [
                    'number' => $number,
                    'title' => self::cleanText($title, 200) ?? ('PR #' . $number),
                    'url' => $repository['url'] . '/pull/' . $number,
                    'state' => ($row['draft'] ?? false) === true ? 'draft' : 'open',
                    'headRef' => self::cleanText($row['head']['ref'] ?? null, 200),
                    'baseRef' => self::cleanText($row['base']['ref'] ?? null, 200),
                    'author' => self::cleanText($row['user']['login'] ?? null, 100),
                ];
            }
        }

        $commits = [];
        $commitQuery = '/commits?per_page=12';
        if ($connection['branch'] !== null && self::validBranch($connection['branch'])) {
            $commitQuery .= '&sha=' . rawurlencode($connection['branch']);
        }
        $commitResp = self::request($external, $commitQuery);
        if (!isset($commitResp['reason']) && is_array($commitResp['data']) && array_is_list($commitResp['data'])) {
            foreach (array_slice($commitResp['data'], 0, 12) as $row) {
                $sha = $row['sha'] ?? null;
                $msg = $row['commit']['message'] ?? null;
                if (!is_string($sha) || !preg_match('/\A[a-f0-9]{40}\z/D', $sha) || !is_string($msg)) { continue; }
                $subject = strtok($msg, "\r\n") ?: '';
                $author = $row['author']['login'] ?? $row['commit']['author']['name'] ?? null;
                $commits[] = [
                    'sha' => $sha,
                    'shortSha' => substr($sha, 0, 8),
                    'message' => self::cleanText($subject, 200) ?? substr($sha, 0, 8),
                    'author' => self::cleanText($author, 100),
                    'url' => $repository['url'] . '/commit/' . $sha,
                ];
            }
        }

        return $origin + [
            'repository' => $repository,
            'status' => 'ok',
            'refs' => [
                'defaultBranch' => $defaultBranch,
                'branches' => $branches,
                'pulls' => $pulls,
                'commits' => $commits,
            ],
        ];
    }

    private static function resolveBrowseRef(array $external, array $target, ?array $connection, ?string $requestedRef): array
    {
        if ($requestedRef !== null) { return ['ref' => $requestedRef]; }
        if ($target['commit'] !== null) { return ['ref' => $target['commit']]; }
        if ($target['pull'] !== null) {
            $info = self::request($external, '/pulls/' . $target['pull']);
            if (isset($info['reason'])) { return ['reason' => $info['reason']]; }
            $headSha = $info['data']['head']['sha'] ?? null;
            if (is_string($headSha) && preg_match('/\A[a-f0-9]{40}\z/D', $headSha)) { return ['ref' => $headSha]; }
            return ['ref' => $external['repository']['defaultBranch']];
        }
        return ['ref' => $connection['branch'] ?? $external['repository']['defaultBranch']];
    }

    private static function composeTree(?array $connection, string $path, ?string $requestedRef): array
    {
        $target = $connection === null ? null : self::target($connection['url']);
        $external = fetchGitHubRepository($target['repository'] ?? null);
        $origin = array_intersect_key($external, array_flip(['source', 'provenance']));
        if ($external['status'] !== 'ok') {
            return $origin + array_intersect_key($external, array_flip(['status', 'reason']))
                + ['repository' => null, 'tree' => null];
        }
        $repository = $external['repository'];
        $resolved = self::resolveBrowseRef($external, $target, $connection, $requestedRef);
        if (isset($resolved['reason'])) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'tree' => null, 'reason' => $resolved['reason']];
        }
        $ref = $resolved['ref'];
        $suffix = '/contents' . ($path === '' ? '' : '/' . self::encodeRepoPath($path)) . '?ref=' . rawurlencode($ref);
        $response = self::request($external, $suffix);
        if (isset($response['reason'])) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'tree' => null, 'reason' => $response['reason']];
        }
        $rows = $response['data'];
        if (!is_array($rows) || !array_is_list($rows)) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'tree' => null, 'reason' => 'invalid_upstream_response'];
        }
        $entries = [];
        foreach (array_slice($rows, 0, self::TREE_ENTRIES) as $row) {
            $entryName = $row['name'] ?? null;
            $entryPath = $row['path'] ?? null;
            $entryType = $row['type'] ?? null;
            $size = $row['size'] ?? 0;
            if (!is_string($entryName) || !self::validFileName($entryName) || !self::validFileName($entryPath)
                || !in_array($entryType, ['dir', 'file', 'symlink', 'submodule'], true) || !is_int($size) || $size < 0) {
                continue;
            }
            $kind = $entryType === 'dir' ? 'dir' : 'file';
            $urlKind = $kind === 'dir' ? 'tree' : 'blob';
            $entries[] = [
                'name' => $entryName,
                'path' => $entryPath,
                'type' => $kind,
                'size' => $size,
                'url' => $repository['url'] . '/' . $urlKind . '/' . rawurlencode($ref) . '/' . self::encodeRepoPath($entryPath),
            ];
        }
        usort($entries, static function (array $a, array $b): int {
            if ($a['type'] !== $b['type']) { return $a['type'] === 'dir' ? -1 : 1; }
            return strcasecmp($a['name'], $b['name']);
        });
        return $origin + [
            'repository' => $repository,
            'status' => 'ok',
            'tree' => [
                'path' => $path,
                'ref' => $ref,
                'entries' => $entries,
                'partial' => count($rows) > self::TREE_ENTRIES,
            ],
        ];
    }

    private static function composeFile(?array $connection, string $path, ?string $requestedRef): array
    {
        $target = $connection === null ? null : self::target($connection['url']);
        $external = fetchGitHubRepository($target['repository'] ?? null);
        $origin = array_intersect_key($external, array_flip(['source', 'provenance']));
        if ($external['status'] !== 'ok') {
            return $origin + array_intersect_key($external, array_flip(['status', 'reason']))
                + ['repository' => null, 'file' => null];
        }
        $repository = $external['repository'];
        $resolved = self::resolveBrowseRef($external, $target, $connection, $requestedRef);
        if (isset($resolved['reason'])) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'file' => null, 'reason' => $resolved['reason']];
        }
        $ref = $resolved['ref'];
        $suffix = '/contents/' . self::encodeRepoPath($path) . '?ref=' . rawurlencode($ref);
        $response = self::request($external, $suffix);
        if (isset($response['reason'])) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'file' => null, 'reason' => $response['reason']];
        }
        $data = $response['data'];
        if (!is_array($data) || ($data['type'] ?? null) !== 'file' || !is_string($data['name'] ?? null)
            || !self::validFileName($data['path'] ?? null) || !is_int($data['size'] ?? null) || $data['size'] < 0) {
            return $origin + ['repository' => $repository, 'status' => 'unavailable', 'file' => null, 'reason' => 'invalid_upstream_response'];
        }
        $size = $data['size'];
        $content = null;
        $binary = false;
        if ($size > self::FILE_BYTES) {
            $binary = true;
        } elseif (($data['encoding'] ?? null) === 'base64' && is_string($data['content'] ?? null)) {
            $decoded = base64_decode(str_replace(["\r", "\n"], '', $data['content']), true);
            if ($decoded === false || strlen($decoded) > self::FILE_BYTES || !isRepresentableText($decoded)) {
                $binary = true;
            } else {
                $content = $decoded;
            }
        } else {
            $binary = true;
        }
        return $origin + [
            'repository' => $repository,
            'status' => 'ok',
            'file' => [
                'path' => $data['path'],
                'name' => $data['name'],
                'ref' => $ref,
                'size' => $size,
                'url' => $repository['url'] . '/blob/' . rawurlencode($ref) . '/' . self::encodeRepoPath($data['path']),
                'binary' => $binary,
                'content' => $content,
            ],
        ];
    }

    private static function pullRequest(array $external, int $number): array
    {
        $info = self::request($external, '/pulls/' . $number);
        if (isset($info['reason'])) { return self::unavailable($info['reason']); }
        $pull = $info['data'];
        if (($pull['number'] ?? null) !== $number || !is_string($pull['title'] ?? null)) { return self::unavailable(); }
        $files = self::request($external, '/pulls/' . $number . '/files?per_page=' . self::CHANGED_FILES);
        if (isset($files['reason'])) { return self::unavailable($files['reason']); }
        $state = 'open';
        if (($pull['merged'] ?? false) === true || is_string($pull['merged_at'] ?? null)) { $state = 'merged'; }
        elseif (($pull['state'] ?? null) === 'closed') { $state = 'closed'; }
        elseif (($pull['draft'] ?? false) === true) { $state = 'draft'; }
        $headSha = $pull['head']['sha'] ?? null;
        $meta = [
            'ref' => is_string($headSha) && preg_match('/\A[a-f0-9]{40}\z/D', $headSha) ? $headSha : self::cleanText($pull['head']['ref'] ?? null, 200),
            'baseRef' => self::cleanText($pull['base']['ref'] ?? null, 200),
            'headRef' => self::cleanText($pull['head']['ref'] ?? null, 200),
            'author' => self::cleanText($pull['user']['login'] ?? null, 100),
            'state' => $state,
        ];
        return self::diff('pull_request', 'PR #' . $number, $pull['title'], $external['repository']['url'] . '/pull/' . $number . '/files',
            $files['data'], $files['hasNext'], $meta);
    }

    private static function comparison(array $external, string $branch): array
    {
        $base = $external['repository']['defaultBranch'];
        $range = rawurlencode($base) . '...' . rawurlencode($branch);
        $response = self::request($external, '/compare/' . $range . '?per_page=1');
        if (isset($response['reason'])) { return self::unavailable($response['reason']); }
        $data = $response['data'];
        $ahead = is_int($data['ahead_by'] ?? null) ? $data['ahead_by'] : null;
        $behind = is_int($data['behind_by'] ?? null) ? $data['behind_by'] : null;
        $summary = ($ahead !== null && $behind !== null) ? "$ahead ahead, $behind behind $base" : null;
        $meta = ['ref' => $branch, 'baseRef' => $base, 'headRef' => $branch, 'author' => null, 'state' => null];
        return self::diff('comparison', $branch . ' against ' . $base, $summary,
            $external['repository']['url'] . '/compare/' . $range, $data['files'] ?? null, false, $meta);
    }

    private static function singleCommit(array $external, string $sha): array
    {
        $result = self::request($external, '/commits/' . $sha . '?per_page=' . self::CHANGED_FILES);
        if (isset($result['reason'])) { return self::unavailable($result['reason']); }
        $fullSha = $result['data']['sha'] ?? null;
        if (!is_string($fullSha) || !preg_match('/\A[a-f0-9]{40}\z/D', $fullSha) || !str_starts_with($fullSha, $sha)) {
            return self::unavailable();
        }
        $message = $result['data']['commit']['message'] ?? '';
        $title = is_string($message) ? (strtok($message, "\r\n") ?: null) : null;
        $author = self::cleanText($result['data']['author']['login'] ?? $result['data']['commit']['author']['name'] ?? null, 100);
        $meta = ['ref' => $fullSha, 'baseRef' => null, 'headRef' => null, 'author' => $author, 'state' => null];
        return self::diff('commit', 'commit · ' . substr($fullSha, 0, 8), $title,
            $external['repository']['url'] . '/commit/' . $fullSha, $result['data']['files'] ?? null, $result['hasNext'], $meta);
    }

    private static function latestCommit(array $external): array
    {
        $response = self::request($external, '/commits?per_page=1');
        if (isset($response['reason'])) {
            return self::unavailable($response['reason'] === 'upstream_http_409' ? 'empty_repository' : $response['reason']);
        }
        $sha = $response['data'][0]['sha'] ?? null;
        $message = $response['data'][0]['commit']['message'] ?? null;
        if (!is_string($sha) || !preg_match('/\A[a-f0-9]{40}\z/D', $sha) || !is_string($message)) {
            return self::unavailable($response['data'] === [] ? 'empty_repository' : 'invalid_upstream_response');
        }
        $result = self::request($external, '/commits/' . $sha . '?per_page=' . self::CHANGED_FILES);
        if (isset($result['reason'])) { return self::unavailable($result['reason']); }
        if (($result['data']['sha'] ?? null) !== $sha) { return self::unavailable(); }
        $author = self::cleanText($result['data']['author']['login'] ?? $response['data'][0]['author']['login'] ?? $result['data']['commit']['author']['name'] ?? null, 100);
        $label = $external['repository']['defaultBranch'] . ' · ' . substr($sha, 0, 8);
        $meta = ['ref' => $sha, 'baseRef' => null, 'headRef' => $external['repository']['defaultBranch'], 'author' => $author, 'state' => null];
        return self::diff('commit', $label, strtok($message, "\r\n") ?: null, $external['repository']['url'] . '/commit/' . $sha,
            $result['data']['files'] ?? null, $result['hasNext'], $meta);
    }

    private static function diff(string $kind, string $label, ?string $title, string $url, mixed $rows, bool $hasNext = false, array $meta = []): array
    {
        if (!is_array($rows) || !array_is_list($rows)) { return self::unavailable(); }
        if ($title !== null && (strlen($title) > 1024 || !isRepresentableText($title))) { $title = null; }
        $files = [];
        $totalAdditions = 0;
        $totalDeletions = 0;
        foreach (array_slice($rows, 0, self::CHANGED_FILES) as $row) {
            $file = $row['filename'] ?? null;
            $status = $row['status'] ?? null;
            $additions = $row['additions'] ?? null;
            $deletions = $row['deletions'] ?? null;
            if (!self::validFileName($file) || !in_array($status, ['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'], true)
                || !is_int($additions) || $additions < 0 || !is_int($deletions) || $deletions < 0) { continue; }
            $patch = $row['patch'] ?? null;
            if (!is_string($patch) || $patch === '' || strlen($patch) > self::PATCH_BYTES || substr_count($patch, "\n") >= 800
                || !isRepresentableText($patch)) { $patch = null; }
            $previous = $row['previous_filename'] ?? null;
            $totalAdditions += $additions;
            $totalDeletions += $deletions;
            $files[] = ['path' => $file, 'previousPath' => self::validFileName($previous) ? $previous : null,
                'status' => $status, 'additions' => $additions, 'deletions' => $deletions, 'patch' => $patch];
        }
        return ['status' => 'ok', 'changes' => [
            'kind' => $kind,
            'label' => $label,
            'title' => $title,
            'url' => $url,
            'ref' => $meta['ref'] ?? null,
            'baseRef' => $meta['baseRef'] ?? null,
            'headRef' => $meta['headRef'] ?? null,
            'author' => $meta['author'] ?? null,
            'state' => $meta['state'] ?? null,
            'stats' => ['files' => count($files), 'additions' => $totalAdditions, 'deletions' => $totalDeletions],
            'files' => $files,
            'partial' => $hasNext || count($files) < count($rows),
        ]];
    }

    private static function cleanText(mixed $value, int $maxBytes): ?string
    {
        if (!is_string($value) || $value === '' || strlen($value) > $maxBytes || !isRepresentableText($value) || preg_match('~[[:cntrl:]]~', $value)) {
            return null;
        }
        return $value;
    }

    private static function validFileName(mixed $file): bool
    {
        return is_string($file) && $file !== '' && strlen($file) <= 1024
            && isRepresentableText($file) && !preg_match('~[[:cntrl:]]~', $file);
    }

    private static function unavailable(string $reason = 'invalid_upstream_response'): array
    {
        return ['status' => 'unavailable', 'changes' => null, 'reason' => $reason];
    }

    private static function request(array $external, string $suffix): array
    {
        $response = $external['provenance'] === 'live'
            ? githubLiveRequest($external['repository']['fullName'], $suffix, self::RESPONSE_BYTES, self::REQUEST_TIMEOUT_MS)
            : self::fixture($suffix);
        $reason = githubResponseFailure($response, self::RESPONSE_BYTES);
        if ($reason !== null) { return ['reason' => $reason]; }
        $data = json_decode($response['body'], true, 32);
        return is_array($data) ? ['data' => $data, 'hasNext' => $response['hasNext']] : ['reason' => 'invalid_upstream_response'];
    }

    private static function fixture(string $suffix): array
    {
        $sha = str_repeat('a', 40);
        $sha2 = str_repeat('b', 40);
        $files = [
            ['filename' => 'src/example.php', 'status' => 'modified', 'additions' => 1, 'deletions' => 1,
                'patch' => "@@ -1,2 +1,2 @@\n <?php\n-return 'before';\n+return 'after';"],
            ['filename' => 'test/example.php', 'status' => 'added', 'additions' => 1, 'deletions' => 0,
                'patch' => "@@ -0,0 +1 @@\n+<?php // test"],
        ];
        $pathOnly = parse_url($suffix, PHP_URL_PATH) ?: $suffix;
        $record = match (true) {
            $suffix === '/pulls/42' => [
                'number' => 42, 'title' => 'Update the example response', 'state' => 'open', 'draft' => false, 'merged' => false,
                'user' => ['login' => 'octocat'], 'head' => ['ref' => 'feature/example', 'sha' => $sha], 'base' => ['ref' => 'main'],
            ],
            str_starts_with($suffix, '/pulls/42/files?') => $files,
            str_starts_with($suffix, '/compare/main...feature%2Fexample?') => ['ahead_by' => 2, 'behind_by' => 0, 'files' => $files],
            $suffix === '/commits?per_page=1' => [['sha' => $sha, 'author' => ['login' => 'octocat'], 'commit' => ['message' => 'Update the example response']]],
            str_starts_with($suffix, '/commits?per_page=12') => [
                ['sha' => $sha, 'author' => ['login' => 'octocat'], 'commit' => ['message' => 'Update the example response']],
                ['sha' => $sha2, 'author' => ['login' => 'octocat'], 'commit' => ['message' => 'Initial example scaffold']],
            ],
            str_starts_with($suffix, '/commits/' . $sha . '?') || str_starts_with($suffix, '/commits/' . substr($sha, 0, 8) . '?') => [
                'sha' => $sha, 'author' => ['login' => 'octocat'], 'commit' => ['message' => 'Update the example response'], 'files' => $files,
            ],
            str_starts_with($suffix, '/branches?') => [
                ['name' => 'main', 'commit' => ['sha' => $sha]],
                ['name' => 'feature/example', 'commit' => ['sha' => $sha2]],
            ],
            str_starts_with($suffix, '/pulls?state=open') => [
                ['number' => 42, 'title' => 'Update the example response', 'draft' => false, 'user' => ['login' => 'octocat'],
                    'head' => ['ref' => 'feature/example'], 'base' => ['ref' => 'main']],
            ],
            $pathOnly === '/contents' => [
                ['name' => 'src', 'path' => 'src', 'type' => 'dir', 'size' => 0],
                ['name' => 'test', 'path' => 'test', 'type' => 'dir', 'size' => 0],
                ['name' => 'README.md', 'path' => 'README.md', 'type' => 'file', 'size' => 28],
            ],
            $pathOnly === '/contents/src' => [
                ['name' => 'example.php', 'path' => 'src/example.php', 'type' => 'file', 'size' => 23],
            ],
            $pathOnly === '/contents/src/example.php' => [
                'name' => 'example.php', 'path' => 'src/example.php', 'type' => 'file', 'size' => 23,
                'encoding' => 'base64', 'content' => base64_encode("<?php\nreturn 'after';\n"),
            ],
            $pathOnly === '/contents/README.md' => [
                'name' => 'README.md', 'path' => 'README.md', 'type' => 'file', 'size' => 28,
                'encoding' => 'base64', 'content' => base64_encode("# Example Fixture Repo\n\nHi!\n"),
            ],
            default => null,
        };
        return ['status' => $record === null ? 404 : 200, 'body' => json_encode($record, JSON_THROW_ON_ERROR), 'hasNext' => false];
    }

    private static function handleSearch(array $query): void
    {
        $hasQ = array_key_exists('q', $query);
        $hasUser = array_key_exists('user', $query);
        if (array_diff(array_keys($query), ['q', 'user']) || $hasQ === $hasUser) {
            throw new ApiError(400, 'Supply either q or user to search GitHub repositories');
        }
        $q = $hasQ && is_string($query['q']) ? trim($query['q']) : '';
        $user = $hasUser && is_string($query['user']) ? ltrim(trim($query['user']), '@') : '';
        if ($hasQ && ($q === '' || strlen($q) > 120 || !isRepresentableText($q))) {
            throw new ApiError(400, 'Search query must be 1–120 characters');
        }
        if ($hasUser && preg_match('/\A[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\z/iD', $user) !== 1) {
            throw new ApiError(400, 'Invalid GitHub username');
        }

        $self = '/api/github/search?' . http_build_query($hasQ ? ['q' => $q] : ['user' => $user], '', '&', PHP_QUERY_RFC3986);
        $links = ['self' => apiLink($self)];
        $mode = getenv('OSIRIS_GITHUB_MODE', true);
        if ($mode === 'offline') {
            respond(['source' => 'none', 'provenance' => 'none', 'status' => 'unavailable', 'reason' => 'upstream_disabled_for_demo', 'items' => [], '_links' => $links]);
        }

        $maxBytes = 512 * 1024;
        if ($mode === false || $mode === '' || $mode === 'online') {
            if (!function_exists('curl_init')) {
                respond(['source' => 'none', 'provenance' => 'none', 'status' => 'unavailable', 'reason' => 'upstream_transport_unavailable', 'items' => [], '_links' => $links]);
            }
            $apiPath = $hasUser
                ? '/users/' . rawurlencode($user) . '/repos?sort=updated&per_page=15'
                : '/search/repositories?q=' . rawurlencode($q) . '&sort=stars&per_page=12';
            $response = githubApiGet($apiPath, $maxBytes, self::REQUEST_TIMEOUT_MS);
            $origin = ['source' => 'GitHub REST API', 'provenance' => 'live'];
        } else {
            $response = self::searchFixture($mode, $hasQ ? $q : null, $hasUser ? $user : null);
            if ($response === null) {
                respond(['source' => 'none', 'provenance' => 'none', 'status' => 'unavailable', 'reason' => 'invalid_server_mode', 'items' => [], '_links' => $links]);
            }
            $origin = ['source' => 'GitHub transport fixture', 'provenance' => 'fixture'];
        }

        $reason = githubResponseFailure($response, $maxBytes);
        if ($reason !== null) {
            respond($origin + ['status' => 'unavailable', 'reason' => $reason, 'items' => [], '_links' => $links]);
        }
        $payload = json_decode($response['body'], true, 32);
        $rows = $hasUser ? $payload : ($payload['items'] ?? null);
        if (!is_array($rows) || !array_is_list($rows)) {
            respond($origin + ['status' => 'unavailable', 'reason' => 'invalid_upstream_response', 'items' => [], '_links' => $links]);
        }
        $items = [];
        foreach (array_slice($rows, 0, 15) as $row) {
            if (!is_array($row) || ($row['private'] ?? true) !== false) { continue; }
            $fullName = $row['full_name'] ?? null;
            if (!is_string($fullName)) { continue; }
            $canonical = githubRepositoryName('https://github.com/' . $fullName);
            if ($canonical === null) { continue; }
            $stars = $row['stargazers_count'] ?? 0;
            $items[] = [
                'fullName' => $canonical,
                'url' => 'https://github.com/' . $canonical,
                'description' => self::cleanText($row['description'] ?? null, 300),
                'language' => self::cleanText($row['language'] ?? null, 60),
                'defaultBranch' => self::cleanText($row['default_branch'] ?? null, 200) ?? 'main',
                'stargazersCount' => is_int($stars) && $stars >= 0 ? $stars : 0,
            ];
        }
        respond($origin + ['status' => 'ok', 'items' => $items, '_links' => $links]);
    }

    private static function searchFixture(string $mode, ?string $q, ?string $user): ?array
    {
        if ($mode !== 'fixture-success') {
            return githubFixtureResponse($mode, 'php/php-src');
        }
        $catalog = [
            ['full_name' => 'php/php-src', 'private' => false, 'description' => 'The PHP Interpreter (fixture)', 'language' => 'C', 'default_branch' => 'main', 'stargazers_count' => 38500],
            ['full_name' => 'composer/composer', 'private' => false, 'description' => 'Dependency Manager for PHP (fixture)', 'language' => 'PHP', 'default_branch' => 'main', 'stargazers_count' => 28400],
            ['full_name' => 'pingdotgg/t3code', 'private' => false, 'description' => 'Coding agent workspace (fixture)', 'language' => 'TypeScript', 'default_branch' => 'main', 'stargazers_count' => 9200],
        ];
        if ($user !== null) {
            $matched = array_values(array_filter($catalog, static fn(array $r): bool => str_starts_with(strtolower($r['full_name']), strtolower($user) . '/')));
            $rows = $matched !== [] ? $matched : [$catalog[0]];
            return ['status' => 200, 'body' => json_encode($rows, JSON_THROW_ON_ERROR), 'hasNext' => false];
        }
        $needle = strtolower($q ?? '');
        $matched = array_values(array_filter($catalog, static fn(array $r): bool => str_contains(strtolower($r['full_name'] . ' ' . $r['description']), $needle)));
        return ['status' => 200, 'body' => json_encode(['items' => $matched], JSON_THROW_ON_ERROR), 'hasNext' => false];
    }
}
