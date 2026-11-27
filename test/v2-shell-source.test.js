const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The v2 client has no DOM harness; these pin the shell decisions that a
// refactor could quietly undo (V89). They read the served sources.
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'v2', f), 'utf8');

test('V89: Home is the one launcher — no new-tab buttons, home is deduped and never closable', () => {
  const app = read('app.js');
  const html = read('index.html');
  assert.doesNotMatch(html, /new-tab-btn/);
  assert.doesNotMatch(app, /tab-add/);
  assert.match(app, /DEDUPE_KEY = \{ home: \(\) => 'home'/);
  assert.match(app, /kind === 'home'\) return;/, 'closeTab refuses home');
  assert.match(app, /homes\.length === 0/, 'ensureNotEmpty restores a missing home tab');
  assert.match(app, /L\.addTab\(state\.layout, first\.id, id, 0\)/, 'restored home lands first in the top-left panel');
});

test('V89: the profile chip sits at the start of the top-left strip; the top bar exists only for narrow mode', () => {
  const app = read('app.js');
  const css = read('app.css');
  assert.match(app, /L\.panels\(state\.layout\)\[0\]\.id === p\.id\) strip\.append\(el\('span', \{ class: 'strip-chip' \}/);
  assert.match(css, /body:not\(\.narrow\) #topbar \{ display: none; \}/);
  // Active tab: accent on top, divider under the rest.
  assert.match(css, /\.tab\.active \{[^}]*inset 0 2px 0 var\(--accent\)/);
  assert.match(css, /\.tabstrip \{[^}]*inset 0 -1px 0 var\(--edge\)/);
});

test('V89: one SVG icon vocabulary — fork for repos, upload tray, >_ terminal; no open-folder-as-tab buttons', () => {
  const tabs = read('tabs.js');
  const home = read('tab-home.js');
  for (const name of ['folder', 'file', 'fork', 'terminal', 'upload', 'refresh', 'home']) {
    assert.match(tabs, new RegExp(`^\\s+${name}: '<`, 'm'), 'icon ' + name);
  }
  assert.match(home, /Hub\.icon\(e\.repo \? 'fork' : 'folder'\)/, 'repo folders wear the fork');
  assert.doesNotMatch(home, /'project'\)/, 'no PROJECT badge');
  assert.doesNotMatch(home, /Open (this folder )?as (its own )?tab/);
  assert.match(home, /Hub\.iconPlus\('fork'\)/, '+repo is fork + plus');
  assert.match(home, /Hub\.iconPlus\('terminal'\)/, 'new terminal is >_ + plus');
  assert.match(home, /liveHere\(e\.path\)/, 'folders with a running session are marked live');
  assert.match(home, /Already open in this folder/, 'terminal dialog lists what already runs here');
});

test('V94: the page syncs session titles at load and reloads itself when the client files change', () => {
  const app = read('app.js');
  assert.match(app, /sync\(\);\n\s+setInterval\(sync, 20000\)/, 'immediate sync then a 20 s poll');
  assert.match(app, /visibilitychange/, 'resync when the page comes back');
  assert.match(app, /api\('\/api\/v2\/version'\)/);
  assert.match(app, /some\(\(m\) => m\.dirty\)\) \{ toast\('hub updated/, 'never reloads over unsaved edits');
  assert.match(app, /await flush\(\);\n\s+location\.reload\(\)/, 'saves the layout before reloading');
});

test('B29: session titles are live per page, never written into the shared profile', () => {
  const app = read('app.js');
  const home = read('tab-home.js');
  assert.match(home, /Hub\.updateTab\(id, \{ title: s\.title \|\| null \}, \{ persist: false \}\)/);
  assert.match(app, /if \(rest\.kind === 'term'\) rest\.title = null;/, 'flush strips term titles');
  assert.match(app, /renderAll\(\);\n\s+\/\/ Whatever titles[\s\S]*?Hub\.loadSessions\(\)\.catch/, 'a profile (re)load resyncs titles at once');
});

test('V91: no separate Tailnet list — services carry their tailnet URL, and only unaccounted listeners get a row', () => {
  const home = read('tab-home.js');
  assert.doesNotMatch(home, /'Tailnet'\)/);
  assert.doesNotMatch(home, /tailnetUl/);
  assert.match(home, /const covered = new Set\(sv\.services\.map\(\(s\) => s\.tailnetUrl\)/);
  assert.match(home, /if \(covered\.has\(url\)\) continue;/);
});

test('V95: terminal tabs carry a bar with Suspend / Reconnect; Sessions header has no New button; paths read from /', () => {
  const tabs = read('tabs.js');
  const home = read('tab-home.js');
  const css = read('app.css');
  assert.match(tabs, /\/api\/v2\/term\/' \+ encodeURIComponent\(tab\.termKey\) \+ '\/suspend'/);
  assert.match(tabs, /' Suspend'\)/);
  assert.match(tabs, /' Reconnect'\)/);
  assert.match(home, /section\('sessions', 'Sessions', \[\], sessionsUl\)/, 'no New button on Sessions');
  assert.match(home, /section\('explorer', 'Explorer', \[explorerTools\], browser\.el\)/, 'explorer tools live in its header');
  assert.doesNotMatch(home, /'~\/projects\/' \+|: '~\/projects'\)/, 'no path is built or shown as ~/projects/…');
  assert.match(home, /title: '~\/projects', onclick: \(\) => load\(''\) \}, '\/'\)/, 'the crumb root is /');
  assert.match(css, /\.sec:not\(\.open\) \.sec-h \.btn, \.sec:not\(\.open\) \.sec-h \.tools \{ display: none; \}/, 'folded sections hide their controls');
});

