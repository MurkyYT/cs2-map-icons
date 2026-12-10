const fs   = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const args = process.argv.slice(2);
const get  = (flag, def) => { const i = args.indexOf(flag); return i !== -1 ? args[i + 1] : def; };
const dataFile  = get('--data',  path.join(__dirname, 'data', 'available.json'));
const outFile   = get('--out',   path.join(__dirname, 'docs', 'index.html'));
const langsDir  = get('--langs', path.join(__dirname, 'languages'));
const outDir    = path.dirname(outFile);
const mapsDir   = path.join(outDir, 'maps');
const SITE      = get('--site', 'https://murkyyt.github.io/cs2-map-icons').replace(/\/$/, '');
const STRICT    = args.includes('--strict');                       // exit 1 if the build has data errors (for CI)
const NEW_DAYS  = parseInt(get('--new-days', '60'), 10);           // how long a map keeps its "New" badge

function loadLanguages(dir) {
    if (!fs.existsSync(dir)) {
        console.error(`Languages folder not found: ${dir}`);
        process.exit(1);
    }
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
    if (files.length === 0) {
        console.error(`No .json files found in ${dir}`);
        process.exit(1);
    }
    const langs = {};
    for (const file of files) {
        const code = path.basename(file, '.json');
        try {
            langs[code] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        } catch (e) {
            console.error(`Failed to parse ${file}: ${e.message}`);
            process.exit(1);
        }
        if (langs[code].script === 'rtl') langs[code].dir = 'rtl';
        if (!langs[code].dir) langs[code].dir = 'ltr';
    }
    return langs;
}

const LANGUAGES   = loadLanguages(langsDir);
const LANG_CODES  = Object.keys(LANGUAGES);
const DEFAULT_LANG = LANG_CODES.includes('en') ? 'en' : LANG_CODES[0];

// ── Changelog (from git log) ────────────────────────────────────────────────
const REPO_URL  = 'https://github.com/MurkyYT/cs2-map-icons';
const LOG_LIMIT = parseInt(get('--log-limit', '0'), 10); // 0 = no limit
const esc = s => String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// raw.githubusercontent -> jsDelivr (faster, meant for hotlinking). Branch refs are cached up to ~12h.
const cdn = u => String(u).replace(
    'https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/main/',
    'https://cdn.jsdelivr.net/gh/MurkyYT/cs2-map-icons@main/');

// ── SEO head tags (canonical, Open Graph, Twitter, JSON-LD, feed link) ──────
function seoHead({ title, desc, path: p, image, jsonld }) {
    const url = p ? `${SITE}/${p}` : `${SITE}/`;
    return `
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${url}">
  <link rel="alternate" type="application/atom+xml" title="CS2 Map Icons - Update log" href="${SITE}/feed.xml">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="CS2 Map Icons">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${url}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta property="og:image" content="${esc(image || DEFAULT_OG)}">
  <meta name="twitter:image" content="${esc(image || DEFAULT_OG)}">
  ${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>` : ''}`;
}

function git(cmd) {
    try {
        return execSync(`git ${cmd}`, {
            cwd: __dirname, encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (e) {
        const msg = String(e.stderr || e.message).trim().split('\n')[0];
        console.warn(`Changelog: "git ${cmd.split(' ')[0]}" failed: ${msg}`);
        return null;
    }
}

function mapsAt(ref) {
    const out = git(`show ${ref}:data/available.json`);
    if (!out) return {};
    try { return JSON.parse(out).maps || {}; } catch { return {}; }
}

function classify(changes) {
    const groups = { icons: [], radars: [], thumbs: [], radarInfo: [] };
    const label = { A: 'new', M: 'updated', D: 'removed' };
    for (const { status, file } of changes) {
        const item = { name: path.basename(file), status: label[status] || status };
        if (file.startsWith('images/radars/'))        groups.radars.push(item);
        else if (file.startsWith('images/thumbs/'))   groups.thumbs.push(item);
        else if (file.startsWith('data/radar_info/')) groups.radarInfo.push(item);
        else if (file.startsWith('images/'))          groups.icons.push(item);
    }
    return groups;
}

function diffMaps(oldMaps, newMaps) {
    const nameOf = k => newMaps[k]?.display_name || oldMaps[k]?.display_name || k;
    const added = Object.keys(newMaps).filter(k => !(k in oldMaps))
        .map(k => ({ key: k, name: nameOf(k) }));
    const removed = Object.keys(newMaps)
        .filter(k => newMaps[k].origin === '' && (oldMaps[k]?.origin || '') !== '')
        .map(k => ({ key: k, name: nameOf(k) }));
    return { added, removed };
}

function loadChangelog() {
    if (git('rev-parse --is-inside-work-tree') === null) {
        console.warn('Changelog: not a git repo, skipping');
        return [];
    }
    const shallow = (git('rev-parse --is-shallow-repository') || '').trim() === 'true';
    if (shallow) {
        console.warn('Changelog: shallow clone, history will be incomplete (use fetch-depth: 0)');
    }

    const limitArg = LOG_LIMIT > 0 ? `-n ${LOG_LIMIT}` : '';
    const log = git(`log ${limitArg} --format=%H%x09%cI%x09%s --grep="^chore: manifest"`);
    const lines = (log || '').split('\n').filter(Boolean);

    const entries = [];
    for (const line of lines) {
        const [hash, date, ...rest] = line.split('\t');
        const subject = rest.join('\t');
        const manifest = subject.replace(/^chore: manifest\s*/, '').trim();

        const diff = git(`diff-tree --no-commit-id --name-status -r --no-renames --root ${hash} -- images data/radar_info`) || '';
        const changes = diff.split('\n').filter(Boolean).map(l => {
            const [s, ...f] = l.split('\t');
            return { status: s, file: f.join('\t') };
        });

        entries.push({
            manifest, hash, date: new Date(date),
            ...diffMaps(mapsAt(`${hash}^`), mapsAt(hash)),
            groups: classify(changes),
        });
    }

    console.log(`Changelog: shallow=${shallow}, ${lines.length} commits matched, ${entries.length} entries built`);
    return entries;
}

const changelog = loadChangelog();

function changelogEntry(e) {
    const hasChanges = e.added.length || e.removed.length ||
        Object.values(e.groups).some(g => g.length);

    const mapList = (titleKey, title, list) => list.length ? `
      <h4 class="cl-h" data-i18n="${titleKey}">${title}</h4>
      <ul class="cl-list">${list.map(m =>
        `<li><a href="maps/${esc(m.key)}.html"><code>${esc(m.key)}</code></a> <span class="cl-dim">(${esc(m.name)})</span></li>`
      ).join('')}</ul>` : '';

    const fileList = (titleKey, title, list) => list.length ? `
      <details class="cl-details">
        <summary><span data-i18n="${titleKey}">${title}</span> <span class="cl-count">${list.length}</span></summary>
        <ul class="cl-list">${list.map(f =>
          `<li><code>${esc(f.name)}</code> <span class="cl-tag cl-${f.status}">${f.status}</span></li>`
        ).join('')}</ul>
      </details>` : '';

    const links = [
        e.hash && `<a href="${REPO_URL}/commit/${e.hash}" target="_blank" rel="noopener">${e.hash.slice(0, 7)} ↗</a>`,
        e.hash && e.manifest && `<a href="${REPO_URL}/releases/tag/manifest-${esc(e.manifest)}" target="_blank" rel="noopener"><span data-i18n="release">release</span> ↗</a>`,
    ].filter(Boolean).join('');

    return `
  <article class="cl-entry">
    <header class="cl-head">
      <div>
        <div class="cl-manifest">${e.hash ? '' : '<span class="cl-pending" data-i18n="latestBuild">latest build</span> '}manifest <code>${esc(e.manifest || '?')}</code></div>
        <time class="cl-date" datetime="${e.date.toISOString()}">${e.date.toISOString().replace('T', ' ').slice(0, 16)} UTC</time>
      </div>
      <div class="cl-links">${links}</div>
    </header>
    ${hasChanges ? `
      ${mapList('newMaps', 'New maps', e.added)}
      ${mapList('removedMaps', 'Removed from game files', e.removed)}
      ${fileList('clIcons', 'Icons', e.groups.icons)}
      ${fileList('clRadars', 'Radars', e.groups.radars)}
      ${fileList('clScreenshots', 'Screenshots', e.groups.thumbs)}
      ${fileList('clRadarInfo', 'Radar info', e.groups.radarInfo)}`
      : `<p class="cl-dim" data-i18n="noAssetChanges">No map asset changes detected in this manifest.</p>`}
  </article>`;
}

function changelogPage() {
    return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  ${sharedHead}
  <title>Update log – CS2 Map Icons</title>
  <link rel="icon" type="image/x-icon" href="https://developer.valvesoftware.com/w/images/6/61/Csgo_icon_competitive.png">
  ${seoHead({
      title: 'Update log – CS2 Map Icons',
      desc: 'Every Counter-Strike 2 update that added, changed or removed map icons, radars or screenshots, generated from git history.',
      path: 'changelog.html',
  })}
  <style>
    .topbar {
      position: sticky; top: 0; z-index: 50;
      background: rgba(13,14,16,.92); backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; gap: 1rem; padding: 0 2rem; height: 48px;
    }
    .topbar-home {
      font-family: 'Barlow Condensed', sans-serif; font-weight: 900;
      color: var(--accent); font-size: .95rem; letter-spacing: .06em; text-transform: uppercase;
    }
    .topbar-home:hover { text-decoration: underline; }
    .topbar-sep { color: var(--muted); }
    .topbar-title { font-family: 'JetBrains Mono', monospace; font-size: .72rem; }
    .topbar-right { margin-left: auto; display: flex; align-items: center; gap: 1rem; }
    .cl-wrap { max-width: 900px; margin: 0 auto; padding: 2.5rem 2rem 4rem; }
    .cl-wrap > h1 {
      font-family: 'Barlow Condensed', sans-serif; font-weight: 900;
      font-size: clamp(2rem, 4vw, 3rem); line-height: 1; margin-bottom: .5rem;
    }
    .cl-wrap > p { color: var(--muted); margin-bottom: 2rem; }
    .cl-entry {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 8px; padding: 1rem 1.25rem; margin-bottom: 1rem;
    }
    .cl-head { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; margin-bottom: .6rem; }
    .cl-manifest { font-family: 'Barlow Condensed', sans-serif; font-weight: 700; font-size: 1.15rem; }
    .cl-manifest code, .cl-list code { font-family: 'JetBrains Mono', monospace; font-size: .75rem; color: var(--accent); }
    .cl-date { font-size: .72rem; color: var(--muted); font-family: 'JetBrains Mono', monospace; }
    .cl-links { display: flex; gap: .8rem; font-size: .72rem; font-family: 'JetBrains Mono', monospace; }
    .cl-links a { color: var(--accent); }
    .cl-links a:hover { text-decoration: underline; }
    .cl-pending {
      font-size: .6rem; letter-spacing: .1em; text-transform: uppercase;
      background: var(--accent); color: #000; padding: 1px 6px; border-radius: 3px; margin-right: 4px;
    }
    .cl-h {
      font-family: 'Barlow Condensed', sans-serif; font-size: .68rem; letter-spacing: .14em;
      text-transform: uppercase; color: var(--muted); margin: .8rem 0 .3rem;
    }
    .cl-list { list-style: none; font-size: .85rem; padding-left: 0; }
    .cl-list li { padding: 2px 0; }
    .cl-dim { color: var(--muted); font-size: .8rem; }
    .cl-details { margin-top: .5rem; }
    .cl-details summary {
      cursor: pointer; font-family: 'Barlow Condensed', sans-serif; font-weight: 600;
      font-size: .9rem; letter-spacing: .04em; user-select: none;
    }
    .cl-details .cl-list { max-height: 260px; overflow-y: auto; margin: .4rem 0 0 1rem; }
    .cl-count {
      font-family: 'JetBrains Mono', monospace; font-size: .65rem; color: var(--muted);
      border: 1px solid var(--border); border-radius: 100px; padding: 0 6px; margin-left: 4px;
    }
    .cl-tag { font-size: .6rem; text-transform: uppercase; letter-spacing: .08em; margin-left: 6px; }
    .cl-new { color: #6bbf6b; } .cl-updated { color: var(--accent); } .cl-removed { color: var(--accent2); }
    html[dir="rtl"] .cl-head { flex-direction: row-reverse; }
    @media (max-width: 600px) { .cl-wrap { padding: 1.5rem 1rem 3rem; } .cl-head { flex-direction: column; } }
  </style>
</head>
<body>
<div class="topbar">
  <a class="topbar-home" href="index.html">CS2</a>
  <span class="topbar-sep">/</span>
  <span class="topbar-title" data-i18n="changelog">Update log</span>
  <div class="topbar-right">${starButton()}${langSwitcherWidget()}</div>
</div>

<main class="cl-wrap">
  <h1 data-i18n="changelogTitle">Update log</h1>
  <p data-i18n="changelogDesc">Every game manifest that changed map assets, generated from git history.</p>
  ${changelog.length ? changelog.map(changelogEntry).join('\n') :
    '<p class="cl-dim" data-i18n="changelogEmpty">No updates recorded yet.</p>'}
</main>

<footer>
  <span><a href="${REPO_URL}">MurkyYT/cs2-map-icons</a> · <span data-i18n="notAffiliated">not affiliated with valve</span></span>
  <span>${buildDate}</span>
</footer>

${i18nScript(true)}
${starCountScript()}
</body>
</html>`;
}

