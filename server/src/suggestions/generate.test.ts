import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import type * as OpenAiModule from "../ai/openaiResponses.js";
import {
  asPoolClient,
  createMockPool,
  mockedConnect,
  mockedQuery,
  mockQueryResult,
} from "../testUtils/pgMocks.js";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: {
    OPENAI_API_KEY: "test-key" as string | undefined,
    OPENAI_MODEL: "model-under-test",
  },
}));

vi.mock("../config/env.js", () => ({ env: mockEnv }));
vi.mock("../db/pool.js", () => ({ pool: createMockPool() }));
vi.mock("./context.js", () => ({
  loadSubscribedChannels: vi.fn(),
  loadRecentVideos: vi.fn(),
  loadUserLists: vi.fn(),
  loadSuggestionRows: vi.fn(),
}));
vi.mock("../ai/openaiResponses.js", async (importOriginal) => ({
  ...(await importOriginal<typeof OpenAiModule>()),
  callOpenAiJson: vi.fn(),
}));

const { pool } = await import("../db/pool.js");
const context = await import("./context.js");
const { callOpenAiJson, OpenAiError } = await import("../ai/openaiResponses.js");
const { AI_SUGGESTIONS_DAILY_LIMIT, GenerationError, generateSuggestions } =
  await import("./generate.js");
const { NEW_MIN_CHANNELS } = await import("./resolve.js");

const USER = "user-1";
const LIST_ID = "list-uuid-1";

// five subscribed channels, numbered 1 to 5 in the prompt in this order
const CHANNELS = [1, 2, 3, 4, 5].map((n) => ({
  channelId: `UCchan${n}secret`,
  title: `Channel ${n}`,
  thumbUrl: null,
}));

let events: string[];
let usageCount: number;
let usageInsertFails: boolean;
let clientCalls: { sql: string; params: unknown[] }[];
let clientFailsOn: string | null;
let clientRelease: Mock;

function usageRows(): unknown[][] {
  return mockedQuery(vi.mocked(pool.query))
    .mock.calls.filter(([sql]) => sql.includes("insert into ai_usage_log"))
    .map(([, params]) => params ?? []);
}

function modelReturns(suggestions: unknown[], tokens = { in: 1200, out: 340 }) {
  vi.mocked(callOpenAiJson).mockImplementation(async () => {
    events.push("openai");
    return {
      text: JSON.stringify({ suggestions }),
      inputTokens: tokens.in,
      outputTokens: tokens.out,
    };
  });
}

const NEW_SPACE = { kind: "new", listRef: null, name: "Space", channelRefs: [1, 2, 3] };
const NEW_CARS = { kind: "new", listRef: null, name: "Cars", channelRefs: [3, 4, 5] };
const EXTEND_COOKING = { kind: "extend", listRef: 1, name: null, channelRefs: [2] };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});

  mockEnv.OPENAI_API_KEY = "test-key";
  events = [];
  usageCount = 0;
  usageInsertFails = false;
  clientCalls = [];
  clientFailsOn = null;
  clientRelease = vi.fn();

  mockedQuery(vi.mocked(pool.query)).mockImplementation(async (sql) => {
    if (sql.includes("from ai_usage_log"))
      return mockQueryResult({ rows: [{ count: usageCount }] });
    if (sql.includes("insert into ai_usage_log")) {
      if (usageInsertFails) throw new Error("log table is down");
      events.push("log");
      return mockQueryResult({ rowCount: 1 });
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  });

  const client = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      events.push(sql.trim().split(/\s/)[0] ?? "");
      clientCalls.push({ sql, params });
      if (clientFailsOn && sql.includes(clientFailsOn)) throw new Error("insert blew up");
      return mockQueryResult();
    }),
    release: clientRelease,
  };
  mockedConnect(vi.mocked(pool.connect)).mockResolvedValue(asPoolClient(client));

  vi.mocked(context.loadSubscribedChannels).mockResolvedValue(CHANNELS);
  vi.mocked(context.loadRecentVideos).mockResolvedValue(
    new Map(CHANNELS.map((c) => [c.channelId, { titles: [`${c.title} video`], newestAt: 1000 }])),
  );
  vi.mocked(context.loadUserLists).mockResolvedValue([
    { id: LIST_ID, name: "Cooking", channelIds: [CHANNELS[0]!.channelId] },
  ]);
  vi.mocked(context.loadSuggestionRows).mockResolvedValue([]);
  modelReturns([NEW_SPACE, NEW_CARS, EXTEND_COOKING]);
});

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (err) {
    return err instanceof GenerationError ? err.code : `other: ${String(err)}`;
  }
}

