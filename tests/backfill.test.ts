import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backfillChannel } from "../lib/backfill.js";
import { compareSnowflakes, fetchMessages } from "../lib/discord.js";

const dirs: string[] = [];
const mkTmp = () => {
  const d = mkdtempSync(join(tmpdir(), "discord-bf-test-"));
  dirs.push(d);
  return d;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function mockFetch(batches: unknown[][]) {
  let i = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(batches[i++] ?? []), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = orig;
  };
}

describe("snowflake ordering & stopAtId", () => {
  test("compares 17-digit and 18-digit ids numerically", () => {
    expect(compareSnowflakes("99999999999999999", "100000000000000000")).toBeLessThan(0);
    expect(compareSnowflakes("100000000000000000", "99999999999999999")).toBeGreaterThan(0);
    expect(compareSnowflakes("100", "100")).toBe(0);
  });

  test("fetchMessages keeps newer 18-digit message when stopAtId is 17-digit", async () => {
    const restore = mockFetch([
      [
        { id: "100000000000000000", content: "new18", author: { id: "1", username: "a" }, timestamp: "2026-01-02T00:00:00Z" },
        { id: "99999999999999999", content: "old17", author: { id: "1", username: "a" }, timestamp: "2026-01-01T00:00:00Z" },
      ],
    ]);
    try {
      const msgs = await fetchMessages("tok", "ch1", { stopAtId: "99999999999999999", batchSleepMs: 0 });
      expect(msgs.map((m) => m.id)).toEqual(["100000000000000000"]);
    } finally {
      restore();
    }
  });
});

describe("backfillChannel safety", () => {
  test("refuses to overwrite corrupted JSON and leaves cursor untouched", async () => {
    const root = mkTmp();
    const outDir = join(root, "out");
    const stateDir = join(root, "state");
    mkdirSync(join(outDir, "g"), { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    const outFile = join(outDir, "g", "c.json");
    const cursorFile = join(stateDir, "ch1.json");
    writeFileSync(outFile, '[{"id":"100"},{"id":"101"');
    writeFileSync(cursorFile, JSON.stringify({ live_newest_id: "101", backfill_oldest_id: "100" }));

    const restore = mockFetch([
      [{ id: "102", content: "new", author: { id: "1", username: "a" }, timestamp: "2026-01-02T00:00:00Z" }],
    ]);
    try {
      await expect(backfillChannel("tok", "ch1", "c", "g", { outDir, stateDir, incremental: true })).rejects.toThrow(/corrupted/i);
      expect(readFileSync(outFile, "utf8")).toBe('[{"id":"100"},{"id":"101"');
      expect(JSON.parse(readFileSync(cursorFile, "utf8")).live_newest_id).toBe("101");
    } finally {
      restore();
    }
  });

  test("refuses to overwrite valid non-array JSON and leaves cursor untouched", async () => {
    const root = mkTmp();
    const outDir = join(root, "out");
    const stateDir = join(root, "state");
    mkdirSync(join(outDir, "g"), { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    const outFile = join(outDir, "g", "c.json");
    const cursorFile = join(stateDir, "ch1.json");
    writeFileSync(outFile, JSON.stringify({ oops: true }));
    writeFileSync(cursorFile, JSON.stringify({ live_newest_id: "101", backfill_oldest_id: "100" }));

    const restore = mockFetch([
      [{ id: "102", content: "new", author: { id: "1", username: "a" }, timestamp: "2026-01-02T00:00:00Z" }],
    ]);
    try {
      await expect(backfillChannel("tok", "ch1", "c", "g", { outDir, stateDir, incremental: true })).rejects.toThrow(/non-array/i);
      expect(readFileSync(outFile, "utf8")).toBe(JSON.stringify({ oops: true }));
      expect(JSON.parse(readFileSync(cursorFile, "utf8")).live_newest_id).toBe("101");
    } finally {
      restore();
    }
  });

  test("merges incrementally, sorts numerically, and writes atomically without leftover .tmp", async () => {
    const root = mkTmp();
    const outDir = join(root, "out");
    const stateDir = join(root, "state");
    mkdirSync(join(outDir, "g"), { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    const outFile = join(outDir, "g", "c.json");
    writeFileSync(outFile, JSON.stringify([{ id: "99999999999999999", content: "old17" }]));

    const restore = mockFetch([
      [{ id: "100000000000000000", content: "new18", author: { id: "1", username: "a" }, timestamp: "2026-01-02T00:00:00Z" }],
    ]);
    try {
      const added = await backfillChannel("tok", "ch1", "c", "g", { outDir, stateDir, incremental: true });
      expect(added).toBe(1);
      const saved = JSON.parse(readFileSync(outFile, "utf8"));
      expect(saved.map((m: { id: string }) => m.id)).toEqual(["99999999999999999", "100000000000000000"]);
      expect(readdirSync(join(outDir, "g")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    } finally {
      restore();
    }
  });
});