console.log(`Loaded languages: ${LANG_CODES.join(', ')}`);

if (!fs.existsSync(dataFile)) {
    console.error(`Data file not found: ${dataFile}`);
    process.exit(1);
}
const { maps } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));

const MODE_CONFIG = {
    ar:    { label: 'Arms Race',   color: '#e8a020' },
    cs:    { label: 'Hostage',     color: '#3a9bd5' },
    de:    { label: 'Bomb Defuse', color: '#e05252' },
    lobby: { label: 'Menu',        color: '#7a7a8c' },
    rush:  { label: 'Rush',        color: '#e6437d' },
};

function getMode(mapKey) {
    const prefix = mapKey.split('_')[0];
    return MODE_CONFIG[prefix] || { label: prefix.toUpperCase(), color: '#555' };
}

const sorted = Object.entries(maps).sort(([ka, a], [kb, b]) => {
    const an = a.display_name || '', bn = b.display_name || '';
    if (an && !bn) return -1;
    if (!an && bn) return  1;
    return (an || ka).localeCompare(bn || kb);
});

const totalMaps = sorted.length;
const buildDate = new Date().toUTCString();
const DEFAULT_THUMB = 'https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/main/images/thumbs/default_psd.png';

const DEFAULT_OG = get('--og-image', DEFAULT_THUMB);   // fallback social-preview image

// ── Names: disambiguate maps that share a display name (e.g. Ancient / Ancient (Night)) ──
const titleCase = str => str.replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());
const NAMES = (() => {
    const out = {}, groups = {};
    for (const [k, m] of Object.entries(maps)) {
        const n = (m.display_name || '').trim();
        out[k] = n || k;
        if (n) (groups[n.toLowerCase()] = groups[n.toLowerCase()] || []).push(k);
    }
    for (const keys of Object.values(groups)) {
        if (keys.length < 2) continue;
        const base = keys.slice().sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
        for (const k of keys) {
            if (k === base) continue;
            const rest = k.startsWith(base + '_') ? k.slice(base.length + 1) : k;
            out[k] = `${out[k]} (${titleCase(rest.replace(/_/g, ' '))})`;
        }
    }
    return out;
})();
const mapName = k => NAMES[k] || k;

// ── Dates / status ──────────────────────────────────────────────────────────
// The earliest first_seen is the day tracking started, not a real release date, so it never counts as "new".
const BASELINE = Object.values(maps).map(m => m.first_seen).filter(Boolean).sort()[0] || '';
const daysAgo  = d => (Date.now() - new Date(d + 'T00:00:00Z').getTime()) / 864e5;
const isNew      = m => !!m.first_seen && m.first_seen !== BASELINE && daysAgo(m.first_seen) <= NEW_DAYS;
const isArchived = m => m.origin === '';     // icon not found in the current game files
const recentMaps = sorted.filter(([, m]) => m.first_seen && m.first_seen !== BASELINE)
    .sort(([, a], [, b]) => b.first_seen.localeCompare(a.first_seen)).slice(0, 6);

function statusBadges(map) {
    return [
        isNew(map)      && '<span class="badge badge-new" data-i18n="badgeNew">New</span>',
        isArchived(map) && '<span class="badge badge-archived" data-i18n="badgeArchived" title="Not present in the current game files">Archived</span>',
    ].filter(Boolean).join('');
}

// ── Radar images: readable labels + level matching ──────────────────────────
function parseRadarFile(mapKey, url) {
    let b = decodeURIComponent(url.split('/').pop()).replace(/\.png$/i, '');
    if (b.startsWith(mapKey + '_')) b = b.slice(mapKey.length + 1);
    let fmt = '', hash = '';
    const words = [];
    for (const t of b.split('_').filter(Boolean)) {
        if (t === 'radar') continue;
        if (/^(psd|tga)$/i.test(t)) { fmt = t.toUpperCase(); continue; }
        if (/^[0-9a-f]{7,8}$/.test(t) && /\d/.test(t)) { hash = t; continue; }
        words.push(t);
    }
    return { words, fmt, hash };
}
const prettyWords = words => words
    .map(w => titleCase(w.replace(/^([a-z]{2,})(\d+)$/i, '$1 $2'))).join(' ');

function radarList(mapKey, map) {
    const urls   = map.radar_paths || [];
    const parsed = urls.map(u => parseRadarFile(mapKey, u));
    const bases  = parsed.map(p => p.words.length ? prettyWords(p.words) : 'Main');
    const counts = {};
    bases.forEach(b => { counts[b] = (counts[b] || 0) + 1; });
    const seen = {};
    return urls.map((url, i) => {
        const p = parsed[i];
        let label = bases[i];
        if (counts[label] > 1) {
            const group = parsed.filter((_, j) => bases[j] === label);
            const fmtDistinct = new Set(group.map(g => g.fmt)).size === group.length;
            if (fmtDistinct && p.fmt) label += ` (${p.fmt})`;
            else if (p.hash)          label += ` (${p.hash.slice(0, 4)})`;
        }
        seen[label] = (seen[label] || 0) + 1;
        if (seen[label] > 1) label += ` ${seen[label]}`;
        return { url, label, hash: p.hash, level: p.words.join('_').toLowerCase() || 'default', main: !p.words.length };
    });
}

// Radar image for each vertical section (upper level first) - used by the interactive radar tool
function radarLevels(mapKey, map, ri) {
    const radars  = radarList(mapKey, map);
    const mainImg = radars.find(r => r.main && !r.hash) || radars.find(r => r.main);
    const secs    = ri && ri.verticalsections ? Object.keys(ri.verticalsections) : [];
    const levels  = [];
    const add = (name, r, sec) => { if (r) levels.push({ name, src: r.url, min: sec?.AltitudeMin, max: sec?.AltitudeMax }); };
    if (secs.length > 1) {
        for (const n of secs)
            add(n, n === 'default' ? mainImg : radars.find(r => r.level === n.toLowerCase()), ri.verticalsections[n]);
        levels.sort((a, b) => (b.max ?? 0) - (a.max ?? 0));
    }
    if (!levels.length) add('default', mainImg, null);
    return levels;
}

// ── Valve KeyValues (.txt) parser, used for spawn / hostage positions ───────
function parseKV(text) {
    const toks = [];
    const re = /\/\/[^\n]*|"((?:[^"\\]|\\.)*)"|([{}])/g;
    let m;
    while ((m = re.exec(text))) {
        if (m[1] !== undefined) toks.push({ s: m[1] });
        else if (m[2]) toks.push({ b: m[2] });
    }
    let i = 0;
    function block() {
        const o = {};
        while (i < toks.length) {
            const t = toks[i++];
            if (t.b === '}') return o;
            if (t.s === undefined) continue;
            const n = toks[i];
            if (n && n.b === '{') { i++; o[t.s] = block(); }
            else if (n && n.s !== undefined) { i++; o[t.s] = n.s; }
        }
        return o;
    }
    return block();
}

