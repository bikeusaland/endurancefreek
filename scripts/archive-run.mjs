#!/usr/bin/env node
// Archives a finished Garmin LiveTrack run onto the site.
//
//   node scripts/archive-run.mjs [livetrack-url] [--title "Marathon 1 · Antarctica"] [--no-push]
//
// With no URL it archives the latest session: the LIVETRACK_URL set in live.html.
// Runs the Always_On capture script (headless Chrome), then writes
//   runs/<slug>/index.html   the run's page, in the site's style: stats, splits, whole-route map
//   runs/<slug>/map.jpg      the map screenshot
// adds (or replaces) the run in runs/runs.json, writes the run cards into the "Finished Sessions"
// section of live.html (between the RUNS:START/END markers), then commits and pushes to main.
// Re-running for the same session replaces its entry. --no-push stops after writing the files.
// scripts/watch-livetrack.mjs runs this automatically when a session ends (launchd, every 5 minutes).
//
// Env: CAPTURE_SCRIPT  path to livetrack_capture.mjs (default: ../Always_On/scripts/livetrack_capture.mjs)
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURE = process.env.CAPTURE_SCRIPT || resolve(ROOT, '../Always_On/scripts/livetrack_capture.mjs');
const TZ = 'America/New_York';

const args = process.argv.slice(2);
const noPush = args.includes('--no-push');
const LIVE = join(ROOT, 'live.html');
const url = args.find((a) => a.startsWith('https://')) || (readFileSync(LIVE, 'utf8').match(/var LIVETRACK_URL\s*=\s*"(https:\/\/livetrack\.garmin\.com\/[^"]+)"/) || [])[1];
const titleAt = args.indexOf('--title');
const customTitle = titleAt >= 0 ? args[titleAt + 1] : '';
if (!url) {
  console.error('usage: node scripts/archive-run.mjs [https://livetrack.garmin.com/session/...] [--title "..."] [--no-push]\n(no URL given and no LIVETRACK_URL found in live.html)');
  process.exit(2);
}
if (!existsSync(CAPTURE)) {
  console.error(`capture script not found at ${CAPTURE} (set CAPTURE_SCRIPT)`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'archive-run-'));
let run;
try {
  console.error('Capturing LiveTrack session (about 30 seconds)…');
  run = JSON.parse(execFileSync(process.execPath, [CAPTURE, url, work], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 150_000 }));
} catch (err) {
  rmSync(work, { recursive: true, force: true });
  console.error(`capture failed: ${err.message}`);
  process.exit(1);
}
if (run.status !== 'complete') {
  console.error('This session is still live; run the script again after it ends to archive the final stats. Nothing was changed.');
  process.exit(3); // watch-livetrack.mjs treats 3 as: still live, check again later
}

