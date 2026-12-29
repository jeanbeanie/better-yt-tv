import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockPool, mockedQuery, mockQueryResult } from "../testUtils/pgMocks.js";

vi.mock("../db/pool.js", () => ({
  pool: createMockPool(),
}));

const { pool } = await import("../db/pool.js");
const { loadRecentVideos, loadSuggestionRows } = await import("./context.js");

function lastCall(): { sql: string; params: unknown[] } {
  const [sql, params] = mockedQuery(vi.mocked(pool.query)).mock.calls.at(-1) ?? [];
  return { sql: String(sql), params: params ?? [] };
}

function respondWith(rows: Record<string, unknown>[]) {
  mockedQuery(vi.mocked(pool.query)).mockResolvedValue(mockQueryResult({ rows }));
}

beforeEach(() => {
  vi.mocked(pool.query).mockReset();
});

describe("loadRecentVideos", () => {
  it("groups titles per channel in row order and takes newestAt from the first row", async () => {
    const newest = new Date("2026-03-02T00:00:00Z");
    respondWith([
      { channel_id: "c1", title: "c1 newest", published_at: newest },
      { channel_id: "c1", title: "c1 older", published_at: new Date("2026-03-01T00:00:00Z") },
      { channel_id: "c2", title: "c2 only", published_at: "2026-02-01T00:00:00Z" },
    ]);

    const result = await loadRecentVideos("user-1");

    expect([...result.keys()]).toEqual(["c1", "c2"]);
    expect(result.get("c1")).toEqual({
      titles: ["c1 newest", "c1 older"],
      newestAt: newest.getTime(),
    });
    expect(result.get("c2")).toEqual({
      titles: ["c2 only"],
      newestAt: new Date("2026-02-01T00:00:00Z").getTime(),
    });
  });

  it("uses null for newestAt when the date cannot be read", async () => {
    respondWith([{ channel_id: "c1", title: "t", published_at: "garbage" }]);

    const result = await loadRecentVideos("user-1");

    expect(result.get("c1")).toEqual({ titles: ["t"], newestAt: null });
  });
});

describe("loadSuggestionRows", () => {
  it("does not filter on status, the previous batch for the prompt needs hidden and accepted rows", async () => {
    respondWith([]);

    await loadSuggestionRows("user-1");

    expect(lastCall().sql).not.toMatch(/status\s*(=|in\b|<>|!=)/i);
  });
});