// Marker positions (fractions 0-1 of the radar image) from data/radar_info/<key>.txt, if that file exists locally
function getSpawns(mapKey) {
    const f = path.join(path.dirname(dataFile), 'radar_info', mapKey + '.txt');
    if (!fs.existsSync(f)) return [];
    try {
        const root = parseKV(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
        const body = Object.values(root).find(v => v && typeof v === 'object') || {};
        const low = {};
        for (const [k, v] of Object.entries(body)) if (typeof v === 'string') low[k.toLowerCase()] = parseFloat(v);
        return Object.keys(low)
            .filter(k => k.endsWith('_x') && k !== 'pos_x' && (k.slice(0, -2) + '_y') in low)
            .map(k => {
                const base = k.slice(0, -2);
                const hostage = base.match(/^hostage(\d+)$/);
                const kind  = base === 'ctspawn' ? 'ct' : base === 'tspawn' ? 't' : hostage ? 'hostage' : 'other';
                const label = base === 'ctspawn' ? 'CT spawn' : base === 'tspawn' ? 'T spawn'
                            : hostage ? `Hostage ${hostage[1]}` : base;
                const short = kind === 'ct' ? 'CT' : kind === 't' ? 'T' : hostage ? 'H' + hostage[1] : base.slice(0, 3).toUpperCase();
                return { name: base, label, short, kind, fx: low[k], fy: low[base + '_y'] };
            })
            .filter(sp => Number.isFinite(sp.fx) && Number.isFinite(sp.fy));
    } catch (e) {
        console.warn(`Spawns: could not parse ${f}: ${e.message}`);
        return [];
    }
}

function serializeLanguages() {
    return JSON.stringify(LANGUAGES);
}

const sharedHead = `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;600;700;900&family=Barlow:wght@400;500&family=JetBrains+Mono:wght@400;500&family=Noto+Sans:wght@400;500;700;900&family=Noto+Sans+SC:wght@400;500;700;900&family=Noto+Sans+Hebrew:wght@400;500;700;900&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    /* Cyrillic */
    html.lang-cyr body, html.lang-cyr .pill, html.lang-cyr .card-name,
    html.lang-cyr .no-results, html.lang-cyr .logo, html.lang-cyr .section-label,
    html.lang-cyr .map-title, html.lang-cyr .lang-btn, html.lang-cyr .lang-option,
    html.lang-cyr header, html.lang-cyr .hero h1, html.lang-cyr .hero p,
    html.lang-cyr .card-mode-badge, html.lang-cyr .topbar-mode
    { font-family: 'Noto Sans', sans-serif !important; letter-spacing: 0 !important; }

    /* CJK */
    html.lang-cjk body, html.lang-cjk .pill, html.lang-cjk .card-name,
    html.lang-cjk .no-results, html.lang-cjk .logo, html.lang-cjk .section-label,
    html.lang-cjk .map-title, html.lang-cjk .lang-btn, html.lang-cjk .lang-option,
    html.lang-cjk header, html.lang-cjk .hero h1, html.lang-cjk .hero p,
    html.lang-cjk .card-mode-badge, html.lang-cjk .topbar-mode
    { font-family: 'Noto Sans SC', sans-serif !important; letter-spacing: 0 !important; }

    /* RTL (Hebrew/Arabic) */
    html.lang-rtl body, html.lang-rtl .pill, html.lang-rtl .card-name,
    html.lang-rtl .no-results, html.lang-rtl .logo, html.lang-rtl .section-label,
    html.lang-rtl .map-title, html.lang-rtl .lang-btn, html.lang-rtl .lang-option,
    html.lang-rtl header, html.lang-rtl .hero h1, html.lang-rtl .hero p,
    html.lang-rtl .card-mode-badge, html.lang-rtl .topbar-mode
    { font-family: 'Noto Sans Hebrew', sans-serif !important; letter-spacing: 0 !important; }

    /* RTL layout */
    html[dir="rtl"] body            { direction: rtl; }
    html[dir="rtl"] .header-inner   { flex-direction: row-reverse; }
    html[dir="rtl"] .card-mode-badge{ left: auto; right: 8px; }
    html[dir="rtl"] .card-icon      { right: auto; left: 8px; }
    html[dir="rtl"] .topbar         { flex-direction: row-reverse; }
    html[dir="rtl"] .topbar-right   { margin-left: 0; margin-right: auto; }
    html[dir="rtl"] .sidebar        { border-left: none; border-right: 1px solid var(--border); }
    html[dir="rtl"] .dl-card-label  { flex-direction: row-reverse; }
    html[dir="rtl"] .map-nav        { flex-direction: row-reverse; }
    html[dir="rtl"] footer          { flex-direction: row-reverse; }
    html[dir="rtl"] .meta-table td:first-child { padding-right: 0; padding-left: 1rem; }
    html[dir="rtl"] .search-wrap svg { left: auto; right: 10px; }
    html[dir="rtl"] #search         { padding: 7px 34px 7px 12px; }

    :root {
      --bg:      #0d0e10;
      --bg2:     #13151a;
      --bg3:     #1c1f28;
      --surface: #1e2130;
      --border:  #2a2d3a;
      --accent:  #f0b84b;
      --accent2: #e05252;
      --text:    #dde2ee;
      --muted:   #6b7080;
      --radius:  6px;
      --card-w:  280px;
    }
    html { scroll-behavior: smooth; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: 'Barlow', sans-serif;
      font-size: 15px;
      line-height: 1.6;
      background-image:
        repeating-linear-gradient(0deg,   transparent, transparent 39px, #ffffff04 39px, #ffffff04 40px),
        repeating-linear-gradient(90deg,  transparent, transparent 39px, #ffffff04 39px, #ffffff04 40px);
    }
    a { color: inherit; text-decoration: none; }

    /* Language switcher */
    .lang-switcher { position: relative; flex-shrink: 0; }
    .lang-btn {
      display: flex; align-items: center; gap: 5px;
      background: var(--bg3); border: 1px solid var(--border);
      border-radius: var(--radius); color: var(--text);
      font-family: 'Barlow Condensed', sans-serif;
      font-size: .75rem; font-weight: 600; letter-spacing: .06em;
      padding: 5px 10px; cursor: pointer; transition: border-color .15s;
    }
    .lang-btn:hover { border-color: var(--accent); }
    .lang-btn svg { opacity: .5; }
    .lang-dropdown {
      display: none; position: absolute; top: calc(100% + 6px); right: 0;
      background: var(--bg2); border: 1px solid var(--border);
      border-radius: var(--radius); overflow: hidden;
      min-width: 150px; z-index: 200;
      box-shadow: 0 8px 24px rgba(0,0,0,.5);
    }
    html[dir="rtl"] .lang-dropdown { right: auto; left: 0; }
    .lang-dropdown.open { display: block; }
    .lang-option {
      display: flex; align-items: center; justify-content: space-between;
      padding: 7px 12px; font-size: .8rem; cursor: pointer;
      transition: background .12s; white-space: nowrap;
    }
    .lang-option:hover { background: var(--bg3); }
    .lang-option.active { color: var(--accent); }
    .lang-option .lang-code {
      font-family: 'JetBrains Mono', monospace;
      font-size: .6rem; color: var(--muted); margin-left: 8px;
    }
    .star-btn {
      display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0;
      background: var(--bg3); border: 1px solid var(--border);
      border-radius: var(--radius); color: var(--text);
      font-family: 'Barlow Condensed', sans-serif;
      font-size: .75rem; font-weight: 600; letter-spacing: .06em;
      padding: 5px 10px; white-space: nowrap;
      transition: border-color .15s, color .15s;
    }
    .star-btn:hover { border-color: var(--accent); color: var(--accent); }
    .star-btn svg { fill: currentColor; }
    .star-count {
      font-family: 'JetBrains Mono', monospace; font-size: .65rem; color: var(--muted);
      border-left: 1px solid var(--border); padding-left: 6px;
    }
    .star-count:empty { display: none; }
    html[dir="rtl"] .star-count {
      border-left: none; padding-left: 0;
      border-right: 1px solid var(--border); padding-right: 6px;
    }
    .nav-link {
      font-family: 'Barlow Condensed', sans-serif; font-size: .75rem; font-weight: 600;
      letter-spacing: .06em; text-transform: uppercase; color: var(--text);
      padding: 5px 10px; border: 1px solid var(--border); border-radius: var(--radius);
      background: var(--bg3); white-space: nowrap; transition: border-color .15s, color .15s;
    }
    .nav-link:hover { border-color: var(--accent); color: var(--accent); }
    .badge {
      display: inline-block; font-family: 'Barlow Condensed', sans-serif; font-weight: 700;
      font-size: .62rem; letter-spacing: .1em; text-transform: uppercase;
      padding: 2px 7px; border-radius: 3px; margin-left: 6px; vertical-align: middle; line-height: 1.4;
    }
    .badge-new { background: #6bbf6b; color: #000; }
    .badge-archived { border: 1px solid var(--muted); color: var(--muted); }
    html[dir="rtl"] .badge { margin-left: 0; margin-right: 6px; }
  </style>`;

function i18nScript(isMapPage = false) {
    return `
<script>
(function() {
  const LANG_DATA   = ${serializeLanguages()};
  const LANG_KEYS   = ${JSON.stringify(LANG_CODES)};
  const DEFAULT     = '${DEFAULT_LANG}';
  const STORAGE_KEY = 'cs2mi_lang';
  const IS_MAP_PAGE = ${isMapPage};

  // {{var}} interpolation
  function interp(str, vars) {
    return str.replace(/\\{\\{(\\w+)\\}\\}/g, (_, k) => vars[k] !== undefined ? vars[k] : '');
  }

  function t(lang, key, vars) {
    const val = (LANG_DATA[lang] && LANG_DATA[lang][key] !== undefined)
      ? LANG_DATA[lang][key]
      : (LANG_DATA[DEFAULT][key] || key);
    return vars ? interp(val, vars) : val;
  }

  function hasKey(lang, key) {
    return (LANG_DATA[lang] && LANG_DATA[lang][key] !== undefined) ||
           (LANG_DATA[DEFAULT] && LANG_DATA[DEFAULT][key] !== undefined);
  }

  function detectLang() {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && LANG_KEYS.includes(stored)) return stored;
    const browser = (navigator.language || '').slice(0, 2).toLowerCase();
    return LANG_KEYS.includes(browser) ? browser : DEFAULT;
  }

  // script -> html class
  const SCRIPT_CLASS = { cyr: 'lang-cyr', cjk: 'lang-cjk', rtl: 'lang-rtl' };

  function applyLang(lang) {
    const data = LANG_DATA[lang] || LANG_DATA[DEFAULT];

    // text content
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key  = el.dataset.i18n;
      const vars = el.dataset.i18nVars ? JSON.parse(el.dataset.i18nVars) : undefined;
      if (!hasKey(lang, key)) return;   // no translation anywhere: keep the inline English
      el.textContent = t(lang, key, vars);
    });

    // placeholders
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      el.placeholder = t(lang, el.dataset.i18nPlaceholder);
    });

    // html content
    document.querySelectorAll('[data-i18n-html]').forEach(el => {
      const key  = el.dataset.i18nHtml;
      const vars = el.dataset.i18nVars ? JSON.parse(el.dataset.i18nVars) : undefined;
      const val  = (LANG_DATA[lang] && LANG_DATA[lang][key]) || (LANG_DATA[DEFAULT][key] || '');
      el.innerHTML = vars ? interp(val, vars) : val;
    });

    // filter pills (index only)
    if (!IS_MAP_PAGE) {
      const pillMap = {
        'all':         'filterAll',
        'Bomb Defuse': 'filterDefuse',
        'Hostage':     'filterHostage',
        'Arms Race':   'filterArms',
        'Menu':        'filterMenu',
        'Rush':        'filterRush',
      };
      document.querySelectorAll('.pill').forEach(pill => {
        const key = pillMap[pill.dataset.mode];
        if (key) pill.textContent = t(lang, key);
      });
    }

    // mode badges
    const badgeMap = {
      'Bomb Defuse': t(lang, 'filterDefuse'),
      'Hostage':     t(lang, 'filterHostage'),
      'Arms Race':   t(lang, 'filterArms'),
      'Menu':        t(lang, 'filterMenu'),
      'Rush':        t(lang, 'filterRush'),
    };
    document.querySelectorAll('[data-badge-mode]').forEach(badge => {
      const translated = badgeMap[badge.dataset.badgeMode];
      if (translated) badge.textContent = translated;
    });

    // switcher state
    document.querySelectorAll('.lang-option').forEach(opt =>
      opt.classList.toggle('active', opt.dataset.lang === lang));
    const btnLabel = document.getElementById('lang-btn-label');
    if (btnLabel) btnLabel.textContent = lang.toUpperCase();

    // document lang / script / direction
    document.documentElement.lang = lang;
    document.documentElement.classList.remove('lang-cyr', 'lang-cjk', 'lang-rtl');
    const script = data.script || 'latin';
    if (SCRIPT_CLASS[script]) document.documentElement.classList.add(SCRIPT_CLASS[script]);
    const dir = data.dir || 'ltr';
    document.documentElement.setAttribute('dir', dir);
  }

  function setLang(lang) {
    localStorage.setItem(STORAGE_KEY, lang);
    applyLang(lang);
  }

  window.toggleLangDropdown = function(e) {
    e.stopPropagation();
    document.getElementById('lang-dropdown').classList.toggle('open');
  };
  window.chooseLang = function(lang) {
    setLang(lang);
    document.getElementById('lang-dropdown').classList.remove('open');
  };
  document.addEventListener('click', () =>
    document.getElementById('lang-dropdown')?.classList.remove('open'));

  const currentLang = detectLang();
  document.addEventListener('DOMContentLoaded', () => applyLang(currentLang));
})();
<\/script>`;
}

function starButton() {
    return `
    <a class="star-btn" href="https://github.com/MurkyYT/cs2-map-icons" target="_blank" rel="noopener" title="Star on GitHub">
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.75.75 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z"/></svg>
      <span>Star</span><span class="star-count" id="star-count"></span>
    </a>`;
}

function starCountScript() {
    return `
<script>
(function() {
  const el = document.getElementById('star-count');
  if (!el) return;
  const KEY = 'cs2mi_stars';
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (c) el.textContent = c.n;
    if (c && Date.now() - c.t < 3600000) return;
  } catch (e) {}
  fetch('https://api.github.com/repos/MurkyYT/cs2-map-icons')
    .then(r => r.ok ? r.json() : Promise.reject())
    .then(d => {
      el.textContent = d.stargazers_count;
      try { localStorage.setItem(KEY, JSON.stringify({ n: d.stargazers_count, t: Date.now() })); } catch (e) {}
    })
    .catch(() => {});
})();
<\/script>`;
}

function langSwitcherWidget() {
    const opts = LANG_CODES.map(code =>
        `<div class="lang-option" data-lang="${code}" onclick="chooseLang('${code}')">
          ${LANGUAGES[code].nativeName || code}<span class="lang-code">${code.toUpperCase()}</span>
        </div>`
    ).join('\n        ');

    return `
    <div class="lang-switcher">
      <button class="lang-btn" onclick="toggleLangDropdown(event)" aria-label="Select language">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"/>
          <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
        </svg>
        <span id="lang-btn-label">EN</span>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="m6 9 6 6 6-6"/>
        </svg>
      </button>
      <div class="lang-dropdown" id="lang-dropdown">
        ${opts}
      </div>
    </div>`;
}

function indexCard([mapKey, map], idx) {
    const mode     = getMode(mapKey);
    const name     = esc(mapName(mapKey));
    const imgSrc   = map.path || '';
    const thumbs   = map.thumb_paths || [];
    const thumbSrc = thumbs.length > 0 ? thumbs[0] : DEFAULT_THUMB;

    const thumbDots = thumbs.length > 1
        ? `<div class="thumb-dots">${thumbs.map((t, i) =>
            `<span class="dot${i === 0 ? ' active' : ''}" data-src="${t}"></span>`
          ).join('')}</div>`
        : '';

    const thumbsAttr = thumbs.length > 1 ? ` data-thumbs='${JSON.stringify(thumbs)}'` : '';

    return `
  <a class="card" href="maps/${mapKey}.html" data-mode="${mode.label}" data-key="${mapKey}" data-name="${name.toLowerCase()}" data-seen="${map.first_seen || ''}" data-idx="${idx}"${thumbsAttr}>
    <div class="card-image-wrap">
      <img class="card-thumb" src="${thumbSrc}" alt="${name} screenshot" loading="lazy">
      ${imgSrc ? `<img class="card-icon" src="${imgSrc}" alt="${name} icon" loading="lazy">` : ''}
      <span class="card-mode-badge" style="--badge-color:${mode.color}" data-badge-mode="${mode.label}">${mode.label}</span>
      <div class="card-status">${statusBadges(map)}</div>
      ${thumbDots}
    </div>
    <div class="card-body">
      <h2 class="card-name">${name}</h2>
      <code class="card-key">${mapKey}</code>
    </div>
  </a>`;
}

const indexHTML = `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  ${sharedHead}
  <title>CS2 Map Icons – Radars, Icons & Screenshots for All Counter-Strike 2 Maps</title>
  <link rel="icon" type="image/x-icon" href="https://developer.valvesoftware.com/w/images/6/61/Csgo_icon_competitive.png">
  ${seoHead({
      title: 'CS2 Map Icons – Radars, Icons & Screenshots for All Counter-Strike 2 Maps',
      desc: `Download radar images, map icons and screenshots for all ${totalMaps} Counter-Strike 2 maps, auto-extracted from the game files after every update.`,
      path: '',
      image: sorted.map(([, m]) => (m.thumb_paths || [])[0]).find(Boolean),
      jsonld: {
          '@context': 'https://schema.org', '@type': 'WebSite',
          name: 'CS2 Map Icons', url: `${SITE}/`,
          description: `Radars, icons and screenshots for ${totalMaps} Counter-Strike 2 maps.`,
      },
  })}
  <style>
    header {
      position: sticky; top: 0; z-index: 100;
      background: rgba(13,14,16,.92); backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border); padding: 0 2rem;
    }
    .header-inner {
      max-width: 1600px; margin: 0 auto;
      display: flex; align-items: center; gap: 1.5rem; height: 58px;
    }
    .logo {
      font-family: 'Barlow Condensed', sans-serif;
      font-weight: 900; font-size: 1.4rem; letter-spacing: .04em;
      color: var(--accent); white-space: nowrap; flex-shrink: 0;
    }
    .logo span { color: var(--text); }
    .header-count {
      font-family: 'Barlow Condensed', sans-serif;
      font-size: .85rem; color: var(--muted);
      border: 1px solid var(--border); padding: 2px 8px; border-radius: 100px; white-space: nowrap;
    }
    .search-wrap { flex: 1; max-width: 400px; position: relative; }
    .search-wrap svg {
      position: absolute; left: 10px; top: 50%;
      transform: translateY(-50%); opacity: .4; pointer-events: none;
    }
    #search {
      width: 100%; padding: 7px 12px 7px 34px;
      background: var(--bg3); border: 1px solid var(--border);
      border-radius: var(--radius); color: var(--text);
      font-family: inherit; font-size: .9rem; outline: none; transition: border-color .2s;
    }
    #search:focus { border-color: var(--accent); }
    #search::placeholder { color: var(--muted); }
    .filter-pills { display: flex; gap: .4rem; flex-wrap: wrap; }
    .pill {
      font-family: 'Barlow Condensed', sans-serif;
      font-size: .8rem; font-weight: 600; letter-spacing: .05em; text-transform: uppercase;
      padding: 3px 10px; border-radius: 100px;
      border: 1px solid var(--border); background: transparent;
      color: var(--muted); cursor: pointer; transition: all .15s; white-space: nowrap;
    }
    .pill:hover  { border-color: var(--accent); color: var(--accent); }
    .pill.active { background: var(--accent); border-color: var(--accent); color: #000; }
    .pill[data-mode="Bomb Defuse"].active { background: #e05252; border-color: #e05252; color: #fff; }
    .pill[data-mode="Hostage"].active     { background: #3a9bd5; border-color: #3a9bd5; color: #fff; }
    .pill[data-mode="Arms Race"].active   { background: #e8a020; border-color: #e8a020; color: #000; }
    .pill[data-mode="Menu"].active        { background: #7a7a8c; border-color: #7a7a8c; color: #fff; }
    .pill[data-mode="Rush"].active        { background: #e6437d; border-color: #e6437d; color: #fff; }
    .header-right { margin-left: auto; font-size: .75rem; color: var(--muted); white-space: nowrap; }
    .header-right a { color: var(--accent); }
    .header-right a:hover { text-decoration: underline; }
    .hero { max-width: 1600px; margin: 0 auto; padding: 3rem 2rem 1.5rem; }
    .hero h1 {
      font-family: 'Barlow Condensed', sans-serif;
      font-weight: 900; font-size: clamp(2.5rem, 5vw, 4.5rem);
      line-height: 1; letter-spacing: -.01em; margin-bottom: .5rem;
    }
    .hero h1 em { font-style: normal; color: var(--accent); }
    .hero p { color: var(--muted); max-width: 560px; font-size: .95rem; }
    .grid-wrap { max-width: 1600px; margin: 0 auto; padding: 1rem 2rem 4rem; }
    .results-info { font-size: .82rem; color: var(--muted); margin-bottom: 1rem; height: 1.2em; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(var(--card-w), 1fr));
      gap: 1px; background: var(--border);
      border: 1px solid var(--border); border-radius: 8px; overflow: hidden;
    }
    .card {
      background: var(--surface); display: flex; flex-direction: column;
      transition: background .15s; animation: fadeIn .3s ease both;
    }
    .card:hover { background: var(--bg3); }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(6px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    .card-image-wrap {
      position: relative; aspect-ratio: 16/9; background: var(--bg2); overflow: hidden;
    }
    .card-thumb {
      width: 100%; height: 100%; object-fit: cover; display: block;
      transition: opacity .4s, transform .35s;
    }
    .card:hover .card-thumb { transform: scale(1.03); }
    .card-icon {
      position: absolute; bottom: 8px; right: 8px;
      width: 48px; height: 48px; object-fit: contain;
      filter: drop-shadow(0 2px 6px rgba(0,0,0,.8)); transition: transform .2s;
    }
    .card:hover .card-icon { transform: scale(1.12); }
    .card-mode-badge {
      position: absolute; top: 8px; left: 8px;
      font-family: 'Barlow Condensed', sans-serif;
      font-weight: 700; font-size: .65rem; letter-spacing: .1em; text-transform: uppercase;
      color: #000; background: var(--badge-color, #888); padding: 2px 7px; border-radius: 3px;
    }
    .thumb-dots {
      position: absolute; bottom: 6px; left: 50%;
      transform: translateX(-50%); display: flex; gap: 4px;
    }
    .dot {
      width: 5px; height: 5px; border-radius: 50%;
      background: rgba(255,255,255,.35); cursor: pointer; transition: background .15s;
    }
    .dot.active, .dot:hover { background: #fff; }
    .card-body { padding: .75rem 1rem .9rem; display: flex; flex-direction: column; gap: .3rem; flex: 1; }
    .card-name {
      font-family: 'Barlow Condensed', sans-serif;
      font-weight: 700; font-size: 1.15rem; letter-spacing: .02em;
      color: var(--text); line-height: 1.2;
    }
    .card-key { font-family: 'JetBrains Mono', monospace; font-size: .7rem; color: var(--muted); }
    .no-results {
      display: none; padding: 4rem 2rem; text-align: center;
      color: var(--muted); font-family: 'Barlow Condensed', sans-serif;
      font-size: 1.3rem; letter-spacing: .05em; text-transform: uppercase;
    }
    footer {
      border-top: 1px solid var(--border); padding: 1.2rem 2rem;
      text-align: center; font-size: .78rem; color: var(--muted);
    }
    footer a { color: var(--accent); }
    footer a:hover { text-decoration: underline; }
    .card-status { position: absolute; top: 8px; right: 8px; display: flex; gap: 4px; }
    .card-status .badge { margin: 0; }
    html[dir="rtl"] .card-status { right: auto; left: 8px; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 1rem; flex-wrap: wrap; }
    .toolbar .results-info { margin-bottom: 0; }
    .sort-wrap { display: flex; align-items: center; gap: .5rem; font-size: .75rem; color: var(--muted); }
    #sort {
      background: var(--bg3); border: 1px solid var(--border); border-radius: var(--radius);
      color: var(--text); font-family: inherit; font-size: .8rem; padding: 4px 8px;
    }
    .recent { margin-bottom: 1.5rem; }
    .recent-h {
      font-family: 'Barlow Condensed', sans-serif; font-size: .68rem; letter-spacing: .14em;
      text-transform: uppercase; color: var(--muted); font-weight: 700; margin-bottom: .5rem;
    }
    .recent-row { display: flex; gap: .6rem; overflow-x: auto; padding-bottom: .4rem; }
    .recent-card {
      flex: 0 0 auto; width: 170px; background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); overflow: hidden; display: flex; flex-direction: column;
      transition: border-color .15s;
    }
    .recent-card:hover { border-color: var(--accent); }
    .recent-card img { width: 100%; aspect-ratio: 16/9; object-fit: cover; display: block; }
    .recent-name { font-family: 'Barlow Condensed', sans-serif; font-weight: 700; font-size: .95rem; padding: .3rem .6rem 0; }
    .recent-date { font-family: 'JetBrains Mono', monospace; font-size: .6rem; color: var(--muted); padding: 0 .6rem .4rem; }
    @media (max-width: 700px) {
      .header-inner { flex-wrap: wrap; height: auto; padding: .6rem 0; gap: .5rem; }
      .header-right { display: none; }
      .hero { padding: 1.5rem 1rem .8rem; }
      .grid-wrap { padding: .5rem 1rem 3rem; }
      :root { --card-w: 260px; }
    }
  </style>
</head>
<body>

<header>
  <div class="header-inner">
    <div class="logo">CS2 <span>MAP ICONS</span></div>
    <span class="header-count">${totalMaps} <span data-i18n="maps">maps</span></span>

    <div class="search-wrap">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
      </svg>
      <input id="search" type="search" data-i18n-placeholder="searchPlaceholder"
             placeholder="Search maps…" autocomplete="off" spellcheck="false">
    </div>

    <div class="filter-pills">
      <button class="pill active" data-mode="all">All</button>
      <button class="pill" data-mode="Bomb Defuse">Defuse</button>
      <button class="pill" data-mode="Hostage">Hostage</button>
      <button class="pill" data-mode="Arms Race">Arms Race</button>
      <button class="pill" data-mode="Menu">Menu</button>
      <button class="pill" data-mode="Rush">Rush</button>
    </div>

    <div class="header-right">
      <span data-i18n="builtOn">Built</span> ${buildDate} &nbsp;·&nbsp;
      <a href="https://github.com/MurkyYT/cs2-map-icons" target="_blank" rel="noopener">GitHub ↗</a>
    </div>
    <a class="nav-link" href="changelog.html" data-i18n="changelog">Update log</a>
    <a class="nav-link" href="usage.html" data-i18n="apiDocs">API</a>
    ${starButton()}
    ${langSwitcherWidget()}
  </div>
</header>

<section class="hero">
  <h1>Counter-Strike 2<br><em data-i18n="heroTitle2">Map Icons</em></h1>
  <p data-i18n="heroDesc" data-i18n-vars='{"n":${totalMaps}}'>All ${totalMaps} maps auto-extracted from the game VPK on every update.</p>
</section>

<main class="grid-wrap">
  ${recentMaps.length ? `
  <section class="recent" id="recent">
    <h2 class="recent-h" data-i18n="recentlyAdded">Recently added</h2>
    <div class="recent-row">
      ${recentMaps.map(([k, m]) => `<a class="recent-card" href="maps/${k}.html">
        <img src="${(m.thumb_paths || [])[0] || DEFAULT_THUMB}" alt="" loading="lazy">
        <span class="recent-name">${esc(mapName(k))}</span>
        <span class="recent-date">${esc(m.first_seen)}</span>
      </a>`).join('\n      ')}
    </div>
  </section>` : ''}
  <div class="toolbar">
    <div class="results-info" id="results-info"></div>
    <label class="sort-wrap"><span data-i18n="sortBy">Sort</span>
      <select id="sort">
        <option value="az" data-i18n="sortAz">A–Z</option>
        <option value="new" data-i18n="sortNew">Newest first</option>
      </select>
    </label>
  </div>
  <div class="grid" id="grid">
    ${sorted.map(indexCard).join('\n')}
  </div>
  <div class="no-results" id="no-results" data-i18n="noMaps">No maps found</div>
</main>

<footer>
  <span data-i18n-html="footer">Auto-generated from <a href="https://github.com/MurkyYT/cs2-map-icons">MurkyYT/cs2-map-icons</a> · Not affiliated with Valve Corporation</span>
</footer>

${i18nScript(false)}
${starCountScript()}

<script>
  // thumbnail dots
  document.querySelectorAll('.card-image-wrap').forEach(wrap => {
    const thumb = wrap.querySelector('.card-thumb');
    const dots  = wrap.querySelectorAll('.dot');
    if (!thumb || !dots.length) return;
    dots.forEach(dot => {
      dot.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        thumb.src = dot.dataset.src;
        dots.forEach(d => d.classList.remove('active'));
        dot.classList.add('active');
      });
    });
  });

  // hover slideshow
  document.querySelectorAll('.card[data-thumbs]').forEach(card => {
    const wrap   = card.querySelector('.card-image-wrap');
    const thumb  = card.querySelector('.card-thumb');
    const dots   = Array.from(card.querySelectorAll('.dot'));
    const thumbs = JSON.parse(card.dataset.thumbs);
    let idx = 0, timer = null;
    const advance = () => {
      idx = (idx + 1) % thumbs.length;
      thumb.src = thumbs[idx];
      dots.forEach((d, i) => d.classList.toggle('active', i === idx));
    };
    wrap.addEventListener('mouseenter', () => { timer = setInterval(advance, 1400); });
    wrap.addEventListener('mouseleave', () => {
      clearInterval(timer); idx = 0;
      thumb.src = thumbs[0];
      dots.forEach((d, i) => d.classList.toggle('active', i === 0));
    });
  });

  // search + filter
  const TOTAL       = ${totalMaps};
  const cards       = Array.from(document.querySelectorAll('.card'));
  const grid        = document.getElementById('grid');
  const noResults   = document.getElementById('no-results');
  const resultsInfo = document.getElementById('results-info');
  const searchEl    = document.getElementById('search');
  let activeMode    = 'all';
  const sortEl      = document.getElementById('sort');
  const recentEl    = document.getElementById('recent');

  function applySort() {
    const byIdx = (a, b) => (+a.dataset.idx) - (+b.dataset.idx);
    const arr = cards.slice().sort(sortEl.value === 'new'
      ? (a, b) => (b.dataset.seen || '').localeCompare(a.dataset.seen || '') || byIdx(a, b)
      : byIdx);
    arr.forEach(c => grid.appendChild(c));
  }

  function getShowingText(vis) {
    const lang     = localStorage.getItem('cs2mi_lang') || '${DEFAULT_LANG}';
    const LANG_DATA = ${serializeLanguages()};
    const tpl = (LANG_DATA[lang] && LANG_DATA[lang].showingOf) || LANG_DATA['${DEFAULT_LANG}'].showingOf || '';
    return tpl.replace(/\\{\\{vis\\}\\}/g, vis).replace(/\\{\\{tot\\}\\}/g, TOTAL);
  }

  function update() {
    const q = searchEl.value.trim().toLowerCase();
    let visible = 0;
    cards.forEach(card => {
      const ok = (activeMode === 'all' || card.dataset.mode === activeMode)
              && (!q || card.dataset.name.includes(q) || card.dataset.key.includes(q));
      card.style.display = ok ? '' : 'none';
      if (ok) visible++;
    });
    noResults.style.display = visible === 0 ? 'block' : 'none';
    grid.style.display      = visible === 0 ? 'none'  : '';
    resultsInfo.textContent = (q || activeMode !== 'all') ? getShowingText(visible) : '';

    // keep the URL in sync so filtered views are shareable
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (activeMode !== 'all') sp.set('mode', activeMode);
    if (sortEl.value !== 'az') sp.set('sort', sortEl.value);
    if (recentEl) recentEl.style.display = (q || activeMode !== 'all') ? 'none' : '';
    history.replaceState(null, '', sp.toString() ? '?' + sp : location.pathname);
  }

  searchEl.addEventListener('input', update);
  sortEl.addEventListener('change', () => { applySort(); update(); });
  document.querySelectorAll('.pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      activeMode = pill.dataset.mode;
      update();
    });
  });

  // restore filters from ?q= and ?mode=
  const params = new URLSearchParams(location.search);
  if (params.get('q')) searchEl.value = params.get('q');
  const wantMode = params.get('mode');
  if (wantMode) {
    const p = Array.from(document.querySelectorAll('.pill')).find(x => x.dataset.mode === wantMode);
    if (p) {
      document.querySelectorAll('.pill').forEach(x => x.classList.remove('active'));
      p.classList.add('active');
      activeMode = wantMode;
    }
  }
  if (params.get('sort') === 'new') { sortEl.value = 'new'; applySort(); }
  if (params.get('q') || wantMode || params.get('sort')) update();

  // re-render the "showing x of y" text when the language changes
  const _orig = window.chooseLang;
  window.chooseLang = lang => { _orig(lang); update(); };
</script>
</body>
</html>`;

function mapPage([mapKey, map]) {
    const mode     = getMode(mapKey);
    const name     = mapName(mapKey);
    const imgSrc   = map.path || '';
    const thumbs   = map.thumb_paths || [];
    const radars   = map.radar_paths || [];
    const hasThumb = thumbs.length > 0;
    const hasRadar = radars.length > 0;

    const idx      = sorted.findIndex(([k]) => k === mapKey);
    const prev     = sorted[idx - 1];
    const next     = sorted[idx + 1];
    const prevLink = prev ? `<a class="nav-arrow" href="${prev[0]}.html">← ${esc(mapName(prev[0]))}</a>` : '<span></span>';
    const nextLink = next ? `<a class="nav-arrow" href="${next[0]}.html">${esc(mapName(next[0]))} →</a>` : '<span></span>';

    const pageTitle = `${name} (${mapKey}) – Radar, Icon & Screenshots | CS2 Map Icons`;
    const pageDesc  = `Download the ${name} (${mapKey}) ${hasRadar ? 'radar image, ' : ''}${map.radar_info ? 'radar coordinates, ' : ''}map icon and ${thumbs.length} screenshot${thumbs.length === 1 ? '' : 's'} from Counter-Strike 2. Extracted from the game files.`;
    const pageUrl   = `${SITE}/maps/${mapKey}.html`;
    const ogImage   = thumbs[0] || radars[0] || imgSrc || '';

    // related maps: next 8 of the same mode (wraps around), for internal linking
    const same    = sorted.filter(([k]) => getMode(k).label === mode.label);
    const si      = same.findIndex(([k]) => k === mapKey);
    const related = Array.from({ length: Math.min(8, same.length - 1) },
        (_, i) => same[(si + 1 + i) % same.length]);

    // radar_info (from available.json): overlay coordinates parsed from Valve's overview file
    const ri = map.radar_info && typeof map.radar_info.pos_x === 'number' ? map.radar_info : null;
    const fmt = n => String(Number(n)); // no rounding: keep full precision
    const riRows = ri ? ['pos_x', 'pos_y', 'scale', 'rotate', 'zoom']
        .filter(k => ri[k] !== undefined)
        .map(k => `<tr><td><code>${k}</code></td><td>${fmt(ri[k])}</td></tr>`).join('') : '';
    const riSections = ri ? Object.entries(ri.verticalsections || {})
        .sort(([, a], [, b]) => (b.AltitudeMax ?? 0) - (a.AltitudeMax ?? 0)) : [];
    const riJson = ri ? (({ path: _p, ...rest }) => JSON.stringify(rest, null, 2))(ri) : '';
    const riFormula = ri ? [
        `x_px = (${ri.pos_x < 0 ? `x + ${fmt(-ri.pos_x)}` : `x - ${fmt(ri.pos_x)}`}) / ${fmt(ri.scale)}`,
        `y_px = (${fmt(ri.pos_y)} - y) / ${fmt(ri.scale)}`,
    ].join('\n') : '';

    const rl     = radarList(mapKey, map);
    const levels = ri ? radarLevels(mapKey, map, ri) : [];
    const spawns = ri ? getSpawns(mapKey) : [];
    const rtData = ri && levels.length ? { pos_x: ri.pos_x, pos_y: ri.pos_y, scale: ri.scale, levels, spawns } : null;
    const isArch = isArchived(map);

    const introBits = [];
    if (hasRadar) introBits.push('radar overview');
    if (ri)       introBits.push('radar coordinates');
    if (imgSrc)   introBits.push('map icon');
    if (hasThumb) introBits.push(`${thumbs.length} screenshot${thumbs.length === 1 ? '' : 's'}`);

    return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  ${sharedHead}
  <title>${esc(pageTitle)}</title>
  <link rel="icon" type="image/x-icon" href="${imgSrc}">
  ${seoHead({
      title: pageTitle, desc: pageDesc, path: `maps/${mapKey}.html`, image: ogImage,
      jsonld: {
          '@context': 'https://schema.org', '@type': 'CollectionPage',
          name: pageTitle, description: pageDesc, url: pageUrl,
          ...(map.first_seen && map.first_seen !== BASELINE ? { datePublished: map.first_seen } : {}),
          image: [...radars, ...thumbs, imgSrc].filter(Boolean).slice(0, 10),
          breadcrumb: {
              '@type': 'BreadcrumbList',
              itemListElement: [
                  { '@type': 'ListItem', position: 1, name: 'CS2 Map Icons', item: `${SITE}/` },
                  { '@type': 'ListItem', position: 2, name, item: pageUrl },
              ],
          },
      },
  })}
  <style>
    .topbar {
      position: sticky; top: 0; z-index: 50;
      background: rgba(13,14,16,.92); backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; gap: 1rem;
      padding: 0 2rem; height: 48px;
    }
    .topbar-home {
      font-family: 'Barlow Condensed', sans-serif; font-weight: 900;
      color: var(--accent); font-size: .95rem; letter-spacing: .06em; text-transform: uppercase;
    }
    .topbar-home:hover { text-decoration: underline; }
    .topbar-sep { color: var(--muted); }
    .topbar-title { color: var(--text); font-family: 'JetBrains Mono', monospace; font-size: .72rem; }
    .topbar-mode {
      font-family: 'Barlow Condensed', sans-serif;
      font-size: .68rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase;
      padding: 3px 10px; border-radius: 100px;
      border: 1px solid var(--mode-c, var(--border)); color: var(--mode-c, var(--muted));
    }
    .topbar-right { margin-left: auto; display: flex; align-items: center; gap: 1rem; }
    .page-hero {
      display: grid; grid-template-columns: 1fr 340px;
      gap: 0; border-bottom: 1px solid var(--border); min-height: 360px;
    }
    @media (max-width: 820px) { .page-hero { grid-template-columns: 1fr; } }
    .slideshow { position: relative; background: #000; overflow: hidden; }
    .slide {
      position: absolute; inset: 0;
      background-size: cover; background-position: center;
      opacity: 0; transition: opacity .8s ease;
    }
    .slide.active { opacity: 1; }
    .slide img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .slide-count {
      position: absolute; bottom: 10px; right: 12px;
      font-family: 'JetBrains Mono', monospace; font-size: .6rem;
      letter-spacing: .12em; color: rgba(255,255,255,.5); z-index: 2;
    }
    .slide-progress {
      position: absolute; bottom: 0; left: 0;
      height: 2px; background: var(--accent); transition: width linear; z-index: 3;
    }
    .slide-empty {
      width: 100%; height: 100%; min-height: 300px;
      background: repeating-linear-gradient(
        -45deg, var(--bg3) 0, var(--bg3) 6px, var(--bg2) 6px, var(--bg2) 12px
      );
      display: flex; align-items: center; justify-content: center;
      font-size: .7rem; color: var(--muted); letter-spacing: .1em;
    }
    .sidebar {
      border-left: 1px solid var(--border); padding: 2rem;
      display: flex; flex-direction: column; gap: 1.5rem; background: var(--surface);
    }
    @media (max-width: 820px) { .sidebar { border-left: none; border-top: 1px solid var(--border); } }
    .map-title {
      font-family: 'Barlow Condensed', sans-serif;
      font-weight: 900; font-size: 2.2rem; line-height: 1; letter-spacing: -.01em;
    }
    .map-key-badge {
      display: inline-block; font-family: 'JetBrains Mono', monospace;
      font-size: .65rem; letter-spacing: .1em; padding: 3px 8px;
      background: var(--bg3); border: 1px solid var(--border);
      color: var(--muted); margin-top: .4rem; border-radius: 3px;
    }
    .map-icon-wrap { display: flex; align-items: center; gap: 1rem; }
    .map-icon-wrap img { width: 72px; height: 72px; object-fit: contain; filter: drop-shadow(0 2px 8px rgba(0,0,0,.7)); }
    .meta-table { width: 100%; border-collapse: collapse; }
    .meta-table tr { border-bottom: 1px solid var(--border); }
    .meta-table tr:last-child { border-bottom: none; }
    .meta-table td { padding: .4rem 0; font-size: .7rem; letter-spacing: .04em; vertical-align: top; }
    .meta-table td:first-child {
      color: var(--muted); width: 100px;
      text-transform: uppercase; letter-spacing: .1em; font-size: .62rem; padding-right: 1rem;
    }
    .meta-table a { color: var(--accent); }
    .meta-table a:hover { text-decoration: underline; }
    .hash-val { font-family: 'JetBrains Mono', monospace; font-size: .6rem; word-break: break-all; color: var(--muted); }
    .dl-section { border-top: 1px solid var(--border); padding: 2rem; }
    .section-label {
      font-family: 'Barlow Condensed', sans-serif;
      font-size: .68rem; letter-spacing: .14em; text-transform: uppercase;
      color: var(--muted); margin-bottom: 1rem; font-weight: 700;
    }
    .map-intro { color: var(--muted); font-size: .85rem; margin-bottom: 1.2rem; max-width: 720px; }
    .map-intro code { font-family: 'JetBrains Mono', monospace; font-size: .75rem; color: var(--accent); }
    .ri-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 1.5rem; }
    .ri-table { border-collapse: collapse; width: 100%; max-width: 420px; }
    .ri-table tr { border-bottom: 1px solid var(--border); }
    .ri-table tr:last-child { border-bottom: none; }
    .ri-table th {
      text-align: left; font-family: 'Barlow Condensed', sans-serif; font-size: .65rem; font-weight: 700;
      letter-spacing: .12em; text-transform: uppercase; color: var(--muted); padding: .3rem 1rem .3rem 0;
    }
    .ri-table td { padding: .35rem 1rem .35rem 0; font-size: .8rem; font-family: 'JetBrains Mono', monospace; }
    .ri-table td:first-child code { color: var(--accent); }
    .ri-sub { font-family: 'Barlow Condensed', sans-serif; font-size: .68rem; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); margin: 1rem 0 .4rem; font-weight: 700; }
    .ri-formula {
      background: var(--bg3); border: 1px solid var(--border); border-radius: var(--radius);
      padding: .7rem .9rem; font-family: 'JetBrains Mono', monospace; font-size: .72rem;
      overflow-x: auto; white-space: pre; color: var(--text);
    }
    .ri-note { color: var(--muted); font-size: .75rem; margin-top: .5rem; max-width: 520px; }
    .ri-links { display: flex; align-items: center; gap: .9rem; flex-wrap: wrap; margin-top: 1.2rem; font-size: .7rem; letter-spacing: .06em; }
    .ri-links a { color: var(--accent); }
    .ri-links a:hover { text-decoration: underline; }
    .ri-links .copy-btn { padding: 3px 8px; font-size: .65rem; }
    .rt { max-width: 640px; margin-bottom: 1.5rem; }
    .rt-tabs { display: flex; gap: .4rem; margin-bottom: .6rem; flex-wrap: wrap; }
    .rt-tab {
      font-family: 'Barlow Condensed', sans-serif; font-size: .8rem; font-weight: 600;
      letter-spacing: .05em; text-transform: uppercase; padding: 3px 12px; border-radius: 100px;
      border: 1px solid var(--border); background: transparent; color: var(--muted); cursor: pointer;
    }
    .rt-tab:hover { border-color: var(--accent); color: var(--accent); }
    .rt-tab.active { background: var(--accent); border-color: var(--accent); color: #000; }
    .rt-box {
      position: relative; aspect-ratio: 1 / 1; background: var(--bg3); border: 1px solid var(--border);
      border-radius: var(--radius); overflow: hidden; cursor: crosshair; user-select: none; touch-action: manipulation;
    }
    .rt-box img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; display: block; filter: none; }
    .rt-img2 { opacity: 0; pointer-events: none; }
    .rt-pin {
      position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%;
      border: 2px solid var(--accent2); background: rgba(224,82,82,.25); pointer-events: none;
    }
    .rt-mk {
      position: absolute; transform: translate(-50%, -50%); font: 700 .55rem 'JetBrains Mono', monospace;
      padding: 1px 4px; border-radius: 3px; color: #000; box-shadow: 0 1px 4px rgba(0,0,0,.6);
    }
    .rt-mk-ct { background: #3a9bd5; } .rt-mk-t { background: #e8a020; }
    .rt-mk-hostage { background: #6bbf6b; } .rt-mk-other { background: #aaa; }
    .rt-read { display: block; margin-top: .5rem; font-family: 'JetBrains Mono', monospace; font-size: .72rem; color: var(--muted); min-height: 1.2em; }
    .rt-form, .rt-opts { display: flex; align-items: center; gap: .8rem; flex-wrap: wrap; margin-top: .6rem; font-size: .72rem; color: var(--muted); }
    .rt-form label, .rt-opts label { display: flex; align-items: center; gap: .4rem; }
    .rt-form input[type=number] {
      width: 110px; background: var(--bg3); border: 1px solid var(--border); border-radius: var(--radius);
      color: var(--text); font-family: 'JetBrains Mono', monospace; font-size: .75rem; padding: 4px 8px;
    }
    .rt-form .copy-btn { padding: 4px 8px; }
    .rt-opts input[type=range] { width: 140px; }
    .rt-alt { font-family: 'JetBrains Mono', monospace; font-size: .68rem; color: var(--muted); margin-top: .5rem; min-height: 1em; }
    .related { list-style: none; display: flex; flex-wrap: wrap; gap: .5rem; }
    .related a {
      display: inline-block;
      font-family: 'Barlow Condensed', sans-serif; font-weight: 600; font-size: .85rem;
      padding: 3px 10px; border: 1px solid var(--border); border-radius: 100px; color: var(--text);
    }
    .related a:hover { border-color: var(--accent); color: var(--accent); }
    .dl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px; }
    .dl-card {
      border: 1px solid var(--border); background: var(--surface);
      display: flex; flex-direction: column; border-radius: var(--radius);
      overflow: hidden; transition: border-color .15s;
    }
    .dl-card:hover { border-color: var(--accent); }
    .dl-card img {
      width: 100%; aspect-ratio: 16/9; object-fit: cover; display: block;
      border-bottom: 1px solid var(--border); filter: saturate(.7); transition: filter .2s;
    }
    .dl-card:hover img { filter: saturate(1); }
    .dl-card-label {
      padding: .4rem .6rem; font-size: .62rem; letter-spacing: .08em;
      display: flex; justify-content: space-between; align-items: center; color: var(--muted);
    }
    .dl-card-label a { color: var(--accent); font-size: .6rem; }
    .dl-card-label a:hover { text-decoration: underline; }
    .dl-card-square img { aspect-ratio: 1/1; object-fit: contain; background: var(--bg3); padding: 8px; }
    .dl-actions { display: flex; align-items: center; gap: 6px; }
    .copy-btn {
      background: transparent; border: 1px solid var(--border); color: var(--muted);
      font-family: inherit; font-size: .6rem; line-height: 1; padding: 2px 5px;
      border-radius: 3px; cursor: pointer; transition: border-color .15s, color .15s;
    }
    .copy-btn:hover { border-color: var(--accent); color: var(--accent); }
    .copy-btn.copied { border-color: #6bbf6b; color: #6bbf6b; }
    .map-nav {
      border-top: 1px solid var(--border);
      display: flex; justify-content: space-between; align-items: center;
      padding: 1rem 2rem; font-size: .7rem; letter-spacing: .06em;
    }
    .nav-arrow { color: var(--accent); }
    .nav-arrow:hover { text-decoration: underline; }
    footer {
      border-top: 1px solid var(--border); padding: .8rem 2rem;
      font-size: .62rem; color: var(--muted); letter-spacing: .06em;
      display: flex; justify-content: space-between;
    }
    footer a { color: var(--accent); }
    footer a:hover { text-decoration: underline; }
  </style>
</head>
<body>

<div class="topbar">
  <a class="topbar-home" href="../index.html">CS2</a>
  <span class="topbar-sep">/</span>
  <span class="topbar-title">${mapKey}</span>
  <div class="topbar-mode" style="--mode-c:${mode.color}">${mode.label}</div>
  <div class="topbar-right"><a class="nav-link" href="../changelog.html" data-i18n="changelog">Update log</a>${starButton()}${langSwitcherWidget()}</div>
</div>

<div class="page-hero">
  <div class="slideshow" id="ss">
    ${hasThumb
      ? thumbs.map((t, i) => `<div class="slide${i===0?' active':''}"><img src="${t}" alt="${esc(name)} screenshot ${i+1} (${mapKey})" ${i === 0 ? 'fetchpriority="high"' : 'loading="lazy"'}></div>`).join('\n    ')
      : `<div class="slide-empty"><span data-i18n="noScreenshots">no screenshots available</span></div>`}
    ${hasThumb && thumbs.length > 1 ? `
    <div class="slide-count" id="sc">1 / ${thumbs.length}</div>
    <div class="slide-progress" id="sp"></div>` : ''}
  </div>

  <aside class="sidebar">
    <div>
      <h1 class="map-title">${name}</h1>
      <div class="map-key-badge">${mapKey}</div>${statusBadges(map)}
    </div>

    ${imgSrc ? `
    <div class="map-icon-wrap">
      <img src="${imgSrc}" alt="${esc(name)} map icon">
      <span style="font-size:.68rem;color:var(--muted);letter-spacing:.06em;" data-i18n="iconLabel">map icon</span>
    </div>` : ''}

    <table class="meta-table">
      <tr><td data-i18n="modeLabel">Mode</td><td>${mode.label}</td></tr>
      <tr><td data-i18n="keyLabel">Key</td><td>${mapKey}</td></tr>
      ${map.first_seen ? `<tr><td data-i18n="firstSeenLabel">First seen</td><td>${esc(map.first_seen)}</td></tr>` : ''}
      <tr><td data-i18n="screenshotsLabel">Screenshots</td><td>${thumbs.length}</td></tr>
      <tr><td data-i18n="radarsLabel">Radars</td><td>${radars.length}</td></tr>
      ${map.hash  ? `<tr><td data-i18n="vpkHashLabel">VPK Hash</td><td><span class="hash-val">${map.hash}</span></td></tr>` : ''}
      ${imgSrc    ? `<tr><td data-i18n="iconLabel">Icon</td><td><a href="${imgSrc}" target="_blank">icon.png ↗</a></td></tr>` : ''}
      ${hasRadar  ? `<tr><td data-i18n="radarLabel">Radar</td><td><a href="${radars[0]}" target="_blank">radar.png ↗</a></td></tr>` : ''}
    </table>
  </aside>
</div>

${(hasThumb || hasRadar || imgSrc) ? `
<section class="dl-section">
  <h2 class="section-label" data-i18n="assetsSection">Assets</h2>
  <p class="map-intro">${esc(name)} (<code>${mapKey}</code>) is a ${mode.label} map in Counter-Strike 2. Download its ${introBits.join(', ')} below.${isArch ? ' This map is not present in the current game files.' : ''}</p>
  <div class="dl-grid">
    ${imgSrc ? `
    <div class="dl-card dl-card-square">
      <img src="${imgSrc}" alt="${esc(name)} map icon (${mapKey})" loading="lazy">
      <div class="dl-card-label">
        <span data-i18n="mapIcon">Map Icon</span>
        <span class="dl-actions">
          <button type="button" class="copy-btn" data-url="${cdn(imgSrc)}" title="Copy URL" aria-label="Copy URL">⧉</button>
          <a href="${imgSrc}" target="_blank" rel="noopener">↗ png</a>
        </span>
      </div>
    </div>` : ''}
    ${radars.map((r, i) => `
    <div class="dl-card dl-card-square">
      <img src="${r}" alt="${esc(name)} radar overview${radars.length > 1 ? ' – ' + esc(rl[i].label) : ''} (${mapKey})" loading="lazy">
      <div class="dl-card-label">
        <span><span data-i18n="radarLabel">Radar</span>${radars.length > 1 ? ' – ' + esc(rl[i].label) : ''}</span>
        <span class="dl-actions">
          <button type="button" class="copy-btn" data-url="${cdn(r)}" title="Copy URL" aria-label="Copy URL">⧉</button>
          <a href="${r}" target="_blank" rel="noopener">↗ png</a>
        </span>
      </div>
    </div>`).join('')}
    ${thumbs.map((t, i) => `
    <div class="dl-card">
      <img src="${t}" alt="${esc(name)} screenshot ${i+1} (${mapKey})" loading="lazy">
      <div class="dl-card-label">
        <span><span data-i18n="screenshot">Screenshot</span>${thumbs.length > 1 ? ` ${i+1}` : ''}</span>
        <span class="dl-actions">
          <button type="button" class="copy-btn" data-url="${cdn(t)}" title="Copy URL" aria-label="Copy URL">⧉</button>
          <a href="${t}" target="_blank" rel="noopener">↗ png</a>
        </span>
      </div>
    </div>`).join('')}
  </div>
</section>` : ''}

${ri ? `
<section class="dl-section" id="radar-info">
  <h2 class="section-label" data-i18n="radarInfo">Radar info</h2>
  <p class="map-intro">Overlay values for the ${esc(name)} radar image. Use them to convert in-game world coordinates to pixel positions on the 1024×1024 radar.</p>
  ${rtData ? `
  <div class="rt" id="rt">
    ${levels.length > 1 ? `<div class="rt-tabs">${levels.map((l, i) =>
      `<button type="button" class="rt-tab${i === 0 ? ' active' : ''}" data-i="${i}">${esc(l.name)}</button>`).join('')}</div>` : ''}
    <div class="rt-box" id="rt-box">
      <img id="rt-img" src="${levels[0].src}" alt="${esc(name)} radar (${mapKey})" draggable="false">
      <img id="rt-img2" class="rt-img2" alt="" aria-hidden="true" draggable="false">
      <div id="rt-markers"></div>
      <div id="rt-pin" class="rt-pin" hidden></div>
    </div>
    <span class="rt-read" id="rt-read">Hover or tap the radar to read world coordinates</span>
    <div class="rt-form">
      <label>X <input id="rt-x" type="number" step="any" inputmode="decimal"></label>
      <label>Y <input id="rt-y" type="number" step="any" inputmode="decimal"></label>
      <button type="button" class="copy-btn" id="rt-copy" data-url="">⧉ copy x, y</button>
    </div>
    ${levels.length > 1 || spawns.length ? `<div class="rt-opts">
      ${levels.length > 1 ? `<label><span id="rt-blend-lbl">Blend</span> <input type="range" id="rt-blend" min="0" max="100" value="0"></label>` : ''}
      ${spawns.length ? `<label><input type="checkbox" id="rt-spawns"> Show spawns &amp; hostages</label>` : ''}
    </div>` : ''}
    <div class="rt-alt" id="rt-alt"></div>
    <script type="application/json" id="rt-data">${JSON.stringify(rtData).replace(/</g, '\\u003c')}<\/script>
  </div>` : ''}
  <div class="ri-grid">
    <div>
      <table class="ri-table">${riRows}</table>
      <div class="ri-sub">World → pixel</div>
      <pre class="ri-formula">${esc(riFormula)}</pre>
    </div>
    ${riSections.length > 1 ? `
    <div>
      <table class="ri-table">
        <tr><th>Section</th><th>AltitudeMin</th><th>AltitudeMax</th></tr>
        ${riSections.map(([n, v]) => `<tr><td><code>${esc(n)}</code></td><td>${v.AltitudeMin ?? '–'}</td><td>${v.AltitudeMax ?? '–'}</td></tr>`).join('')}
      </table>
      <p class="ri-note">Each section is a separate radar level: <code>default</code> is the main radar image, any other section uses the image with its name in the file name (e.g. <code>${mapKey}_${esc(riSections.find(([n]) => n !== 'default')?.[0] || 'lower')}_radar</code>). Pick the section where the player's Z falls between AltitudeMin and AltitudeMax.</p>
    </div>` : ''}
    ${spawns.length ? `
    <div>
      <table class="ri-table">
        <tr><th>Marker</th><th>x</th><th>y</th></tr>
        ${spawns.map(sp => `<tr><td><code>${esc(sp.label)}</code></td><td>${sp.fx}</td><td>${sp.fy}</td></tr>`).join('')}
      </table>
      <p class="ri-note">Marker positions are fractions (0–1) of the radar image, as given in the map's overview file.</p>
    </div>` : ''}
  </div>
  <div class="ri-links">
    <button type="button" class="copy-btn" data-url="${esc(riJson)}" title="Copy radar info as JSON" aria-label="Copy radar info as JSON">⧉ copy JSON</button>
    ${ri.path ? `<a href="${ri.path}" target="_blank" rel="noopener">source .txt ↗</a>` : ''}
    <a href="../api/maps/${mapKey}.json">this map JSON ↗</a>
    <a href="../api/maps.json">all maps JSON ↗</a>
    <a href="../usage.html">API docs ↗</a>
  </div>
</section>` : ''}

${related.length ? `
<section class="dl-section">
  <h2 class="section-label" data-i18n="relatedMaps">Related maps</h2>
  <ul class="related">
    ${related.map(([k, m]) => `<li><a href="${k}.html">${esc(mapName(k))}</a></li>`).join('\n    ')}
  </ul>
</section>` : ''}

<nav class="map-nav">
  ${prevLink}
  <a href="../index.html" style="color:var(--muted);font-size:.65rem;letter-spacing:.1em" data-i18n="allMaps">ALL MAPS</a>
  ${nextLink}
</nav>

<footer>
  <span><a href="https://github.com/MurkyYT/cs2-map-icons">MurkyYT/cs2-map-icons</a> · <span data-i18n="notAffiliated">not affiliated with valve</span></span>
  <span>${buildDate}</span>
</footer>

${i18nScript(true)}
${starCountScript()}

<script>
  document.querySelectorAll('.copy-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const url = btn.dataset.url;
      try {
        await navigator.clipboard.writeText(url);
      } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e2) {}
        document.body.removeChild(ta);
      }
      const original = btn.textContent;
      btn.textContent = '✓';
      btn.classList.add('copied');
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.textContent = original;
        btn.classList.remove('copied');
      }, 1200);
    });
  });