// Slug from the local start date plus the session name's place, e.g. 2026-12-11-new-york.
const start = run.start ? new Date(run.start) : new Date();
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(start);
const place = (run.name || '').replace(/\s+[A-Z][a-z]{2} \d{1,2}, \d{4}$/, '').trim();
const slug = [ymd, place.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')].filter(Boolean).join('-');
const title = customTitle || place || run.name || 'Run';
const dir = join(ROOT, 'runs', slug);
mkdirSync(dir, { recursive: true });

// JPEG keeps the repo small; fall back to PNG where sips (macOS) isn't available.
let image = 'map.jpg';
try {
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', run.files.png, '--out', join(dir, image)], { stdio: 'ignore' });
} catch {
  image = 'map.png';
  copyFileSync(run.files.png, join(dir, image));
}
rmSync(work, { recursive: true, force: true });

const s = run.summary || {};
const t = run.totals || {};
const stat = { distance: s.Distance, time: s.Time, pace: s['Avg Pace'] || s['Avg Speed'], elevation: s['Elevation Gain'], hr: t['Avg HR'], power: t['Avg Power'], cadence: t['Avg Cadence'] };
const fmt = (d, o) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...o }).format(d);
const dateLong = fmt(start, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const clock = (d) => fmt(d, { hour: 'numeric', minute: '2-digit' });
const when = run.start && run.end ? `${dateLong} · ${clock(new Date(run.start))} – ${clock(new Date(run.end))}` : dateLong;
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const metrics = run.splits.length ? Object.keys(run.splits[0]).filter((k) => k !== 'name') : [];
const tiles = [['Distance', stat.distance], ['Time', stat.time], ['Avg Pace', stat.pace], ['Elevation', stat.elevation], ['Avg HR', stat.hr], ['Avg Power', stat.power], ['Cadence', stat.cadence]].filter(([, v]) => v);

const page = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(fmt(start, { month: 'short', day: 'numeric', year: 'numeric' }))} · Greg Land</title>
<meta name="description" content="${esc(`${title}: ${[stat.distance, stat.time, stat.pace].filter(Boolean).join(' · ')}, recorded with Garmin LiveTrack on ${dateLong}.`)}">
<meta property="og:title" content="${esc(title)} · Greg Land">
<meta property="og:type" content="article">
<meta property="og:image" content="${image}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Sora:wght@400;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#0a0510;--surface:#150b22;--surface2:#1f1133;--line:#2e1c4a;--text:#f4ecff;--sub:#c3b2dd;--faint:#8a76a8;--a:#a78bfa;--a2:#b9a2fb;--head:'Sora',sans-serif;--body:'Inter',sans-serif}
*{box-sizing:border-box}
body{margin:0;font-family:var(--body);color:var(--text);background:var(--bg);-webkit-font-smoothing:antialiased;line-height:1.6}
img{max-width:100%;display:block}
h1,h2{font-family:var(--head);line-height:1.1;letter-spacing:-.01em;margin:0}
a{color:var(--a)}
.wrap{max-width:1120px;margin:0 auto;padding:0 26px}
nav{position:fixed;top:0;left:0;right:0;z-index:50;display:flex;align-items:center;gap:18px;padding:15px 26px;background:rgba(10,5,16,0.72);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
nav .logo{font-family:var(--head);font-weight:700;letter-spacing:.02em;color:var(--text);display:flex;align-items:center;gap:9px;text-decoration:none}
nav .logo .b{display:inline-grid;place-items:center;width:30px;height:24px;border-radius:6px;background:var(--a);color:#04222e;font-size:11px;font-weight:800;letter-spacing:.06em}
nav .back-nav{margin-left:auto;color:var(--sub);font-size:14px;font-weight:500;text-decoration:none}
nav .back-nav:hover{color:var(--text)}
.hero{padding:130px 26px 56px;text-align:center;background:radial-gradient(900px 520px at 75% 0%, rgba(167,139,250,0.3), transparent 60%), radial-gradient(700px 500px at 0% 100%, rgba(185,162,251,0.22), transparent 60%), #0a0510}
.eyebrow{font-size:12.5px;letter-spacing:.2em;text-transform:uppercase;font-weight:700;margin-bottom:14px;color:var(--a)}
.hero h1{font-size:clamp(30px,5.5vw,54px);color:#fff}
.hero .when{margin:14px 0 0;color:var(--sub);font-size:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:-28px auto 0;position:relative}
.tile{background:var(--surface2);border:1px solid var(--line);border-radius:14px;padding:16px 14px;text-align:center}
.tile .v{font-family:var(--head);font-size:24px;font-weight:700;white-space:nowrap}
.tile .k{font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);font-weight:700;margin-top:4px}
.band{padding:56px 0}
.band h2{font-size:clamp(22px,3.2vw,30px);margin-bottom:18px}
.map{border:1px solid var(--line);border-radius:18px;overflow:hidden;background:var(--surface)}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:14px;background:var(--surface)}
table{border-collapse:collapse;width:100%;min-width:620px;font-size:14.5px}
th,td{padding:12px 16px;text-align:left;white-space:nowrap;border-bottom:1px solid var(--line)}
th{font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);font-weight:700;background:var(--surface2)}
td:first-child{font-family:var(--head);font-weight:600}
tbody tr:last-child td{border-bottom:0}
tr.total td{font-weight:700;color:var(--a);background:rgba(167,139,250,.07)}
.foot{margin-top:18px;color:var(--faint);font-size:13.5px}
.btn{display:inline-block;margin-top:8px;font-weight:700;border-radius:10px;padding:13px 22px;background:var(--a);color:#04222e;text-decoration:none;font-size:14.5px}
.btn:hover{background:var(--a2)}
footer{padding:54px 26px;border-top:1px solid var(--line);text-align:center;color:var(--faint);font-size:13px;background:var(--surface)}
footer .fl{font-family:var(--head);font-weight:700;color:var(--text);letter-spacing:.04em;margin-bottom:10px}
@media(max-width:560px){.wrap{padding:0 16px}.tile .v{font-size:20px}}
</style></head>
<body>
<nav>
  <a class="logo" href="../../index.html#top"><span class="b">777</span>Greg Land</a>
  <a class="back-nav" href="../../live.html#completed">← All completed runs</a>
</nav>
<header class="hero">
  <div class="eyebrow">Completed Run · Garmin LiveTrack</div>
  <h1>${esc(title)}</h1>
  <p class="when">${esc(when)}</p>
</header>
<div class="wrap"><div class="tiles">${tiles.map(([k, v]) => `<div class="tile"><div class="v">${esc(v)}</div><div class="k">${esc(k)}</div></div>`).join('')}</div></div>
<section class="band"><div class="wrap">
  <h2>The Route</h2>
  <div class="map"><img src="${image}" alt="Map of the whole ${esc(title)} route"></div>
</div></section>
${run.splits.length ? `<section class="band" style="padding-top:0"><div class="wrap">
  <h2>Splits</h2>
  <div class="scroll"><table>
    <thead><tr><th>Split</th>${metrics.map((m) => `<th>${esc(m)}</th>`).join('')}</tr></thead>
    <tbody>
${run.splits.map((r) => `      <tr><td>${esc(r.name)}</td>${metrics.map((m) => `<td>${esc(r[m])}</td>`).join('')}</tr>`).join('\n')}
      <tr class="total"><td>Total</td>${metrics.map((m) => `<td>${esc(t[m])}</td>`).join('')}</tr>
    </tbody>
  </table></div>
  <p class="foot">Recorded with Garmin LiveTrack and saved when the session ended. The last split is the partial distance after the final full mile.</p>
  <a class="btn" href="../../live.html#completed">← All completed runs</a>
</div></section>` : ''}
<footer>
  <div class="fl">Greg Land · 777</div>
  <div>7 marathons. 7 continents. 7 days. · 2027 World Marathon Challenge®</div>
</footer>
<script defer src="/_vercel/insights/script.js"></script>
</body></html>
`;
writeFileSync(join(dir, 'index.html'), page);

// Upsert into runs/runs.json, newest first.
const listPath = join(ROOT, 'runs', 'runs.json');
const list = existsSync(listPath) ? JSON.parse(readFileSync(listPath, 'utf8')) : [];
const entry = { id: run.id, slug, title, start: run.start, end: run.end, ...Object.fromEntries(Object.entries(stat).filter(([, v]) => v)), splits: run.splits.length, image: `runs/${slug}/${image}`, url: `runs/${slug}/` };
const next = [entry, ...list.filter((r) => r.id !== run.id && r.slug !== slug)].sort((a, b) => String(b.start).localeCompare(String(a.start)));
writeFileSync(listPath, JSON.stringify(next, null, 2) + '\n');

// Write the cards into live.html so the page shows every run without depending on the runs.json fetch.
const cardDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ }) : '');
const card = (r) => `
      <a class="run" href="${esc(r.url)}">
        <div class="thumb" role="img" aria-label="Route map of ${esc(r.title)}" style="background-image:url('${esc(r.image)}')"></div>
        <div class="body">
          <div class="date">${esc(cardDate(r.start))}</div>
          <h3>${esc(r.title)}</h3>
          <dl>${[['Distance', r.distance], ['Time', r.time], ['Pace', r.pace]].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
          <div class="go">View run →</div>
        </div>
      </a>`;
const live = readFileSync(LIVE, 'utf8');
const markers = /<!-- RUNS:START -->[\s\S]*?<!-- RUNS:END -->/;
if (!markers.test(live)) {
  console.error('live.html has no <!-- RUNS:START --><!-- RUNS:END --> markers inside #runsGrid; cannot write the cards.');
  process.exit(1);
}
writeFileSync(LIVE, live.replace(markers, () => `<!-- RUNS:START -->${next.map(card).join('')}\n    <!-- RUNS:END -->`));

console.log(`Archived "${title}" → runs/${slug}/ (${next.length} run${next.length === 1 ? '' : 's'} listed on live.html).`);

if (noPush) {
  console.log('--no-push: files written, nothing committed.');
  process.exit(0);
}
// A stalled connection (a VPN or proxy dropping it, say) must not hang git: ssh gives up by itself after
// about 45 seconds of silence, and GIT_TIMEOUT stops git if that doesn't.
process.env.GIT_SSH_COMMAND ||= 'ssh -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=2';
const GIT_TIMEOUT = 60_000;
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_TIMEOUT }).trim();
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') {
  console.error(`On branch "${branch}", not main: files written, not committed. Switch to main or pass --no-push.`);
  process.exit(1);
}
git('add', '--', `runs/${slug}`, 'runs/runs.json', 'live.html');
if (!git('diff', '--cached', '--name-only')) {
  console.log('Nothing changed; no commit made.');
  process.exit(0);
}
git('commit', '-m', `Archive completed run: ${title} (${ymd})`);
git('pull', '--rebase', '--autostash', 'origin', 'main');
git('push', 'origin', 'main');
console.log(`Committed and pushed to main: ${git('rev-parse', '--short', 'HEAD')}`);
