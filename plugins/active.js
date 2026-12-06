/**
 * Loop script. One small internet check every few seconds.
 * The count is stored in Redis, so it does not reset when the machine changes.
 * The htop sample lasts about 0.2 seconds. It does not keep the CPU busy.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const KEY = 'demo_proof';

function readState(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

function cpuTimes() {
  return os.cpus().map((core) => {
    const t = core.times;
    const total = t.user + t.nice + t.sys + t.idle + t.irq;
    return { idle: t.idle, total };
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readTick(pid) {
  try {
    const raw = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const right = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    const comm = fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim();
    const statm = fs.readFileSync('/proc/' + pid + '/statm', 'utf8').split(/\s+/);
    return {
      pid,
      name: comm.slice(0, 28),
      tick: (Number(right[11]) || 0) + (Number(right[12]) || 0),
      mem: (Number(statm[1]) || 0) * 4096,
    };
  } catch (e) {
    return null;
  }
}

function snapshotProcs() {
  const map = new Map();
  let names = [];
  try { names = fs.readdirSync('/proc'); } catch (e) { return map; }
  for (const pid of names) {
    if (!/^\d+$/.test(pid)) continue;
    const item = readTick(pid);
    if (item) map.set(pid, item);
  }
  return map;
}

function topProcs(before, after, gapMs) {
  const hz = 100;
  const rows = [];
  for (const [pid, end] of after) {
    const start = before.get(pid);
    const delta = start ? Math.max(0, end.tick - start.tick) : 0;
    const cpu = (delta / hz) / (gapMs / 1000) * 100;
    rows.push({
      pid,
      cpu: cpu.toFixed(1),
      mem: ((end.mem / os.totalmem()) * 100).toFixed(1),
      name: end.name,
    });
  }
  rows.sort((a, b) => Number(b.cpu) - Number(a.cpu) || Number(b.mem) - Number(a.mem));
  return rows.slice(0, 6);
}

async function sampleHtop() {
  const cpuBefore = cpuTimes();
  const procBefore = snapshotProcs();
  const gap = 180;
  await wait(gap);
  const cpuAfter = cpuTimes();
  const procAfter = snapshotProcs();
  const cores = cpuAfter.map((now, i) => {
    const prev = cpuBefore[i] || now;
    const total = Math.max(1, now.total - prev.total);
    const idle = Math.max(0, now.idle - prev.idle);
    return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100)));
  });
  const total = os.totalmem();
  const free = os.freemem();
  return {
    cores,
    load: os.loadavg().map((n) => Math.round(n * 100) / 100),
    ramUsed: Math.round((total - free) / 1024 / 1024),
    ramTotal: Math.round(total / 1024 / 1024),
    uptime: Math.round(os.uptime()),
    processes: topProcs(procBefore, procAfter, gap),
  };
}

async function checkInternet() {
  const started = Date.now();
  try {
    const res = await fetch('https://example.com', { signal: AbortSignal.timeout(8000) });
    return { ok: res.ok, ms: Date.now() - started, code: res.status };
  } catch (e) {
    return { ok: false, ms: Date.now() - started, code: 0 };
  }
}

function writeBoard(folder) {
  const src = path.join(__dirname, 'board.html');
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(src, path.join(folder, 'demo.html'));
}

module.exports = {
  name: 'server',

  async ready(ctx) {
    writeBoard(ctx.outputDir);
    ctx.log('server board at /demo. machine=' + ctx.machineName);
    return true;
  },

  async run(ctx) {
    writeBoard(ctx.outputDir);
    const data = readState(await ctx.redis.get(KEY));
    const now = new Date().toISOString();
    if (!data.since) data.since = now;
    if (!Array.isArray(data.lines)) data.lines = [];
    if (data.machine && data.machine !== ctx.machineName) data.moved = (Number(data.moved) || 0) + 1;

    const check = await checkInternet();
    data.htop = await sampleHtop();
    data.hit = (Number(data.hit) || 0) + 1;
    data.last = now;
    data.machine = ctx.machineName;
    data.check = check;
    data.lines.push({
      time: now,
      hit: data.hit,
      machine: ctx.machineName,
      ok: check.ok,
      ms: check.ms,
      code: check.code,
    });
    if (data.lines.length > 12) data.lines = data.lines.slice(-12);

    const text = JSON.stringify(data);
    await ctx.redis.set(KEY, text);
    await ctx.redis.set('machine_beat', text);
    fs.writeFileSync(path.join(ctx.outputDir, 'status.json'), text);
    ctx.log('hit=' + data.hit + ' internet=' + check.code + ' ' + check.ms + 'ms machine=' + ctx.machineName);
    return { sleepMs: 5000 };
  },
};
