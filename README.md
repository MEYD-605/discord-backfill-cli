# discord-backfill-cli

Standalone Discord channel backfill CLI — extracted from fleet infra for P'Nat school tutorial.

## Lineage

| Source | What we took |
|--------|----------------|
| `maw-js/plugins/atlas/commands/backfill.ts` | Guild sweep, JSON per channel, snowflake `before` pagination |
| `workshop-05-backfill-midterm` (school) | Incremental watermark cursor, rate-limit backoff, slim message schema |

**Not** a maw plugin — zero `maw-js` runtime dependency. Bun + fetch only.

## Install

```bash
git clone https://github.com/MEYD-605/discord-backfill-cli
cd discord-backfill-cli
bun install   # optional — no deps
chmod +x bin/discord-backfill.ts
```

## Token

One of:

```bash
export DISCORD_BOT_TOKEN=...
export DISCORD_STATE_DIR=~/.claude/channels/discord-gmgrok   # reads .env
pass show discord/atlas-oracle-token
```

## Commands

```bash
# identity
bun bin/discord-backfill.ts whoami

# discover
bun bin/discord-backfill.ts list guilds
bun bin/discord-backfill.ts list channels --guild=Clubs

# single channel (tutorial default)
bun bin/discord-backfill.ts channel 1500775333283237970 --limit=50

# guild sweep (atlas parity)
bun bin/discord-backfill.ts guild --guild=Clubs --limit=100
bun bin/discord-backfill.ts guild --guild=Clubs --all

# incremental watermark
bun bin/discord-backfill.ts cursor 1500775333283237970
```

## Output

- Messages: `~/.discord/backfill/<guild>/<channel>.json`
- Cursor: `~/.discord/backfill-state/<channelId>.json` (`live_newest_id` for incremental)

## Why standalone?

Push relay drops messages when agent queue is full. Polling backfill with snowflake cursor is the **lossless safety net** — same doctrine as `maw atlas backfill`, teachable without full maw stack.

## Fleet

- **maclab:gmgrok** — execute lane (Bo GO 2026-07-01)
- **gmaicore** — planning clip tutorial