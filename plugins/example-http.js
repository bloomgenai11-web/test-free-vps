/**
 * Not used until .env points at this file.
 *
 *   SCRIPT_PATH=./plugins/example-http.js
 *   SCRIPT_MODE=http
 *
 * Client: POST {url}/api/run with any JSON body.
 */

const fs = require('fs');
const path = require('path');

module.exports = {
  name: 'http-example',

  async run(ctx, body) {
    const line = JSON.stringify({
      machine: ctx.machineName,
      time: new Date().toISOString(),
      body: body || {},
    });
    const name = 'received_' + Date.now() + '.json';
    fs.writeFileSync(path.join(ctx.outputDir, name), line);
    ctx.log('wrote', name);
    return { file: name, machine: ctx.machineName };
  },
};