test('V98: no .. row; a . row opens the folder as a tab; folder and file bars rename/delete', () => {
  const home = read('tab-home.js');
  const file = read('tab-file.js');
  assert.doesNotMatch(home, /'\.\.'\)/, 'no .. entry');
  assert.match(home, /class: 'entry dir self'[\s\S]*Hub\.openTab\(\{ kind: 'browse', path: cur \}\)/, '. opens this folder as its own tab');
  assert.match(home, /opts\.standalone \? el\('button', \{ title: 'Rename this folder'/);
  assert.match(home, /opts\.standalone \? el\('button', \{ title: 'Delete this folder'/);
  assert.match(home, /\/api\/v2\/fs\/delete/);
  assert.match(file, /title: 'Rename'/);
  assert.match(file, /title: 'Delete'/);
  assert.match(file, /Hub\.closeTab\(ctx\.tabId, \{ force: true \}\)/, 'a deleted file\'s tab closes without a dirty prompt');
});

test('V99: the + repo tool is on every folder and sends the folder as dir', () => {
  const home = read('tab-home.js');
  assert.match(home, /title: 'New repo here[^']*', onclick: \(\) => Hub\.newRepoDialog\(\(\) => load\(cur\), cur\)/);
  assert.match(home, /const payload = \{ name: n, dir, template/);
  assert.match(home, /\/api\/projects\/orphans\?dir=/);
});

test('V101: every bar shows the branch chip — terminal, service, file, folder crumbs', () => {
  const tabs = read('tabs.js');
  const file = read('tab-file.js');
  const home = read('tab-home.js');
  assert.match(tabs, /Hub\.branchChip = function branchChip/);
  assert.match(tabs, /Hub\.setBranch\(branch, s && s\.branch\)/, 'terminal bar follows the session');
  assert.match(tabs, /Hub\.setBranch\(branch, me\.branch\)/, 'service bar follows the unit\'s project');
  assert.match(file, /Hub\.setBranch\(branch, stat\.branch\)/, 'file bar from stat');
  assert.match(home, /if \(lastData && lastData\.branch\) crumbs\.append\(Hub\.branchChip\(lastData\.branch\)\)/, 'folder crumbs from the listing');
});

test('V106: Secrets is a singleton tab opened from Home that fetches a value only on demand', () => {
  const tab = read('tab-secrets.js');
  assert.match(read('app.js'), /secrets: \(\) => 'secrets'/, 'deduped');
  assert.match(read('index.html'), /\/v2\/tab-secrets\.js/);
  assert.match(read('tab-home.js'), /Hub\.openTab\(\{ kind: 'secrets'/);
  assert.equal(require('../lib/v2-profiles').TAB_KINDS.has('secrets'), true, 'a profile may hold the tab');
  assert.match(tab, /api\('\/api\/v2\/secrets'\)/, 'the list is metadata');
  assert.equal(tab.match(/readValue\(/g).length, 4, 'values are read in exactly three places: show, copy, note-only save');
  assert.match(tab, /const projectSel = el\('select'/, 'a new secret picks its project from a list');
  assert.match(tab, /api\('\/api\/v2\/fs\/list\?path='\)/, 'the list is the folders under the root');
  assert.match(tab, /ctx\.setDirty\(dirty\)/, 'an unsaved edit blocks the self-reload (V94)');
});
