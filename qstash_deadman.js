/**
 * While this process is alive, the delayed QStash message is cancelled and set again.
 * If the process dies, the message is not cancelled, and the worker opens a new Codespace.
 * https://qstash.upstash.io is the EU endpoint. A US token is rejected there.
 * The first call tries US, then EU, and keeps the one that accepts the token.
 */

function cleanToken(raw) {
  return String(raw || '')
    .trim()
    .replace(/^QSTASH_TOKEN\s*=\s*/i, '')
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

const QSTASH_TOKEN = cleanToken(process.env.QSTASH_TOKEN);
const WATCHDOG_URL = (process.env.WATCHDOG_URL || '').replace(/\/$/, '');
const DELAY = process.env.QSTASH_DELAY || '4m';
const RESET_MS = parseInt(process.env.QSTASH_RESET_MS || String(3.5 * 60 * 1000), 10);
const US_URL = 'https://qstash-us-east-1.upstash.io';
const EU_URL = 'https://qstash-eu-central-1.upstash.io';
const GENERIC_URL = 'https://qstash.upstash.io';

let chosenUrl = '';

function candidates() {
  const configured = String(process.env.QSTASH_URL || '').trim().replace(/\/$/, '');
  const generic = !configured || configured === GENERIC_URL;
  const list = [];
  const add = (url) => {
    const clean = String(url || '').trim().replace(/\/$/, '');
    if (clean && !list.includes(clean)) list.push(clean);
  };
  add(chosenUrl);
  if (!generic) add(configured);
  add(US_URL);
  add(EU_URL);
  if (generic) add(GENERIC_URL);
  return list;
}

function wrongRegion(status, body) {
  return status === 404 && /not found in this region/i.test(body || '');
}

function destUrl() {
  if (!WATCHDOG_URL) return '';
  return WATCHDOG_URL.endsWith('/spawn') ? WATCHDOG_URL : `${WATCHDOG_URL}/spawn`;
}

async function cancelMessage(id) {
  if (!id) return;
  for (const base of candidates()) {
    const res = await fetch(`${base}/v2/messages/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${QSTASH_TOKEN}` },
    }).catch(() => null);
    if (!res) continue;
    const body = await res.text().catch(() => '');
    if (res.ok) return;
    if (wrongRegion(res.status, body)) continue;
    if (res.status === 404) return;
    console.log(`[DEADMAN] cancel HTTP ${res.status} ${body.slice(0, 160)}`);
    return;
  }
}

async function publishDeadman() {
  const dest = destUrl();
  if (!dest) throw new Error('WATCHDOG_URL is empty');
  let last = '';
  for (const base of candidates()) {
    const res = await fetch(`${base}/v2/publish/${dest}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${QSTASH_TOKEN}`,
        'Content-Type': 'application/json',
        'Upstash-Delay': DELAY,
        'Upstash-Retries': '1',
        'Upstash-Method': 'POST',
      },
      body: JSON.stringify({ reason: 'deadman', ts: Date.now() }),
    });
    const raw = await res.text();
    if (wrongRegion(res.status, raw)) {
      console.log(`[DEADMAN] ${base} is the other region`);
      last = raw;
      continue;
    }
    if (!res.ok) throw new Error(`QStash HTTP ${res.status} ${raw.slice(0, 240)}`);
    let data = {};
    try { data = JSON.parse(raw); } catch { data = {}; }
    const id = data.messageId || data.message_id;
    if (!id) throw new Error('QStash did not return a messageId: ' + raw.slice(0, 200));
    if (chosenUrl !== base) console.log(`[DEADMAN] region ${base}`);
    chosenUrl = base;
    return id;
  }
  throw new Error(`QStash HTTP 404 ${String(last).slice(0, 240)}`);
}

async function resetDeadman(redis) {
  if (!QSTASH_TOKEN || !WATCHDOG_URL) {
    console.log('[DEADMAN] skip: QSTASH_TOKEN or WATCHDOG_URL is empty');
    return;
  }
  const oldId = await redis.get('qstash_deadman_id');
  if (oldId) await cancelMessage(String(oldId));
  const id = await publishDeadman();
  await redis.set('qstash_deadman_id', id);
  console.log(`[DEADMAN] countdown ${DELAY} id=${id} dest=${destUrl()}`);
}

function startDeadman(redis) {
  console.log(`[DEADMAN] token_len=${QSTASH_TOKEN.length} dest=${destUrl() || '(empty)'}`);
  resetDeadman(redis).catch((e) => console.error('[DEADMAN]', e.message));
  setInterval(() => {
    resetDeadman(redis).catch((e) => console.error('[DEADMAN]', e.message));
  }, RESET_MS);
}

module.exports = { startDeadman, resetDeadman };
