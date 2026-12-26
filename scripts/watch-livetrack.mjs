#!/usr/bin/env node
// Archives the current LiveTrack session once it ends. launchd runs this every few minutes
// (see scripts/com.endurancefreek.livetrack-watch.plist); it is safe to run by hand too.
//
//   1. Pulls main, so a LiveTrack link updated on GitHub is picked up, and pushes any archive commit
//      that an earlier check could not push.
//   2. Reads LIVETRACK_URL from live.html. If that session is already in runs/runs.json, stops:
//      nothing to do, and no Chrome is started.
//   3. Otherwise runs archive-run.mjs, which captures the session. While the session is still
//      live it changes nothing (exit 3) and the next check tries again; once it has ended, it writes
//      the run, updates live.html, and commits and pushes to main.
//
// Skips the check when the working tree has uncommitted changes to tracked files, so it never
// commits half-done edits.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);
// A stalled connection (a VPN or proxy dropping it, say) must not hang git: ssh gives up by itself after
// about 45 seconds of silence, and GIT_TIMEOUT stops git if that doesn't.
process.env.GIT_SSH_COMMAND ||= 'ssh -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=2';
const GIT_TIMEOUT = 60_000;
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_TIMEOUT }).trim();

try {
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') { log('not on main; skipping'); process.exit(0); }
  if (git('status', '--porcelain', '--untracked-files=no')) { log('uncommitted changes in the repo; skipping'); process.exit(0); }
  // An archive commit whose push failed is still only local: push it now. Any other local commits are left alone.
  const ahead = git('log', '--format=%s', 'origin/main..HEAD').split('\n').filter(Boolean);
  const unpushed = ahead.length > 0 && ahead.every((s) => s.startsWith('Archive completed run: '));
  git('pull', unpushed ? '--rebase' : '--ff-only', '--quiet', 'origin', 'main');
  if (unpushed) { git('push', '--quiet', 'origin', 'main'); log(`pushed ${ahead.length} archive commit(s) left from an earlier check`); }
} catch (err) {
  log(`git failed: ${(err.stderr || err.message).toString().trim()}`);
  process.exit(1);
}

const url = (readFileSync(join(ROOT, 'live.html'), 'utf8').match(/var LIVETRACK_URL\s*=\s*"(https:\/\/livetrack\.garmin\.com\/[^"]+)"/) || [])[1];
if (!url) process.exit(0); // no link set: nothing to watch
const id = (url.match(/\/session\/([^/]+)/) || [])[1];
const listPath = join(ROOT, 'runs', 'runs.json');
const runs = existsSync(listPath) ? JSON.parse(readFileSync(listPath, 'utf8')) : [];
if (id && runs.some((r) => r.id === id)) process.exit(0); // already archived

log(`checking session ${id}`);
const res = spawnSync(process.execPath, [join(ROOT, 'scripts', 'archive-run.mjs'), url], { cwd: ROOT, encoding: 'utf8' });
const out = `${res.stdout || ''}${res.stderr || ''}`.trim();
if (res.status === 3) log('still live; will check again');
else if (res.status === 0) log(out.split('\n').filter((l) => !l.startsWith('Capturing')).join(' | '));
else { log(`archive failed (exit ${res.status}):\n${out}`); process.exit(1); }
