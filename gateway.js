/**
 * The machine. It is not the work script. The work script is SCRIPT_PATH.
 */

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');
const { Redis } = require('@upstash/redis');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { startDeadman } = require('./qstash_deadman');
const { loadPlugin } = require('./plugin_load');

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

const SHIFTS_PER_PAT = parseInt(process.env.SHIFTS_PER_PAT || '24', 10);
const SHIFT_DURATION_MS = parseInt(process.env.SHIFT_DURATION_MS || String(30 * 60 * 1000), 10);
const LOOP_MS = parseInt(process.env.LOOP_MS || '15000', 10);
const MAX_PARALLEL = Math.max(1, parseInt(process.env.MAX_PARALLEL || '1', 10));
const PORT = parseInt(process.env.PORT || '3001', 10);
const SCRIPT_MODE = (process.env.SCRIPT_MODE || 'loop').trim().toLowerCase();

const outputDir = path.join(__dirname, 'output');
if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir);

const plugin = loadPlugin();
console.log(`[MACHINE] plugin=${plugin.name} mode=${SCRIPT_MODE} file=${plugin.abs}`);

let isRetiring = false;
let activeJobs = 0;
let thisUrl = '';
let readyOk = false;
const slotQueue = [];
const startedAt = Date.now();

function ghHeaders(pat) {
  return {
    Authorization: `Bearer ${pat}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'relay-24h',
  };
}

function makeCtx() {
  return {
    redis,
    outputDir,
    machineName: process.env.CODESPACE_NAME || 'local',
    isShuttingDown: () => isRetiring,
    log: (...args) => console.log('[PLUGIN]', ...args),
    env: process.env,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function takeSlot() {
  return new Promise((resolve) => {
    const tryTake = () => {
      if (isRetiring) return resolve(false);
      if (activeJobs < MAX_PARALLEL) {
        activeJobs += 1;
        return resolve(true);
      }
      slotQueue.push(tryTake);
    };
    tryTake();
  });
}

function releaseSlot() {
  activeJobs = Math.max(0, activeJobs - 1);
  const next = slotQueue.shift();
  if (next) next();
}

async function ensureReady() {
  if (typeof plugin.mod.ready !== 'function') {
    readyOk = true;
    return;
  }
  try {
    const ok = await plugin.mod.ready(makeCtx());
    readyOk = ok !== false;
  } catch (e) {
    readyOk = false;
    console.error('[PLUGIN] ready failed:', e.message);
  }
  console.log(`[PLUGIN] ready=${readyOk}`);
}

async function loopPlugin() {
  if (SCRIPT_MODE !== 'loop') return;
  console.log(`[PLUGIN] loop base delay ${LOOP_MS} ms`);
  while (!isRetiring) {
    const allowed = await takeSlot();
    if (!allowed) break;
    let delay = LOOP_MS;
    try {
      const result = await plugin.mod.run(makeCtx(), null);
      if (result && Number(result.sleepMs) >= 0) delay = Number(result.sleepMs);
    } catch (e) {
      console.error('[PLUGIN] run:', e.message);
    } finally {
      releaseSlot();
    }
    if (isRetiring) break;
    await sleep(delay);
  }
  console.log('[PLUGIN] loop stopped');
}

async function oncePlugin() {
  if (SCRIPT_MODE !== 'once') return;
  const allowed = await takeSlot();
  if (!allowed) return;
  try {
    await plugin.mod.run(makeCtx(), null);
    console.log('[PLUGIN] once finished. Process stays up.');
  } catch (e) {
    console.error('[PLUGIN] once:', e.message);
  } finally {
    releaseSlot();
  }
}

let bootPat = '';
let ourUrl = '';
let handoffArmed = false;
let leaving = false;

function selfDelete(reason) {
  if (leaving) return;
  leaving = true;
  isRetiring = true;
  console.log('[HANDOFF] ' + reason);
  let left = 60;
  const check = setInterval(async () => {
    left -= 1;
    if (activeJobs !== 0 && left > 0) return;
    clearInterval(check);
    console.log('[HANDOFF] delete this codespace');
    try {
      const name = process.env.CODESPACE_NAME;
      if (name && bootPat) {
        const delRes = await fetch(`https://api.github.com/user/codespaces/${name}`, {
          method: 'DELETE',
          headers: ghHeaders(bootPat),
        });
        console.log('[HANDOFF] self delete HTTP ' + delRes.status);
      }
    } catch (e) {
      console.error('[HANDOFF] self delete: ' + e.message);
    }
    process.exit(0);
  }, 5000);
}

function armHandoff() {
  if (handoffArmed) return;
  handoffArmed = true;
  setTimeout(runHandoff, SHIFT_DURATION_MS);
  console.log(`[MACHINE] handoff in ${Math.round(SHIFT_DURATION_MS / 60000)} minutes`);
  setInterval(async () => {
    if (leaving || !ourUrl) return;
    const current = await redis.get('active_gateway_url');
    if (current && current !== ourUrl) {
      selfDelete('another machine published the route. This one is closing.');
    }
  }, 10000);
}

