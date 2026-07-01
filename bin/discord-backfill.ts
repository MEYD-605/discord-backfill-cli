#!/usr/bin/env bun
/**
 * discord-backfill — standalone CLI
 *
 * Extracted from:
 *   - maw-js/plugins/atlas/commands/backfill.ts (guild sweep + JSON checkpoint)
 *   - workshop-05 school pattern (snowflake before-cursor, incremental watermark)
 *
 * Usage:
 *   discord-backfill whoami
 *   discord-backfill list guilds
 *   discord-backfill list channels [--guild=NAME|ID]
 *   discord-backfill channel <channelId> [--limit=N] [--guild=NAME]
 *   discord-backfill guild [--guild=NAME|ID] [--all] [--limit=N]
 */
import { getMe, getToken, listGuilds } from "../lib/discord";
import { loadCursor, runBackfill } from "../lib/backfill";

const C = {
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};

function parseFlag(args: string[], name: string, fallback?: string): string | undefined {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : fallback;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

function usage() {
  console.log(`${C.bold}discord-backfill${C.reset} — standalone Discord channel backfill CLI`);
  console.log(`  whoami`);
  console.log(`  list guilds`);
  console.log(`  list channels [--guild=NAME|ID]`);
  console.log(`  channel <channelId> [--limit=N] [--guild=NAME] [--no-incremental]`);
  console.log(`  guild [--guild=NAME|ID] [--all] [--limit=N] [--list]`);
  console.log(`  cursor <channelId>                     show incremental watermark`);
  console.log("");
  console.log(`${C.dim}env: DISCORD_BOT_TOKEN | DISCORD_STATE_DIR/.env | pass discord/atlas-oracle-token${C.reset}`);
  console.log(`${C.dim}out: ~/.discord/backfill/<guild>/<channel>.json${C.reset}`);
  console.log(`${C.dim}state: ~/.discord/backfill-state/<channelId>.json${C.reset}`);
}

async function main() {
  const [, , sub, sub2, ...rest] = process.argv;
  const args = [sub2, ...rest].filter(Boolean) as string[];

  if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
    usage();
    return;
  }

  const token = getToken();

  if (sub === "whoami") {
    const me = await getMe(token);
    console.log(`${C.green}✓${C.reset} @${me.username} (${me.id})`);
    return;
  }

  if (sub === "list" && sub2 === "guilds") {
    const guilds = await listGuilds(token);
    for (const g of guilds) console.log(`  ${g.name} ${C.dim}(${g.id})${C.reset}`);
    console.log(`${C.dim}${guilds.length} guild(s)${C.reset}`);
    return;
  }

  if (sub === "list" && sub2 === "channels") {
    await runBackfill(token, {
      guildFilter: parseFlag(args, "guild"),
      listOnly: true,
      onLog: (s) => console.log(s),
    });
    return;
  }

  if (sub === "cursor") {
    const channelId = sub2;
    if (!channelId) {
      console.error("usage: cursor <channelId>");
      process.exit(1);
    }
    const { loadCursor: lc } = await import("../lib/backfill");
    const stateDir = process.env.DISCORD_BACKFILL_STATE || `${process.env.HOME}/.discord/backfill-state`;
    console.log(JSON.stringify(lc(stateDir, channelId), null, 2));
    return;
  }

  if (sub === "channel") {
    const channelId = sub2;
    if (!channelId) {
      console.error("usage: channel <channelId> [--limit=N] [--guild=NAME]");
      process.exit(1);
    }
    const limit = Number(parseFlag(args, "limit", "1000"));
    const guildFilter = parseFlag(args, "guild");
    console.log(`${C.bold}${C.yellow}backfill channel${C.reset} ${channelId} limit=${limit}`);
    const cur = loadCursor(
      process.env.DISCORD_BACKFILL_STATE || `${process.env.HOME}/.discord/backfill-state`,
      channelId,
    );
    if (cur.live_newest_id) {
      console.log(`${C.dim}incremental since ${cur.live_newest_id}${C.reset}`);
    }
    const { backfillChannel } = await import("../lib/backfill");
    const n = await backfillChannel(token, channelId, channelId, guildFilter || "direct", {
      limit,
      guildFilter,
      incremental: !hasFlag(args, "no-incremental"),
      onLog: (s) => console.log(s),
    });
    console.log(`${C.green}done${C.reset} ${n} messages`);
    return;
  }

  if (sub === "guild") {
    const fetchAll = hasFlag(args, "all");
    const listOnly = hasFlag(args, "list");
    const limit = fetchAll ? 10_000 : Number(parseFlag(args, "limit", "100"));
    await runBackfill(token, {
      guildFilter: parseFlag(args, "guild"),
      limit,
      listOnly,
      incremental: !hasFlag(args, "no-incremental"),
      onLog: (s) => console.log(s),
    });
    return;
  }

  usage();
  process.exit(1);
}

main().catch((e) => {
  console.error(`${C.red}error:${C.reset}`, e instanceof Error ? e.message : e);
  process.exit(1);
});