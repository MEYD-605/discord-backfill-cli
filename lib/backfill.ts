/**
 * Backfill engine — extracted from maw atlas commands/backfill.ts.
 * Writes JSON per channel + cursor checkpoint for incremental resume.
 */
import { renameSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { compareSnowflakes, fetchMessages,
  filterTextChannels,
  getGuildChannels,
  listGuilds,
  type DiscordMessage, } from "./discord.js";

export interface CursorState {
  live_newest_id?: string;
  backfill_oldest_id?: string;
  updated_at?: string;
}

export interface BackfillOptions {
  guildFilter?: string;
  channelId?: string;
  limit?: number;
  listOnly?: boolean;
  outDir?: string;
  stateDir?: string;
  incremental?: boolean;
  onLog?: (line: string) => void;
}

const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9฀-๿_-]/g, "_").slice(0, 60);

function defaultOutDir() {
  return process.env.DISCORD_BACKFILL_DIR || join(process.env.HOME || ".", ".discord", "backfill");
}

function defaultStateDir() {
  return process.env.DISCORD_BACKFILL_STATE || join(process.env.HOME || ".", ".discord", "backfill-state");
}

function cursorPath(stateDir: string, channelId: string) {
  return join(stateDir, `${channelId}.json`);
}

export function loadCursor(stateDir: string, channelId: string): CursorState {
  const p = cursorPath(stateDir, channelId);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8")) as CursorState;
  } catch {
    return {};
  }
}

export function saveCursor(stateDir: string, channelId: string, cur: CursorState) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    cursorPath(stateDir, channelId),
    JSON.stringify({ ...cur, updated_at: new Date().toISOString() }, null, 2) + "\n",
  );
}

export function slimMessage(m: DiscordMessage) {
  return {
    id: m.id,
    channel_id: m.channel_id,
    author: m.author
      ? {
          id: m.author.id,
          username: m.author.username,
          bot: m.author.bot ?? false,
          global_name: m.author.global_name ?? null,
        }
      : null,
    content: m.content ?? "",
    timestamp: m.timestamp,
    edited_timestamp: m.edited_timestamp ?? null,
    attachments: (m.attachments ?? []).map((a) => ({
      id: a.id,
      filename: a.filename,
      size: a.size,
      url: a.url,
    })),
  };
}

export async function backfillChannel(
  token: string,
  channelId: string,
  channelName: string,
  guildName: string,
  opts: BackfillOptions,
): Promise<number> {
  const log = opts.onLog ?? (() => {});
  const outRoot = opts.outDir || defaultOutDir();
  const stateRoot = opts.stateDir || defaultStateDir();
  const limit = opts.limit ?? 10_000;

  const cur = opts.incremental !== false ? loadCursor(stateRoot, channelId) : {};
  const msgs = await fetchMessages(token, channelId, {
    limit,
    stopAtId: cur.live_newest_id,
    batchSleepMs: 500,
  });

  const outDir = join(outRoot, sanitize(guildName));
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, `${sanitize(channelName)}.json`);

  const slim = msgs.map(slimMessage);
  let written = slim.length;
  const atomicWriteJson = (target: string, data: unknown) => {
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
    renameSync(tmp, target);
  };

  if (opts.incremental !== false) {
    let existing: ReturnType<typeof slimMessage>[] = [];
    if (existsSync(outFile)) {
      const raw = readFileSync(outFile, "utf8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(`Refusing to overwrite corrupted backfill file ${outFile}: ${(err as Error).message}`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error(`Refusing to overwrite non-array backfill file ${outFile}`);
      }
      existing = parsed as ReturnType<typeof slimMessage>[];
    }
    if (slim.length === 0) {
      written = 0;
    } else {
      const seen = new Set(existing.map((m) => m.id));
      const merged = [...existing];
      let added = 0;
      for (const m of slim) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          merged.push(m);
          added += 1;
        }
      }
      merged.sort((a, b) => compareSnowflakes(a.id, b.id));
      atomicWriteJson(outFile, merged);
      written = added;
    }
  } else {
    atomicWriteJson(outFile, slim);
  }

  if (msgs.length > 0) {
    const oldest = opts.incremental !== false ? (cur.backfill_oldest_id ?? msgs[0].id) : msgs[0].id;
    saveCursor(stateRoot, channelId, {
      live_newest_id: msgs[msgs.length - 1].id,
      backfill_oldest_id: oldest,
    });
  }

  if (opts.incremental !== false && msgs.length === 0) {
    log(`  ✓ #${channelName}: 0 new (kept existing) → ${outFile}`);
  } else if (opts.incremental !== false) {
    log(`  ✓ #${channelName}: +${written} new (${msgs.length} fetched) → ${outFile}`);
  } else {
    log(`  ✓ #${channelName}: ${msgs.length} msgs → ${outFile}`);
  }
  return opts.incremental !== false ? written : msgs.length;
}

export async function runBackfill(token: string, opts: BackfillOptions = {}): Promise<{ total: number; channels: number }> {
  const log = opts.onLog ?? ((s: string) => console.log(s));
  const limit = opts.limit ?? (opts.listOnly ? 0 : 10_000);

  // Direct channel mode — skip guild sweep
  if (opts.channelId && !opts.listOnly) {
    const n = await backfillChannel(token, opts.channelId, opts.channelId, opts.guildFilter || "direct", {
      ...opts,
      limit,
    });
    return { total: n, channels: 1 };
  }

  const guilds = await listGuilds(token);
  log(`${guilds.length} guild(s)`);

  let grandTotal = 0;
  let channelCount = 0;

  for (const g of guilds) {
    if (
      opts.guildFilter &&
      !g.id.includes(opts.guildFilter) &&
      !g.name.toLowerCase().includes(opts.guildFilter.toLowerCase())
    ) {
      continue;
    }

    const channels = await getGuildChannels(token, g.id);
    if (!Array.isArray(channels)) {
      log(`  ✗ ${g.name}: access denied`);
      continue;
    }

    const text = filterTextChannels(channels);
    log(`\n${g.name} — ${text.length} text channel(s)`);

    if (opts.listOnly) {
      for (const ch of text) log(`  💬 #${ch.name} (${ch.id})`);
      continue;
    }

    const targets = opts.channelId ? text.filter((c) => c.id === opts.channelId) : text;
    if (opts.channelId && targets.length === 0) {
      // single-channel mode without guild channel list (direct id)
      const n = await backfillChannel(token, opts.channelId, opts.channelId, g.name, { ...opts, limit });
      grandTotal += n;
      channelCount += 1;
      continue;
    }

    let guildSubtotal = 0;
    for (const ch of targets) {
      try {
        const n = await backfillChannel(token, ch.id, ch.name, g.name, { ...opts, limit });
        grandTotal += n;
        guildSubtotal += n;
        channelCount += 1;
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (msg.startsWith("Discord 403 ")) {
          log(`  ✗ #${ch.name}: access denied (403)`);
          continue;
        }
        throw e;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    log(`  guild total: ${guildSubtotal} msgs`);
  }

  return { total: grandTotal, channels: channelCount };
}