async function publishUrl(activeUrl) {
  if (!readyOk) {
    console.log('[SYSTEM] Plugin is not ready. Cloudflare URL held.');
    return;
  }
  thisUrl = activeUrl;
  ourUrl = activeUrl;
  await redis.set('active_gateway_url', activeUrl);
  await redis.set('machine_plugin', JSON.stringify({
    name: plugin.name,
    mode: SCRIPT_MODE,
    machine: process.env.CODESPACE_NAME || 'local',
    time: new Date().toISOString(),
  }));
  console.log(`[SYSTEM] LINK OPEN ${activeUrl}`);
}

function startTunnel() {
  const cloudflaredPath = path.join(__dirname, 'cloudflared');
  const launch = (attempt) => {
    try {
      if (!fs.existsSync(cloudflaredPath)) {
        console.log('[SYSTEM] downloading cloudflared');
        execSync(
          `wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O "${cloudflaredPath}" && chmod +x "${cloudflaredPath}"`,
          { stdio: 'inherit' }
        );
      }
      const cf = spawn(cloudflaredPath, ['tunnel', '--url', `http://127.0.0.1:${PORT}`]);
      let urlFound = false;
      const capture = (buf) => {
        if (urlFound) return;
        const match = buf.toString().match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (!match) return;
        urlFound = true;
        console.log('[SYSTEM] tunnel ' + match[0]);
        armHandoff();
        const tryPublish = () => {
          if (leaving) return;
          if (!readyOk) {
            setTimeout(tryPublish, 1000);
            return;
          }
          publishUrl(match[0]).catch((e) => console.error('[SYSTEM] publish', e.message));
        };
        tryPublish();
      };
      cf.stderr.on('data', capture);
      cf.on('close', () => {
        if (urlFound || leaving) return;
        console.log('[SYSTEM] cloudflared closed before a URL was found');
        if (attempt < 4) {
          console.log('[SYSTEM] tunnel retry ' + (attempt + 1));
          setTimeout(() => launch(attempt + 1), 3000);
          return;
        }
        selfDelete('no public address after retries. This machine will not open another one.');
      });
    } catch (err) {
      console.error('[SYSTEM] cloudflared failed:', err.message);
      if (!leaving && attempt < 4) setTimeout(() => launch(attempt + 1), 3000);
    }
  };
  launch(1);
}