describe("generateSuggestions guards", () => {
  it("does nothing at all without an api key", async () => {
    mockEnv.OPENAI_API_KEY = undefined;

    expect(await codeOf(generateSuggestions(USER))).toBe("AI_DISABLED");

    expect(pool.query).not.toHaveBeenCalled();
    expect(pool.connect).not.toHaveBeenCalled();
    expect(context.loadSubscribedChannels).not.toHaveBeenCalled();
    expect(callOpenAiJson).not.toHaveBeenCalled();
  });

  it.each([
    ["at the limit", AI_SUGGESTIONS_DAILY_LIMIT, "DAILY_LIMIT"],
    ["one below the limit", AI_SUGGESTIONS_DAILY_LIMIT - 1, undefined],
  ])("%s the daily cap decides before any model call", async (_label, count, expected) => {
    usageCount = count;

    expect(await codeOf(generateSuggestions(USER))).toBe(expected);

    expect(callOpenAiJson).toHaveBeenCalledTimes(expected ? 0 : 1);
    if (expected) {
      expect(usageRows()).toHaveLength(0);
      expect(context.loadSubscribedChannels).not.toHaveBeenCalled();
    }
  });

  it("counts this user's recent attempts of any status", async () => {
    await generateSuggestions(USER);

    const countCall = mockedQuery(vi.mocked(pool.query)).mock.calls[0];
    expect(countCall?.[1]?.[0]).toBe(USER);
    // no status condition, failed attempts count toward the cap too
    expect(countCall?.[0]).not.toMatch(/status\s*(=|in\b|<>|!=)/i);
  });

  it.each([
    ["below the minimum", NEW_MIN_CHANNELS - 1, "NOT_ENOUGH_CHANNELS"],
    ["at the minimum", NEW_MIN_CHANNELS, undefined],
  ])("%s number of channels", async (_label, count, expected) => {
    vi.mocked(context.loadSubscribedChannels).mockResolvedValue(CHANNELS.slice(0, count));
    modelReturns([{ kind: "new", listRef: null, name: "Few", channelRefs: [1, 2, 3] }]);

    expect(await codeOf(generateSuggestions(USER))).toBe(expected);

    if (expected) {
      expect(callOpenAiJson).not.toHaveBeenCalled();
      expect(usageRows()).toHaveLength(0);
    }
  });
});

// holds the model call open until the test lets it finish
function holdModelCall(): () => void {
  const { promise, resolve } = Promise.withResolvers<{
    text: string;
    inputTokens: number;
    outputTokens: number;
  }>();
  vi.mocked(callOpenAiJson).mockImplementationOnce(() => promise);
  return () =>
    resolve({
      text: JSON.stringify({ suggestions: [NEW_SPACE] }),
      inputTokens: 1,
      outputTokens: 1,
    });
}

describe("generateSuggestions in flight guard", () => {
  it("answers a second request at once, with no model call and no log row", async () => {
    const finish = holdModelCall();

    const first = generateSuggestions(USER);
    await vi.waitFor(() => expect(callOpenAiJson).toHaveBeenCalledTimes(1));

    expect(await codeOf(generateSuggestions(USER))).toBe("GENERATION_IN_PROGRESS");
    expect(callOpenAiJson).toHaveBeenCalledTimes(1);
    expect(usageRows()).toHaveLength(0);

    finish();
    await first;
    expect(usageRows()).toHaveLength(1);
  });

  it("does not block a different user", async () => {
    const finish = holdModelCall();

    const first = generateSuggestions("user-a");
    await vi.waitFor(() => expect(callOpenAiJson).toHaveBeenCalledTimes(1));

    // user b gets the normal mock and finishes while user a is still waiting
    expect(await codeOf(generateSuggestions("user-b"))).toBeUndefined();

    finish();
    await first;
  });

  it("lets the same user go again after a success and after a failure", async () => {
    await generateSuggestions(USER);

    vi.mocked(callOpenAiJson).mockRejectedValueOnce(new OpenAiError("down", "http"));
    expect(await codeOf(generateSuggestions(USER))).toBe("GENERATION_FAILED");

    expect(await codeOf(generateSuggestions(USER))).toBeUndefined();
  });
});

describe("generateSuggestions prompt", () => {
  it("sends numbers only, never a channel id or list id", async () => {
    await generateSuggestions(USER);

    const args = vi.mocked(callOpenAiJson).mock.calls[0]![0];
    for (const id of [...CHANNELS.map((c) => c.channelId), LIST_ID]) {
      expect(args.user).not.toContain(id);
    }
  });

  it("includes the previous batch whatever its status", async () => {
    vi.mocked(context.loadSuggestionRows).mockResolvedValue([
      {
        id: "s1",
        slot: 1,
        kind: "new",
        name: "Old Idea",
        targetListId: null,
        channelIds: [CHANNELS[0]!.channelId, CHANNELS[1]!.channelId],
        status: "hidden",
      },
    ]);

    await generateSuggestions(USER);

    expect(vi.mocked(callOpenAiJson).mock.calls[0]![0].user).toContain("new|Old Idea|1,2");
  });
});