</script>

${rtData ? `
<script>
(function () {
  var D = JSON.parse(document.getElementById('rt-data').textContent);
  var box = document.getElementById('rt-box'), img = document.getElementById('rt-img'), img2 = document.getElementById('rt-img2');
  var markers = document.getElementById('rt-markers'), pin = document.getElementById('rt-pin');
  var read = document.getElementById('rt-read'), xin = document.getElementById('rt-x'), yin = document.getElementById('rt-y');
  var copyBtn = document.getElementById('rt-copy'), alt = document.getElementById('rt-alt');
  var tabs = document.querySelectorAll('.rt-tab'), blend = document.getElementById('rt-blend');
  var blendLbl = document.getElementById('rt-blend-lbl'), spawnCb = document.getElementById('rt-spawns');
  var cur = 0, S = 1024;

  function fmt(n) { return String(Math.round(n * 10) / 10); }
  function toWorld(fx, fy) { return { x: D.pos_x + fx * S * D.scale, y: D.pos_y - fy * S * D.scale }; }
  function toFrac(x, y) { return { fx: (x - D.pos_x) / D.scale / S, fy: (D.pos_y - y) / D.scale / S }; }
  function place(el, fx, fy) { el.style.left = (fx * 100) + '%'; el.style.top = (fy * 100) + '%'; }

  function drawMarkers() {
    markers.innerHTML = '';
    if (!spawnCb || !spawnCb.checked || D.levels[cur].name !== 'default') return;
    D.spawns.forEach(function (s) {
      var m = document.createElement('div');
      m.className = 'rt-mk rt-mk-' + s.kind; m.title = s.label; m.textContent = s.short;
      place(m, s.fx, s.fy); markers.appendChild(m);
    });
  }
  function setLevel(i) {
    cur = i;
    var l = D.levels[i];
    img.src = l.src;
    tabs.forEach(function (t, j) { t.classList.toggle('active', j === i); });
    if (blend) {
      var other = D.levels[(i + 1) % D.levels.length];
      img2.src = other.src;
      blendLbl.textContent = 'Blend with ' + other.name;
    }
    alt.textContent = (l.min !== undefined && l.max !== undefined) ? 'Z range: ' + l.min + ' to ' + l.max : '';
    drawMarkers();
  }
  function sync() {
    var x = parseFloat(xin.value), y = parseFloat(yin.value);
    if (!isFinite(x) || !isFinite(y)) { pin.hidden = true; return; }
    var f = toFrac(x, y);
    copyBtn.dataset.url = fmt(x) + ', ' + fmt(y);
    if (f.fx < 0 || f.fx > 1 || f.fy < 0 || f.fy > 1) { pin.hidden = true; return; }
    place(pin, f.fx, f.fy); pin.hidden = false;
  }
  function frac(e) {
    var r = box.getBoundingClientRect();
    return { fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height };
  }
  box.addEventListener('pointermove', function (e) {
    var f = frac(e), w = toWorld(f.fx, f.fy);
    read.textContent = 'x ' + fmt(w.x) + '    y ' + fmt(w.y);
  });
  box.addEventListener('click', function (e) {
    var f = frac(e), w = toWorld(f.fx, f.fy);
    xin.value = fmt(w.x); yin.value = fmt(w.y); sync();
  });
  xin.addEventListener('input', sync); yin.addEventListener('input', sync);
  tabs.forEach(function (t) { t.addEventListener('click', function () { setLevel(+t.dataset.i); }); });
  if (blend) blend.addEventListener('input', function () { img2.style.opacity = blend.value / 100; });
  if (spawnCb) spawnCb.addEventListener('change', drawMarkers);
  setLevel(0);
})();
<\/script>` : ''}