function splitPatText(text) {
  return String(text || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter((s) => s.length > 20);
}

async function readPatList() {
  const kind = String(await redis.type('github_pats') || '').toLowerCase();
  if (kind === 'list') {
    let raw = await redis.lrange('github_pats', 0, -1);
    if (!Array.isArray(raw)) raw = [];
    return raw.map((p) => String(p).trim()).filter(Boolean);
  }
  if (kind === 'string') return splitPatText(await redis.get('github_pats'));
  return [];
}

async function removeOnePat(pat) {
  const kind = String(await redis.type('github_pats') || '').toLowerCase();
  if (kind === 'list') {
    await redis.lrem('github_pats', 1, pat);
    return;
  }
  if (kind === 'string') {
    const rest = splitPatText(await redis.get('github_pats')).filter((p) => p !== pat);
    if (rest.length) await redis.set('github_pats', rest.join('\n'));
    else await redis.del('github_pats');
  }
}

async function runHandoff() {
  console.log('[HANDOFF] shift ended');
  const live = await redis.get('active_gateway_url');
  if (ourUrl && live && live !== ourUrl) {
    selfDelete('route already moved. Not opening another codespace.');
    return;
  }
  const repoFullName = (
    process.env.CODESPACE_TARGET_REPO ||
    process.env.GITHUB_REPOSITORY ||
    ''
  ).trim();
  if (!repoFullName || !repoFullName.includes('/')) {
    console.error('[HANDOFF] CODESPACE_TARGET_REPO is empty. This machine stays up.');
    return;
  }

  let rawMyPat0 = await redis.get('current_active_pat');
  let myPat = (typeof rawMyPat0 === 'string' ? rawMyPat0 : '').trim();
  let isSuccess = false;
  let nextPat = null;

  while (!isSuccess) {
    const rawMyPat = await redis.get('current_active_pat');
    myPat = (typeof rawMyPat === 'string' ? rawMyPat : myPat).trim();

    let rawPats = await readPatList();

    let patShifts = await redis.get('pat_shift_quota') || {};
    if (typeof patShifts !== 'object' || patShifts === null) patShifts = {};
    for (const pat of rawPats) {
      if (patShifts[pat] === undefined) patShifts[pat] = SHIFTS_PER_PAT;
    }

    const validPats = rawPats.filter((pat) => (patShifts[pat] || 0) > 0);
    let candidates = validPats.filter((pat) => pat !== myPat);
    if (candidates.length === 0) candidates = validPats.slice();

    if (candidates.length === 0) {
      console.log('[HANDOFF] PAT stock is empty. This machine keeps working. Fill github_pats.');
      await sleep(30000);
      continue;
    }

    nextPat = candidates[0];
    console.log(`[HANDOFF] try next ${nextPat.substring(0, 8)}... candidates left ${candidates.length}`);

    try {
      const checkRes = await fetch('https://api.github.com/user/codespaces', { headers: ghHeaders(nextPat) });
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        const list = (checkData.codespaces || []);
        if (list.length) {
          console.log(`[HANDOFF] delete ${list.length} codespace(s) owned by the next PAT`);
          for (const cs of list) {
            await fetch(`https://api.github.com/user/codespaces/${cs.name}`, {
              method: 'DELETE',
              headers: ghHeaders(nextPat),
            });
          }
        }
      }

      const repoRes = await fetch(`https://api.github.com/repos/${repoFullName}`, { headers: ghHeaders(nextPat) });
      if (!repoRes.ok) throw new Error('repo could not be opened HTTP ' + repoRes.status);
      const repoData = await repoRes.json();

      const createRes = await fetch('https://api.github.com/user/codespaces', {
        method: 'POST',
        headers: { ...ghHeaders(nextPat), 'Content-Type': 'application/json' },
        body: JSON.stringify({ repository_id: repoData.id, idle_timeout_minutes: 240 }),
      });
      if (!createRes.ok) throw new Error(await createRes.text());

      console.log('[HANDOFF] next codespace requested');
      isSuccess = true;
      patShifts[nextPat] = (patShifts[nextPat] || SHIFTS_PER_PAT) - 1;
      await redis.set('pat_shift_quota', patShifts);
      await redis.set('current_active_pat', nextPat.trim());
      if (patShifts[nextPat] <= 0) {
        await removeOnePat(nextPat);
        delete patShifts[nextPat];
        await redis.set('pat_shift_quota', patShifts);
        console.log(`[HANDOFF] quota used up, PAT ${nextPat.substring(0, 8)}... removed`);
      }
    } catch (err) {
      console.error(`[HANDOFF] ${nextPat.substring(0, 8)}... failed: ${err.message}`);
      await removeOnePat(nextPat);
      delete patShifts[nextPat];
      await redis.set('pat_shift_quota', patShifts);
      await sleep(3000);
    }
  }

  const oldUrl = await redis.get('active_gateway_url');
  const watch = setInterval(async () => {
    const currentUrl = await redis.get('active_gateway_url');
    if (currentUrl && currentUrl !== oldUrl) {
      clearInterval(watch);
      selfDelete('url moved. New jobs refused.');
    }
  }, 10000);
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use('/files', express.static(outputDir));

app.get('/demo', (_req, res) => {
  const file = path.join(outputDir, 'demo.html');
  if (!fs.existsSync(file)) return res.status(503).type('text/plain').send('The page is not ready yet. Wait a moment, then refresh.');
  res.sendFile(file);
});

app.get('/api/health', (_req, res) => {
  const shiftLeftMs = Math.max(0, SHIFT_DURATION_MS - (Date.now() - startedAt));
  res.json({
    ok: true,
    retiring: isRetiring,
    plugin: plugin.name,
    mode: SCRIPT_MODE,
    ready: readyOk,
    activeJobs,
    queued: slotQueue.length,
    maxParallel: MAX_PARALLEL,
    url: thisUrl || null,
    shiftLeftMs,
    machine: process.env.CODESPACE_NAME || 'local',
  });
});

app.post('/api/run', async (req, res) => {
  if (!readyOk) return res.status(503).json({ ok: false, error: 'The script is not ready' });
  if (isRetiring) return res.status(503).json({ ok: false, error: 'This machine is shutting down' });
  const allowed = await takeSlot();
  if (!allowed) return res.status(503).json({ ok: false, error: 'This machine is shutting down' });
  try {
    const result = await plugin.mod.run(makeCtx(), req.body || {});
    res.json({ ok: true, result: result === undefined ? null : result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    releaseSlot();
  }
});

app.listen(PORT, async () => {
  console.log(`[MACHINE] listening on port ${PORT}`);
  if (!process.env.DISPLAY) {
    try {
      spawn('Xvfb', [':99', '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
      process.env.DISPLAY = ':99';
    } catch (_) {}
  }

  const rawMyPat = await redis.get('current_active_pat');
  let pat = (typeof rawMyPat === 'string' ? rawMyPat : '').trim();
  if (!pat) {
    const list = await readPatList();
    if (list[0]) {
      pat = list[0];
      await redis.set('current_active_pat', pat);
    }
  }
  bootPat = pat;

  startDeadman(redis);

  await ensureReady();
  startTunnel();
  if (readyOk) {
    loopPlugin();
    oncePlugin();
  }
});