describe("generateSuggestions on success", () => {
  it("replaces the saved batch after the model call, slots in order, in one transaction", async () => {
    await generateSuggestions(USER);

    expect(events.filter((e) => e !== "log")).toEqual([
      "openai",
      "BEGIN",
      "delete",
      "insert",
      "insert",
      "insert",
      "COMMIT",
    ]);

    const inserts = clientCalls.filter((c) => c.sql.includes("insert into list_suggestions"));
    expect(inserts.map((c) => c.params)).toEqual([
      [
        USER,
        1,
        "new",
        "Space",
        null,
        [CHANNELS[0]!.channelId, CHANNELS[1]!.channelId, CHANNELS[2]!.channelId],
      ],
      [
        USER,
        2,
        "new",
        "Cars",
        null,
        [CHANNELS[2]!.channelId, CHANNELS[3]!.channelId, CHANNELS[4]!.channelId],
      ],
      [USER, 3, "extend", null, LIST_ID, [CHANNELS[1]!.channelId]],
    ]);
    expect(clientCalls.find((c) => c.sql.includes("delete from list_suggestions"))?.params).toEqual(
      [USER],
    );
    expect(clientRelease).toHaveBeenCalledTimes(1);
  });

  it("writes one ok log row with the model and token counts, before the replace", async () => {
    await generateSuggestions(USER);

    expect(usageRows()).toEqual([[USER, "suggest_lists", "ok", "model-under-test", 1200, 340]]);
    expect(events.indexOf("log")).toBeLessThan(events.indexOf("BEGIN"));
  });

  it("stores only the valid ones and still replaces the old batch", async () => {
    modelReturns([
      NEW_SPACE,
      { kind: "new", listRef: null, name: "Broken", channelRefs: [99] },
      NEW_CARS,
    ]);

    await generateSuggestions(USER);

    const inserts = clientCalls.filter((c) => c.sql.includes("insert into list_suggestions"));
    expect(inserts.map((c) => [c.params[1], c.params[3]])).toEqual([
      [1, "Space"],
      [2, "Cars"],
    ]);
    expect(events).toContain("delete");
  });
});

describe("generateSuggestions failures leave the old batch alone", () => {
  function expectUntouched() {
    expect(pool.connect).not.toHaveBeenCalled();
    expect(events).not.toContain("delete");
  }

  it.each(["timeout", "http", "refusal", "incomplete", "empty"] as const)(
    "a %s from OpenAI is a failed attempt with no tokens",
    async (reason) => {
      vi.mocked(callOpenAiJson).mockRejectedValue(new OpenAiError("nope", reason));

      expect(await codeOf(generateSuggestions(USER))).toBe("GENERATION_FAILED");

      expect(usageRows()).toEqual([
        [USER, "suggest_lists", "failed", "model-under-test", null, null],
      ]);
      expectUntouched();
    },
  );

  it("output that is not JSON is a failed attempt that still records the tokens", async () => {
    vi.mocked(callOpenAiJson).mockResolvedValue({
      text: "sorry I cannot",
      inputTokens: 900,
      outputTokens: 12,
    });

    expect(await codeOf(generateSuggestions(USER))).toBe("GENERATION_FAILED");

    expect(usageRows()).toEqual([[USER, "suggest_lists", "failed", "model-under-test", 900, 12]]);
    expectUntouched();
  });

  it("zero visible suggestions after the rules is a failed attempt", async () => {
    modelReturns([
      { kind: "new", listRef: null, name: "Ghosts", channelRefs: [90, 91, 92] },
      { kind: "extend", listRef: 7, name: null, channelRefs: [1] },
      // clashes with the existing list, case insensitive
      { kind: "new", listRef: null, name: "COOKING", channelRefs: [1, 2, 3] },
    ]);

    expect(await codeOf(generateSuggestions(USER))).toBe("GENERATION_FAILED");

    expect(usageRows()).toEqual([[USER, "suggest_lists", "failed", "model-under-test", 1200, 340]]);
    expectUntouched();
  });

  it("a logging error never hides the real outcome", async () => {
    usageInsertFails = true;

    expect(await codeOf(generateSuggestions(USER))).toBeUndefined();
    expect(events).toContain("COMMIT");

    vi.mocked(callOpenAiJson).mockRejectedValue(new OpenAiError("nope", "http"));
    expect(await codeOf(generateSuggestions(USER))).toBe("GENERATION_FAILED");
  });

  it("rolls back and rethrows when the replace itself fails", async () => {
    clientFailsOn = "insert into list_suggestions";

    expect(await codeOf(generateSuggestions(USER))).toMatch(/^other: .*insert blew up/);

    expect(events).toContain("ROLLBACK");
    expect(events).not.toContain("COMMIT");
    expect(clientRelease).toHaveBeenCalledTimes(1);
  });
});
