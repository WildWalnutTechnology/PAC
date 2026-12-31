<?php
// Run at image build time, before the data volume exists.
declare(strict_types=1);

function translations(string $path): array {
    return json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
}

// sprintf allows explicit positions when the target language needs a different word order.
function parameters(string $message): array {
    preg_match_all('/%(?:(\d+)\$)?((?:\.\d+)?[sdif])/', $message, $matches, PREG_SET_ORDER);
    $slots = [];
    foreach ($matches as $index => $match) {
        $slots[] = ($match[1] ?: $index + 1) . ':' . $match[2];
    }
    sort($slots);
    return $slots;
}

function markup(string $message): array {
    preg_match_all('/<\/?[A-Za-z][^<>]*>/', $message, $tags);
    // Tooltips can be translated. Destinations and other attributes must stay intact.
    return preg_replace('/ title="[^"<>]*"/', ' title=""', $tags[0]);
}

function examples(string $message): array {
    preg_match_all('~<code>(.*?)</code>~s', $message, $matches);
    // A quoted example feed name is translatable. XPath, JSON paths and
    // header names have to remain usable when copied out of the help panel.
    $examples = preg_replace('/^"[^"]+"$/u', '""', $matches[1]);
    sort($examples);
    return $examples;
}

function localize(array &$entries, string $prefix, array &$changes, array $english, bool $complete = false): void {
    foreach ($entries as $key => &$text) {
        $id = $prefix . '.' . $key;
        // Some languages have more than two plural forms.
        $source = $english[$key] ?? (is_int($key) ? $english[1] : null);
        if (is_array($text)) {
            localize($text, $id, $changes, $source, $complete);
            continue;
        }
        if (array_key_exists($id, $changes)) {
            $text = $changes[$id];
            if (!is_string($text) || markup($text) !== markup($source)) {
                throw new RuntimeException("Invalid translation or HTML for $id");
            }
            unset($changes[$id]);
        } elseif ($complete && !str_starts_with($id, 'gen.lang.')) {
            throw new RuntimeException("Missing Swedish translation for $id");
        }
        if (str_contains($source, '<code>') && examples($text) !== examples($source)) {
            throw new RuntimeException("Changed code example for $id");
        }
        // Numeric month formats (e.g. Y年n月j日) don't interpolate a month name.
        $numericMonth = str_starts_with($id, 'gen.date.format_date') && preg_match('/(?<!\\\\)[nm]/', $text);
        if (trim($text) === '' || (!$numericMonth && parameters($text) !== parameters($source))) {
            throw new RuntimeException("Invalid format arguments for $id");
        }
    }
}

$base = 'app/i18n';
$labels = translations(__DIR__ . '/source.json');
if (is_dir("$base/sv") || !mkdir("$base/sv")) {
    throw new RuntimeException('Check the built-in Swedish translations before updating FreshRSS');
}
// Both Swedish and English use the singular for 1 and the plural otherwise.
if (!copy("$base/en/plurals.php", "$base/sv/plurals.php")) {
    throw new RuntimeException('Could not install Swedish plural rules');
}

// Read the base before adding the language selector and download link to English.
$english = [];
foreach (glob("$base/en/*.php") as $dictionary) {
    $domain = basename($dictionary, '.php');
    if ($domain !== 'plurals') {
        $english[$domain] = require $dictionary;
    }
}

foreach (glob("$base/*", GLOB_ONLYDIR) as $path) {
    $language = basename($path);
    $file = __DIR__ . "/locales/$language.json";
    $changes = is_file($file) ? translations($file) : [];
    if (trim($labels[$language] ?? '') === '') {
        throw new RuntimeException("Missing translations for $language");
    }
    foreach ($english as $domain => $baseEntries) {
        $entries = $language === 'sv' ? $baseEntries : require "$path/$domain.php";
        $original = $entries;
        localize($entries, $domain, $changes, $baseEntries, $language === 'sv');
        if ($domain === 'gen') {
            $direction = in_array($language, ['ar', 'fa', 'he'], true) ? 'rtl' : 'ltr';
            if ($entries['dir'] !== $direction) {
                throw new RuntimeException("Invalid layout direction for $language");
            }
            $entries['lang']['sv'] = 'Svenska';
        }
        if ($domain === 'index') {
            $entries['about']['pac_source'] = $labels[$language];
        }
        if ($entries !== $original || $language === 'sv') {
            $php = "<?php\nreturn " . var_export($entries, true) . ";\n";
            if (file_put_contents("$path/$domain.php", $php) === false) {
                throw new RuntimeException("Could not write $language/$domain");
            }
        }
    }
    if ($changes) {
        throw new RuntimeException("Unused $language translations: " . implode(', ', array_keys($changes)));
    }
}

function patchView(string $file, array $changes): void {
    $view = file_get_contents($file);
    foreach ($changes as $from => $to) {
        $view = str_replace($from, $to, $view, $count);
        if ($count !== 1) {
            throw new RuntimeException("Check the FreshRSS template $file");
        }
    }
    if (file_put_contents($file, $view) === false) {
        throw new RuntimeException("Cannot write the FreshRSS template $file");
    }
}

// The public entry point is p/i/ and the archive is served directly from p/.
$anchor = "<?= _t('index.about.agpl3') ?>";
$link = <<<'HTML'
<p><a href="../pac-freshrss-source.tar.gz" download><?= htmlspecialchars(_t('index.about.pac_source'), ENT_QUOTES, 'UTF-8') ?></a></p>
HTML;
patchView('app/views/index/about.phtml', [$anchor => $anchor . "\n\t" . $link]);

// The distribution page supplies its own toolbar. It also needs the close
// target expected by init_nav_menu, otherwise the localized menu fails to initialize.
$toggle = <<<'HTML'
<button class="btn" aria-label="<?= htmlspecialchars(_t('conf.shortcut.toggle_aside'), ENT_QUOTES, 'UTF-8') ?>">
HTML;
$close = <<<'HTML'
<a class="close-aside" href="#close" aria-label="<?= htmlspecialchars(_t('gen.action.close'), ENT_QUOTES, 'UTF-8') ?>">❌</a>
HTML;
$feed = <<<'HTML'
<select id="feed_select" aria-label="<?= htmlspecialchars(_t('admin.stats.feed'), ENT_QUOTES, 'UTF-8') ?>"
HTML;
patchView('app/layout/aside_subscription.phtml', [
    '<button class="btn">' => $toggle,
    '<a class="close-aside" href="#close">❌</a>' => $close,
]);
patchView('app/views/stats/repartition.phtml', [
    '<button class="btn">' => $toggle,
    '<nav class="nav_menu">' => $close . "\n" . '<nav class="nav_menu">',
    '<select id="feed_select"' => $feed,
]);
