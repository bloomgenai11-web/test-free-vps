# A server that keeps running

The full guide is [GUIDE.md](GUIDE.md).

Open one Codespace. The script keeps running. When that Codespace is about to end, the machine opens the next one by itself.

The page people open is your worker address plus `/live`. That address does not change. The Codespace address does.

## Steps

1. Make one main GitHub account. This account only holds the repository. Do not open a Codespace with it.
2. Make two or more extra GitHub accounts. More is better. These accounts open the Codespaces. If one is banned, the repository stays on the main account.
3. On every extra account, set the Codespaces idle timeout to 4 hours. Create one classic PAT. Tick `repo` and `codespace`. No expiry date. Copy the tokens. Do not put them in the repository.
4. Create one Upstash Redis database. Copy the REST URL and the REST token.
5. In Upstash, open QStash. Copy the QStash token. If that page shows its own URL, copy that too.
6. Create a public repository on the main account. Put this system in it. The folder `.devcontainer` must be included. Do not invite the extra accounts. A public repository is what lets their tokens open a Codespace.
7. Deploy `worker.js` to Cloudflare once. Set these secrets: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `CODESPACE_TARGET_REPO` as `owner/repo`, and `SHIFTS_PER_PAT` as `24`. Open the worker address. It must say `spawn worker ok`. That address, with nothing after it, is `WATCHDOG_URL`.
8. Copy `.env.example` to `.env`. Fill in the Redis URL, the Redis token, `CODESPACE_TARGET_REPO`, `QSTASH_TOKEN`, and `WATCHDOG_URL`. Commit `.env`. Push. Do this before you create a Codespace.
9. In the Redis Data Browser, add one key named `github_pats`. Use a List, one PAT per item, or a String with one PAT per line. One key only.
10. Do not edit `plugins/active.js` for the first test.
11. Log in as an extra account, not the main account. Open the public repository and create one Codespace on `main`. Accept the devcontainer. Do not type a command. Wait.
12. Open the worker address and add `/live`. If it says the machine has no address yet, wait and open it again.

The page is in English. It shows a running server, an htop section, and a work log. Leave it open. When the computer changes, the check count continues.