${hasThumb && thumbs.length > 1 ? `
<script>
  (function() {
    const INTERVAL = 4500;
    const slides   = Array.from(document.querySelectorAll('.slide'));
    const countEl  = document.getElementById('sc');
    const progEl   = document.getElementById('sp');
    let cur = 0;
    function goTo(n) {
      slides[cur].classList.remove('active');
      cur = (n + slides.length) % slides.length;
      slides[cur].classList.add('active');
      if (countEl) countEl.textContent = (cur + 1) + ' / ' + slides.length;
      runProgress();
    }
    function runProgress() {
      if (!progEl) return;
      progEl.style.transition = 'none'; progEl.style.width = '0%';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        progEl.style.transition = 'width ' + INTERVAL + 'ms linear';
        progEl.style.width = '100%';
      }));
    }
    runProgress();
    setInterval(() => goTo(cur + 1), INTERVAL);
  })();
<\/script>` : ''}

</body>
</html>`;
}

// keep hand-placed files (custom domain, Search Console / Bing verification, .nojekyll)
const kept = {};
if (fs.existsSync(outDir)) {
    for (const f of fs.readdirSync(outDir)) {
        if (/^(CNAME|\.nojekyll|google[0-9a-f]+\.html|BingSiteAuth\.xml)$/.test(f))
            kept[f] = fs.readFileSync(path.join(outDir, f));
    }
}
fs.rmSync(outDir, { recursive: true, force: true });

[outDir, mapsDir].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

for (const [f, buf] of Object.entries(kept)) fs.writeFileSync(path.join(outDir, f), buf);

fs.writeFileSync(outFile, indexHTML, 'utf8');
console.log(`Index written -> ${outFile}  (${sorted.length} maps)`);

let count = 0;
for (const entry of sorted) {
    const [mapKey] = entry;
    fs.writeFileSync(path.join(mapsDir, `${mapKey}.html`), mapPage(entry), 'utf8');
    count++;
}
console.log(`Map pages written -> ${mapsDir}/  (${count} pages)`);

fs.writeFileSync(path.join(outDir, 'changelog.html'), changelogPage(), 'utf8');
console.log(`Changelog written -> ${path.join(outDir, 'changelog.html')}  (${changelog.length} entries)`);

// ── SEO files: sitemap, robots, Atom feed, JSON API ─────────────────────────
function writeSeoFiles() {
    const lastDate = changelog[0]?.date || new Date();
    const lastmod  = lastDate.toISOString().slice(0, 10);

    // sitemap.xml (with image entries for Google Images)
    const urls = [
        { loc: `${SITE}/`, images: [] },
        { loc: `${SITE}/changelog.html`, images: [] },
        { loc: `${SITE}/usage.html`, images: [] },
        ...sorted.map(([k, m]) => ({
            loc: `${SITE}/maps/${k}.html`,
            images: [m.path, ...(m.radar_paths || []), ...(m.thumb_paths || [])].filter(Boolean),
        })),
    ];
    fs.writeFileSync(path.join(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.map(u => `  <url><loc>${esc(u.loc)}</loc><lastmod>${lastmod}</lastmod>${
    u.images.map(i => `<image:image><image:loc>${esc(i)}</image:loc></image:image>`).join('')}</url>`).join('\n')}
</urlset>
`, 'utf8');

    // robots.txt
    fs.writeFileSync(path.join(outDir, 'robots.txt'),
        `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`, 'utf8');

    // feed.xml (Atom) from the changelog
    const entries = changelog.slice(0, 50).map(e => {
        const n = Object.values(e.groups).reduce((s, g) => s + g.length, 0);
        const bits = [];
        if (e.added.length)   bits.push(`New maps: ${e.added.map(m => m.key).join(', ')}`);
        if (e.removed.length) bits.push(`Removed from game files: ${e.removed.map(m => m.key).join(', ')}`);
        bits.push(`${n} asset file${n === 1 ? '' : 's'} changed`);
        return `  <entry>
    <id>${esc(REPO_URL)}/commit/${esc(e.hash)}</id>
    <title>Manifest ${esc(e.manifest || '?')}</title>
    <updated>${e.date.toISOString()}</updated>
    <link href="${esc(REPO_URL)}/releases/tag/manifest-${esc(e.manifest)}"/>
    <summary>${esc(bits.join(' · '))}</summary>
  </entry>`;
    }).join('\n');
    fs.writeFileSync(path.join(outDir, 'feed.xml'), `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>CS2 Map Icons - Update log</title>
  <id>${SITE}/</id>
  <link rel="self" href="${SITE}/feed.xml"/>
  <link href="${SITE}/changelog.html"/>
  <updated>${lastDate.toISOString()}</updated>
${entries}
</feed>
`, 'utf8');

    // JSON API for developers
    fs.mkdirSync(path.join(outDir, 'api'), { recursive: true });
    fs.copyFileSync(dataFile, path.join(outDir, 'api', 'maps.json'));

    console.log(`SEO files written -> sitemap.xml, robots.txt, feed.xml, api/maps.json  (${urls.length} urls)`);
}
writeSeoFiles();


