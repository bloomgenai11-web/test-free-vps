/**
 * Adds PATs to the Redis list. Each PAT starts with SHIFTS_PER_PAT turns (default 24).
 * When the quota is used up, or GitHub rejects the token, the machine removes it.
 *
 *   node scripts/save-pat.js ghp_account1 ghp_account2
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Redis } = require('@upstash/redis');

const pats = process.argv.slice(2).map((s) => s.trim()).filter(Boolean);
if (pats.length < 1) {
  console.error('Usage: node scripts/save-pat.js ghp_account1 ghp_account2');
  process.exit(1);
}

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

const shifts = parseInt(process.env.SHIFTS_PER_PAT || '24', 10);

(async () => {
  const quota = (await redis.get('pat_shift_quota')) || {};
  const map = typeof quota === 'object' && quota ? quota : {};
  for (const pat of pats) {
    await redis.rpush('github_pats', pat);
    if (map[pat] === undefined) map[pat] = shifts;
  }
  await redis.set('pat_shift_quota', map);
  const n = await redis.llen('github_pats');
  console.log('github_pats count', n);
  for (const pat of pats) console.log(pat.slice(0, 8) + '... shifts left', map[pat]);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
