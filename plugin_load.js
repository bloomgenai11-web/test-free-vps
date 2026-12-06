/**
 * The only door for the attached script. The machine does not know what the script does.
 */

const fs = require('fs');
const path = require('path');

function loadPlugin() {
  const rel = process.env.SCRIPT_PATH || './plugins/active.js';
  const abs = path.resolve(process.cwd(), rel);
  if (!fs.existsSync(abs)) {
    throw new Error('SCRIPT_PATH was not found: ' + abs);
  }
  const mod = require(abs);
  if (!mod || typeof mod.run !== 'function') {
    throw new Error('The plugin must export run = async function (ctx, body)');
  }
  return {
    abs,
    mod,
    name: mod.name || path.basename(abs),
  };
}

module.exports = { loadPlugin };