// ── Extra pages: API docs, 404, per-map JSON ────────────────────────────────
const subpageCss = `
    .topbar {
      position: sticky; top: 0; z-index: 50;
      background: rgba(13,14,16,.92); backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; gap: 1rem; padding: 0 2rem; height: 48px;
    }
    .topbar-home {
      font-family: 'Barlow Condensed', sans-serif; font-weight: 900;
      color: var(--accent); font-size: .95rem; letter-spacing: .06em; text-transform: uppercase;
    }
    .topbar-home:hover { text-decoration: underline; }
    .topbar-sep { color: var(--muted); }
    .topbar-title { font-family: 'JetBrains Mono', monospace; font-size: .72rem; }
    .topbar-right { margin-left: auto; display: flex; align-items: center; gap: 1rem; }
    .doc { max-width: 900px; margin: 0 auto; padding: 2.5rem 2rem 4rem; }
    .doc h1 { font-family: 'Barlow Condensed', sans-serif; font-weight: 900; font-size: clamp(2rem, 4vw, 3rem); line-height: 1; margin-bottom: .6rem; }
    .doc h2 { font-family: 'Barlow Condensed', sans-serif; font-weight: 700; font-size: 1.4rem; margin: 2rem 0 .5rem; }
    .doc p, .doc li { color: var(--muted); max-width: 720px; margin-bottom: .6rem; }
    .doc ul { padding-left: 1.2rem; }
    .doc a { color: var(--accent); }
    .doc a:hover { text-decoration: underline; }
    .doc code { font-family: 'JetBrains Mono', monospace; font-size: .78rem; color: var(--accent); }
    .doc pre {
      background: var(--bg3); border: 1px solid var(--border); border-radius: var(--radius);
      padding: .8rem 1rem; overflow-x: auto; margin: .6rem 0 1rem;
    }
    .doc pre code { color: var(--text); font-size: .74rem; line-height: 1.55; }
    .doc table { border-collapse: collapse; width: 100%; margin: .6rem 0 1rem; font-size: .82rem; }
    .doc th, .doc td { text-align: left; padding: .4rem .8rem .4rem 0; border-bottom: 1px solid var(--border); vertical-align: top; }
    .doc th { font-family: 'Barlow Condensed', sans-serif; font-size: .68rem; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
    .doc td:last-child { color: var(--muted); }
    @media (max-width: 600px) { .doc { padding: 1.5rem 1rem 3rem; } }`;

