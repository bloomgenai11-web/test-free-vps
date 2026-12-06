# Guide

One public repository. Extra GitHub accounts open the Codespaces. The main account only keeps the repository. The script keeps running. This is not a VPS.

## Steps

1. Make one main GitHub account, and at least two extra accounts. The extra accounts can be accounts you can afford to lose. More accounts last longer.

2. Put this system in a repository on the main account. The repository must be public. A private repository rejects the other accounts, and their tokens are then deleted. The folder `.devcontainer` must be in the repository. Do not invite the extra accounts.

3. On every extra account, set Settings, Codespaces, idle timeout to 4 hours. Create one classic PAT. Tick `repo` and `codespace`. Do not use a fine-grained token. Do not set an expiration date. Copy the token. Do not put tokens in the repository. Do the same idle-timeout setting on the extra account that will open the first Codespace.

4. Create one Upstash Redis database. Copy the REST URL and the REST token.

5. In Upstash, open QStash. It is a separate product, not a page inside the Redis database. Copy the QStash token. If that page shows a QStash URL, copy it too.

6. Deploy `worker.js` to Cloudflare once. Set these secrets:

UPSTASH_REDIS_REST_URL

UPSTASH_REDIS_REST_TOKEN

CODESPACE_TARGET_REPO = owner/repo

SHIFTS_PER_PAT = 24

Open the worker address. It must say `spawn worker ok`. That address, with nothing after it, is `WATCHDOG_URL`. Do not add `/live` or `/spawn` to it.

7. In the repository, copy `.env.example` to `.env`. Fill in the Redis URL, the Redis token, `CODESPACE_TARGET_REPO`, `QSTASH_TOKEN`, and `WATCHDOG_URL`. If QStash gave you its own URL, also set `QSTASH_URL`. Leave `SCRIPT_PATH` as `./plugins/active.js`. Leave `SHIFTS_PER_PAT` at `24`. Commit `.env`. Push. Do not create a Codespace before this push.

Because the repository is public, the Redis token in `.env` is public too. Anyone with that token can read `github_pats`. The PATs themselves stay in Upstash only.

8. Open the Redis Data Browser. Add Data. One key only. The name is `github_pats`. Either a List, one PAT per item, or a String with one PAT per line. Do not put two tokens on the same line. Do not create a second key.

9. For this test, do not edit `plugins/active.js`. It checks the internet every few seconds, writes a line, and reads a short htop sample. The count is stored in Redis.

10. Log in as an extra account, not the main account. On the public repository, create one Codespace on `main`. Accept the devcontainer. Do not type a command. Wait. Setup can take several minutes. If GitHub says the machine size is not available, stop. This repository asks for 4 CPUs and 16 GB.

11. Open the worker address and add `/live`. Example: `https://name.account.workers.dev/live`. If the page says the machine has no address yet, wait and open it again. The page that opens is the server. You do not type anything. New lines should keep appearing.

Do not bookmark the `trycloudflare` address. That address changes. Bookmark `/live`.

## After it is running

Every 30 minutes the machine opens a new Codespace with the next PAT and deletes the old one. The page at `/live` follows the new address. The check count does not go back to zero.

Each PAT can do this 24 times, about 12 hours, then that PAT is removed from `github_pats`. Two PATs are about one day. Add more lines to the same key for longer.

The machine also deletes any other Codespace already open on the account it is about to use.

If the process dies before 30 minutes, QStash waits 4 minutes and the worker creates a new Codespace.

A PAT that GitHub rejects is removed from the key.

Numbers that must survive a handover belong in Redis, not in a file and not in memory.

## Replacing the script

The replacement file must export `run`.

```js
module.exports = {
  async run(ctx) {
    ctx.log('still running');
    return { sleepMs: 15000 };
  },
};
```

`sleepMs` is the pause before the next call, in milliseconds. 15000 means 15 seconds.

`ctx.log` writes to the log.

`ctx.redis` is the same Redis. Use it for anything that must survive a handover.

`ctx.outputDir` is a folder that disappears when the machine changes.

`ctx.machineName` is the name of the Codespace that is running.

To use another file, put it in `plugins` and set this in `.env`:

SCRIPT_PATH=./plugins/your-file.js

Commit and push before the Codespace is created.

## Do not change

Do not change `gateway.js`, `worker.js`, or the `.devcontainer` folder unless you mean to change the machine.

You change `.env`, the key `github_pats`, and your script file.

## What usually fails

The repository is still private.

`.env` was not pushed before the Codespace was created.

A PAT was put in the repository, or stored under a key name other than `github_pats`.

Two PATs were pasted on one line.

The first Codespace was created by the main account. A ban on that account can take the repository with it.

QStash was looked for inside the Redis database.

The worker is missing the `CODESPACE_TARGET_REPO` secret.

`WATCHDOG_URL` has `/spawn` or `/live` added to the end.

Only one PAT is stored. When its turns run out, there is no next account.

GitHub refuses the 4 CPU and 16 GB machine size.
