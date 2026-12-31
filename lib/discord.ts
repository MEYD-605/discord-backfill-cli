/**
 * Discord REST client — snowflake cursor pagination.
 * Pattern: maw-js/plugins/atlas/lib/discord.ts + workshop-05 school.
 */
import { spawnSync } from "child_process";

const API = "https://discord.com/api/v10";
const UA = "discord-backfill-cli/0.1.0";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DiscordMessage {
  id: string;
  channel_id?: string;
  author?: { id: string; username?: string; bot?: boolean; global_name?: string | null };
  content?: string;
  timestamp?: string;
  edited_timestamp?: string | null;
  attachments?: { id: string; filename: string; size: number; url?: string }[];
}

export interface Guild {
  id: string;
  name: string;
}

export interface Channel {
  id: string;
  name: string;
  type: number;
  position?: number;
}

export function getToken(): string {
  const env = process.env.DISCORD_BOT_TOKEN?.trim();
  if (env) return env;

  const stateDir = process.env.DISCORD_STATE_DIR;
  if (stateDir) {
    try {
      const { readFileSync } = require("fs");
      const { join } = require("path");
      const raw = readFileSync(join(stateDir, ".env"), "utf8") as string;
      for (const line of raw.split("\n")) {
        if (line.startsWith("DISCORD_BOT_TOKEN=")) {
          return line.slice("DISCORD_BOT_TOKEN=".length).trim().replace(/^["']|["']$/g, "");
        }
      }
    } catch {
      /* fall through */
    }
  }

  const r = spawnSync("pass", ["show", "discord/atlas-oracle-token"], { encoding: "utf8" });
  const tok = (r.stdout || "").trim().split("\n")[0];
  if (tok) return tok;

  throw new Error("no token: set DISCORD_BOT_TOKEN or DISCORD_STATE_DIR/.env or pass discord/atlas-oracle-token");
}

async function request<T>(path: string, token: string, method = "GET", body?: unknown): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        "Content-Type": "application/json",
        "User-Agent": UA,
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 429) {
      const retry = Number(res.headers.get("retry-after") || "1");
      await sleep((retry + 0.5) * 1000);
      continue;
    }

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Discord ${res.status} ${method} ${path}: ${txt.slice(0, 200)}`);
    }

    const txt = await res.text();
    try {
      return JSON.parse(txt) as T;
    } catch {
      return { raw: txt } as T;
    }
  }
  throw new Error(`rate-limited too many times: ${path}`);
}

export async function getMe(token: string) {
  return request<{ id: string; username: string }>("/users/@me", token);
}

export async function listGuilds(token: string): Promise<Guild[]> {
  return request<Guild[]>("/users/@me/guilds", token);
}

export async function getGuildChannels(token: string, guildId: string): Promise<Channel[]> {
  return request<Channel[]>(`/guilds/${guildId}/channels`, token);
}

export async function getMessages(
  token: string,
  channelId: string,
  limit = 100,
  before?: string,
): Promise<DiscordMessage[]> {
  let path = `/channels/${channelId}/messages?limit=${Math.min(limit, 100)}`;
  if (before) path += `&before=${before}`;
  return request<DiscordMessage[]>(path, token);
}

export function compareSnowflakes(a: string, b: string): number {
  const ai = BigInt(a);
  const bi = BigInt(b);
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

export function filterTextChannels(channels: Channel[]): Channel[] {
  return Array.isArray(channels) ? channels.filter((c) => c.type === 0) : [];
}

export interface FetchOptions {
  limit?: number;
  stopAtId?: string;
  batchSleepMs?: number;
}

/** Paginate older messages via `before` snowflake cursor (lossless safety net). */
export async function fetchMessages(
  token: string,
  channelId: string,
  opts: FetchOptions = {},
): Promise<DiscordMessage[]> {
  const limit = opts.limit ?? 10_000;
  const batchSleepMs = opts.batchSleepMs ?? 500;
  const all: DiscordMessage[] = [];
  let before: string | undefined;

  while (all.length < limit) {
    const want = Math.min(100, limit - all.length);
    const batch = await getMessages(token, channelId, want, before);
    if (!Array.isArray(batch) || batch.length === 0) break;

    let hitStop = false;
    for (const m of batch) {
      if (opts.stopAtId && compareSnowflakes(m.id, opts.stopAtId) <= 0) {
        hitStop = true;
        break;
      }
      all.push(m);
    }

    before = batch[batch.length - 1].id;
    if (hitStop || batch.length < want) break;
    await sleep(batchSleepMs);
  }

  all.sort((a, b) => compareSnowflakes(a.id, b.id));
  return all;
}