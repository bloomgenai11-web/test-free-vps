# Dev container

`postCreate` runs `setup.sh` once.
`postStart` runs `start-bot.sh` every time a Codespace starts.

Startup stops if any of these are missing: `gateway.js`, `qstash_deadman.js`, `plugin_load.js`, the `SCRIPT_PATH` file, `.env`, npm, the Redis URL, the Redis token, or the repository name.

Camoufox is installed only when `NEED_BROWSER=1`.

The full guide is `GUIDE.md`.
