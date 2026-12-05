/**
 * Prints the public URL written by the machine that is on duty.
 * Run this on your own computer: node scripts/show-url.js
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Redis } = require('@upstash/redis');

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

(async () => {
  const url = await redis.get('active_gateway_url');
  const raw = await redis.get('demo_proof');
  let proof = raw;
  if (typeof raw === 'string') {
    try { proof = JSON.parse(raw); } catch { proof = null; }
  }
  console.log('url     ', url || '(not yet)');
  console.log('live    ', url ? String(url).replace(/\/$/, '') + '/demo' : '(not yet)');
  if (proof && typeof proof === 'object') {
    console.log('hit     ', proof.hit);
    console.log('machine ', proof.machine);
    console.log('last    ', proof.last);
    console.log('moved   ', proof.moved || 0);
  } else {
    console.log('proof   ', '(not yet)');
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