function topbar(title, titleKey) {
    return `<div class="topbar">
  <a class="topbar-home" href="${SITE}/">CS2</a>
  <span class="topbar-sep">/</span>
  <span class="topbar-title" data-i18n="${titleKey}">${title}</span>
  <div class="topbar-right"><a class="nav-link" href="${SITE}/changelog.html" data-i18n="changelog">Update log</a>${starButton()}${langSwitcherWidget()}</div>
</div>`;
}

function usagePage() {
    const ex = sorted.find(([k, m]) => k === 'de_nuke' && m.radar_info) || sorted.find(([, m]) => m.radar_info) || sorted[0];
    const exKey = ex[0];
    const code = {
        fetch: [
            "const base = '" + SITE + "/api';",
            "const all = await (await fetch(base + '/maps.json')).json();          // every map",
            "const map = await (await fetch(base + '/maps/" + exKey + ".json')).json(); // one map",
            "console.log(map.name, map.radar_info, map.radars);",
        ],
        js: [
            "// World coordinates -> pixel position on the 1024x1024 radar image",
            "function worldToRadar(info, x, y) {",
            "  return { x: (x - info.pos_x) / info.scale, y: (info.pos_y - y) / info.scale };",
            "}",
            "",
            "// Multi-level maps: pick the radar level from the player's Z",
            "function pickLevel(info, z) {",
            "  const s = info.verticalsections;",
            "  if (!s) return 'default';",
            "  return Object.keys(s).find(k => z >= s[k].AltitudeMin && z < s[k].AltitudeMax) || 'default';",
            "}",
            "",
            "// then use the radar whose `level` matches: map.radars.find(r => r.level === level)",
        ],
        py: [
            "def world_to_radar(info, x, y):",
            "    \"\"\"World coordinates -> pixel position on the 1024x1024 radar image.\"\"\"",
            "    return (x - info['pos_x']) / info['scale'], (info['pos_y'] - y) / info['scale']",
            "",
            "def pick_level(info, z):",
            "    for name, s in (info.get('verticalsections') or {}).items():",
            "        if s['AltitudeMin'] <= z < s['AltitudeMax']:",
            "            return name",
            "    return 'default'",
        ],
    };
    const pre = lines => `<pre><code>${esc(lines.join('\n'))}</code></pre>`;
    const fields = [
        ['key, name, mode', 'Map key (e.g. <code>de_dust2</code>), display name, game mode.'],
        ['page', 'URL of the map page on this site.'],
        ['first_seen', 'Date the map was first detected, or <code>null</code>. The earliest date is when tracking began, not a release date.'],
        ['archived', '<code>true</code> if the map icon is not present in the current game files.'],
        ['icon', 'Map icon URL (PNG).'],
        ['radars[]', 'Radar images: <code>label</code> (readable name), <code>level</code> (<code>default</code>, <code>lower</code>, …) and <code>url</code>.'],
        ['radar_info', '<code>pos_x</code>, <code>pos_y</code>, <code>scale</code>, optional <code>rotate</code>, <code>zoom</code>, <code>verticalsections</code>, and <code>path</code> to the original overview file. <code>null</code> when unavailable.'],
        ['markers[]', 'Spawn / hostage positions as fractions (0–1) of the radar image, when available.'],
        ['screenshots[]', 'Screenshot URLs.'],
    ];
    return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  ${sharedHead}
  <title>API & Usage – CS2 Map Icons</title>
  <link rel="icon" type="image/x-icon" href="https://developer.valvesoftware.com/w/images/6/61/Csgo_icon_competitive.png">
  ${seoHead({
      title: 'API & Usage – CS2 Map Icons',
      desc: 'JSON API for Counter-Strike 2 map icons, radar images and radar coordinates (pos_x, pos_y, scale), with code to convert world coordinates to radar pixels.',
      path: 'usage.html',
  })}
  <style>${subpageCss}</style>
</head>
<body>
${topbar('API &amp; usage', 'apiDocs')}
<main class="doc">
  <h1>API &amp; usage</h1>
  <p>Everything on this site is also available as static JSON, so you can use it in bots, overlays and stat sites. No keys, CORS is open, and the files are rebuilt after every game update.</p>

  <h2>Endpoints</h2>
  <ul>
    <li><a href="${SITE}/api/maps.json"><code>/api/maps.json</code></a>: the full manifest with every map.</li>
    <li><code>/api/maps/&lt;key&gt;.json</code>: one map, e.g. <a href="${SITE}/api/maps/${exKey}.json"><code>/api/maps/${exKey}.json</code></a>.</li>
    <li><a href="${SITE}/feed.xml"><code>/feed.xml</code></a>: Atom feed of map-asset updates.</li>
  </ul>
  ${pre(code.fetch)}

  <h2>Per-map JSON fields</h2>
  <table>
    <tr><th>Field</th><th>Description</th></tr>
    ${fields.map(([f, d]) => `<tr><td><code>${f}</code></td><td>${d}</td></tr>`).join('\n    ')}
  </table>

  <h2>Images</h2>
  <p>Image URLs in the JSON point to <code>raw.githubusercontent.com</code>. For production use, the same files are served faster through jsDelivr by swapping the prefix:</p>
  ${pre([
      'https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/main/images/<file>',
      'https://cdn.jsdelivr.net/gh/MurkyYT/cs2-map-icons@main/images/<file>',
  ])}
  <p>Radar file names vary between maps, so use the URLs from the <code>radars</code> array instead of building them yourself.</p>

  <h2>Radar coordinates</h2>
  <p>A radar image covers 1024 × 1024 units of the radar space. Convert a world position <code>(x, y)</code> to a pixel with <code>pos_x</code>, <code>pos_y</code> and <code>scale</code>. <code>rotate</code> and <code>zoom</code> are passed through from the overview file as-is and are not used by these snippets.</p>
  <h2>JavaScript</h2>
  ${pre(code.js)}
  <h2>Python</h2>
  ${pre(code.py)}
  <p>Every map page also has an interactive radar tool to check coordinates: click the radar to read the world X/Y.</p>

  <h2>Source</h2>
  <p>Data and images are extracted from the game files by <a href="${REPO_URL}" target="_blank" rel="noopener">MurkyYT/cs2-map-icons</a>. Not affiliated with Valve.</p>
</main>
<footer>
  <span><a href="${REPO_URL}">MurkyYT/cs2-map-icons</a> · <span data-i18n="notAffiliated">not affiliated with valve</span></span>
  <span>${buildDate}</span>
</footer>
${i18nScript(true)}
${starCountScript()}
</body>
</html>`;
}

function notFoundPage() {
    return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  ${sharedHead}
  <title>Page not found – CS2 Map Icons</title>
  <meta name="robots" content="noindex">
  <link rel="icon" type="image/x-icon" href="https://developer.valvesoftware.com/w/images/6/61/Csgo_icon_competitive.png">
  <style>${subpageCss}</style>
</head>
<body>
${topbar('404', 'notFound')}
<main class="doc">
  <h1>Page not found</h1>
  <p>That page doesn't exist. Try the <a href="${SITE}/">map list</a> or the <a href="${SITE}/usage.html">API docs</a>.</p>
  <div id="suggest"></div>
</main>
<footer>
  <span><a href="${REPO_URL}">MurkyYT/cs2-map-icons</a> · <span data-i18n="notAffiliated">not affiliated with valve</span></span>
  <span>${buildDate}</span>
</footer>
${i18nScript(true)}
${starCountScript()}
<script>
(function () {
  var slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '')
    .replace(/\\.html?$/, '').toLowerCase();
  var words = slug.split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; });
  if (!words.length) return;
  fetch('${SITE}/api/maps.json').then(function (r) { return r.json(); }).then(function (d) {
    var keys = Object.keys(d.maps).filter(function (k) {
      return words.some(function (w) { return k.indexOf(w) !== -1; });
    }).slice(0, 6);
    if (!keys.length) return;
    var box = document.getElementById('suggest');
    var p = document.createElement('p'); p.textContent = 'Did you mean:'; box.appendChild(p);
    var ul = document.createElement('ul');
    keys.forEach(function (k) {
      var li = document.createElement('li'), a = document.createElement('a');
      a.href = '${SITE}/maps/' + k + '.html';
      a.textContent = (d.maps[k].display_name || k) + ' (' + k + ')';
      li.appendChild(a); ul.appendChild(li);
    });
    box.appendChild(ul);
  }).catch(function () {});
})();
<\/script>
</body>
</html>`;
}

