<?php

declare(strict_types=1);

$source = dirname(__DIR__) . '/backend/src/';
$files = [
    'AIProvider.php',
    'ModelCatalog.php',
    'ModelToolsProtocol.php',
    'ProviderCredentials.php',
    'WorkspaceRepository.php',
    'WorkspaceToolRuns.php',
];

if ($argv[1] !== '--report') {
    xdebug_set_filter(XDEBUG_FILTER_CODE_COVERAGE, XDEBUG_PATH_INCLUDE, [$source]);
    xdebug_start_code_coverage(XDEBUG_CC_UNUSED | XDEBUG_CC_DEAD_CODE);
    require $argv[1];
    $collected = xdebug_get_code_coverage();
    $selected = array_intersect_key($collected, array_flip(array_map(static fn($file) => $source . $file, $files)));
    $encoded = json_encode($selected, JSON_THROW_ON_ERROR);
    if (file_put_contents($argv[2], $encoded) !== strlen($encoded)) {
        throw new RuntimeException('Failed to write coverage data for ' . $argv[1]);
    }
    exit;
}

$merged = [];
foreach (array_slice($argv, 2) as $path) {
    $coverage = json_decode(file_get_contents($path), true, flags: JSON_THROW_ON_ERROR);
    foreach ($coverage as $file => $lines) {
        foreach ($lines as $line => $state) {
            $merged[$file][$line] = max($state, $merged[$file][$line] ?? -2);
        }
    }
}

echo "\nFocused PHP line coverage (files in backend/src)\n";
foreach ($files as $file) {
    $lines = $merged[$source . $file] ?? [];
    $executed = count(array_filter($lines, static fn($state) => $state === 1));
    $missed = count(array_filter($lines, static fn($state) => $state === -1));
    $total = $executed + $missed;
    if ($total === 0) {
        throw new RuntimeException('No executable lines collected for ' . $file);
    }
    printf("%-26s %4d / %-4d %6.2f%%\n", $file, $executed, $total, 100 * $executed / $total);
}