function mapApiJson([key, m]) {
    const ri = m.radar_info && typeof m.radar_info.pos_x === 'number' ? m.radar_info : null;
    return {
        key,
        name: mapName(key),
        mode: getMode(key).label,
        page: `${SITE}/maps/${key}.html`,
        first_seen: m.first_seen || null,
        archived: isArchived(m),
        hash: m.hash || null,
        icon: m.path || null,
        radars: radarList(key, m).map(r => ({ label: r.label, level: r.level, url: r.url })),
        radar_info: ri,
        markers: ri ? getSpawns(key).map(sp => ({ name: sp.name, label: sp.label, x: sp.fx, y: sp.fy })) : [],
        screenshots: m.thumb_paths || [],
    };
}

function writeExtraPages() {
    fs.writeFileSync(path.join(outDir, 'usage.html'), usagePage(), 'utf8');
    fs.writeFileSync(path.join(outDir, '404.html'), notFoundPage(), 'utf8');
    const dir = path.join(outDir, 'api', 'maps');
    fs.mkdirSync(dir, { recursive: true });
    for (const entry of sorted)
        fs.writeFileSync(path.join(dir, `${entry[0]}.json`), JSON.stringify(mapApiJson(entry), null, 2), 'utf8');
    console.log(`Extra pages written -> usage.html, 404.html, api/maps/*.json  (${sorted.length} files)`);
}
writeExtraPages();

// ── Build checks (use --strict in CI to fail on errors) ─────────────────────
function validate() {
    const errors = [], warnings = [];
    if (!sorted.length) errors.push('no maps in the data file');

    const dupes = {};
    for (const [k, m] of sorted) if (m.display_name) (dupes[m.display_name.toLowerCase()] = dupes[m.display_name.toLowerCase()] || []).push(k);
    for (const keys of Object.values(dupes)) if (keys.length > 1)
        warnings.push(`duplicate display name "${maps[keys[0]].display_name}": ${keys.join(', ')} (auto-suffixed in the site; better fixed in the data)`);

    const noInfo = [], noRadar = [], noTool = [], noThumb = [];
    for (const [k, m] of sorted) {
        const hasInfo = m.radar_info && typeof m.radar_info.pos_x === 'number';
        const radars  = (m.radar_paths || []).length;
        if (radars && !hasInfo) noInfo.push(k);
        if (hasInfo && !radars) noRadar.push(k);
        if (hasInfo && radars) {
            const lv = radarLevels(k, m, m.radar_info);
            const want = Object.keys(m.radar_info.verticalsections || {}).length;
            if (!lv.length) noTool.push(k);
            else if (want > 1 && lv.length < want) warnings.push(`${k}: ${want} vertical sections but only ${lv.length} matching radar image(s)`);
        }
        if (!(m.thumb_paths || []).length) noThumb.push(k);
    }
    if (noRadar.length) errors.push(`radar_info but no radar images: ${noRadar.join(', ')}`);
    if (noInfo.length)  warnings.push(`radar images but no radar_info: ${noInfo.join(', ')}`);
    if (noTool.length)  warnings.push(`no main radar image found for the radar tool: ${noTool.join(', ')}`);
    if (noThumb.length) warnings.push(`no screenshots: ${noThumb.join(', ')}`);

    const sm = path.join(outDir, 'sitemap.xml');
    const smCount = fs.existsSync(sm) ? (fs.readFileSync(sm, 'utf8').match(/<url>/g) || []).length : 0;
    if (smCount !== sorted.length + 3) errors.push(`sitemap has ${smCount} urls, expected ${sorted.length + 3}`);

    warnings.forEach(w => console.warn(`Check (warning): ${w}`));
    errors.forEach(e => console.error(`Check (error): ${e}`));
    console.log(`Checks: ${errors.length} error(s), ${warnings.length} warning(s)`);
    if (STRICT && errors.length) process.exit(1);
}
validate();