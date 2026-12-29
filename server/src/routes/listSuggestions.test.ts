import express from "express";
import request from "supertest";
import type { Request, Response, NextFunction } from "express";
import { DatabaseError } from "pg";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as GenerateModule from "../suggestions/generate.js";
import type { StoredSuggestionRow as StoredRow } from "../suggestions/context.js";
import {
  asPoolClient,
  createMockPool,
  mockedConnect,
  mockQueryResult,
} from "../testUtils/pgMocks.js";
import type { AuthedRequest } from "../auth/requireAuth.js";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: {
    OPENAI_API_KEY: "test-key" as string | undefined,
    OPENAI_MODEL: "model-under-test",
    CLIENT_ORIGIN: "https://app.example.test",
  },
}));

vi.mock("../config/env.js", () => ({ env: mockEnv }));
vi.mock("../db/pool.js", () => ({ pool: createMockPool() }));

let mockAuthPasses = true;

vi.mock("../auth/requireAuth.js", () => ({
  requireAuth: (req: Request, res: Response, next: NextFunction) => {
    if (!mockAuthPasses) {
      return res.status(401).json({ code: "AUTH_REQUIRED", message: "Not signed in" });
    }
    (req as AuthedRequest).userId = "test-user-id";
    next();
  },
}));

vi.mock("../suggestions/context.js", () => ({
  loadSubscribedChannels: vi.fn(),
  loadUserLists: vi.fn(),
  loadSuggestionRows: vi.fn(),
  loadRecentVideos: vi.fn(),
}));

vi.mock("../suggestions/generate.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GenerateModule>()),
  generateSuggestions: vi.fn(),
  countRecentGenerations: vi.fn(),
}));

const { pool } = await import("../db/pool.js");
const context = await import("../suggestions/context.js");
const generate = await import("../suggestions/generate.js");
const { listSuggestionsRouter } = await import("./listSuggestions.js");
const { NEW_MIN_CHANNELS } = await import("../suggestions/resolve.js");

const USER = "test-user-id";
const SUGGESTION_ID = "11111111-1111-1111-1111-111111111111";
const LIST_ID = "22222222-2222-2222-2222-222222222222";
const NEW_LIST_ID = "33333333-3333-3333-3333-333333333333";

const CHANNELS = [1, 2, 3, 4].map((n) => ({
  channelId: `ch${n}`,
  title: `Channel ${n}`,
  thumbUrl: n % 2 ? `thumb${n}` : null,
}));

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/list-suggestions", listSuggestionsRouter);
  // surfaces thrown errors as 500 like the real app's error handler
  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: "Internal error" });
  });
  return app;
}

function row(overrides: Partial<StoredRow> & Pick<StoredRow, "id" | "slot">): StoredRow {
  return {
    kind: "new",
    name: "Space",
    targetListId: null,
    channelIds: ["ch1", "ch2", "ch3"],
    status: "pending",
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});

  mockAuthPasses = true;
  mockEnv.OPENAI_API_KEY = "test-key";
  mockEnv.CLIENT_ORIGIN = "https://app.example.test";

  vi.mocked(context.loadSubscribedChannels).mockResolvedValue(CHANNELS);
  vi.mocked(context.loadUserLists).mockResolvedValue([
    { id: LIST_ID, name: "Cooking", channelIds: ["ch1"] },
  ]);
  vi.mocked(context.loadSuggestionRows).mockResolvedValue([]);
  vi.mocked(generate.countRecentGenerations).mockResolvedValue(0);
});

describe("auth", () => {
  it.each([
    ["get", "/api/list-suggestions"],
    ["post", "/api/list-suggestions/generate"],
    ["post", `/api/list-suggestions/${SUGGESTION_ID}/hide`],
    ["post", `/api/list-suggestions/${SUGGESTION_ID}/accept`],
  ] as const)(
    "%s %s needs a signed in user and touches nothing without one",
    async (method, url) => {
      mockAuthPasses = false;

      const res = await request(buildApp())[method](url);

      expect(res.status).toBe(401);
      expect(pool.query).not.toHaveBeenCalled();
      expect(pool.connect).not.toHaveBeenCalled();
      expect(generate.generateSuggestions).not.toHaveBeenCalled();
      expect(context.loadSuggestionRows).not.toHaveBeenCalled();
    },
  );
});

describe("GET /api/list-suggestions", () => {
  it("answers disabled without any lookup when there is no api key", async () => {
    mockEnv.OPENAI_API_KEY = undefined;

    const res = await request(buildApp()).get("/api/list-suggestions");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      enabled: false,
      canGenerate: false,
      capReached: false,
      suggestions: [],
    });
    expect(context.loadSubscribedChannels).not.toHaveBeenCalled();
    expect(context.loadSuggestionRows).not.toHaveBeenCalled();
    expect(generate.countRecentGenerations).not.toHaveBeenCalled();
  });

  it("returns only pending suggestions that still pass the rules, in slot order", async () => {
    vi.mocked(context.loadSuggestionRows).mockResolvedValue([
      row({ id: "a", slot: 1, name: "Space" }),
      row({
        id: "b",
        slot: 2,
        kind: "extend",
        name: null,
        targetListId: LIST_ID,
        channelIds: ["ch1", "ch4"],
      }),
      // hidden and accepted rows are history, not cards
      row({ id: "c", slot: 3, status: "hidden" }),
      row({ id: "d", slot: 4, status: "accepted" }),
      // pending but a list with this name exists now, in another case
      row({ id: "e", slot: 5, name: "COOKING" }),
      // pending but its target list is gone
      row({
        id: "f",
        slot: 6,
        kind: "extend",
        name: null,
        targetListId: "gone",
        channelIds: ["ch4"],
      }),
    ]);

    const res = await request(buildApp()).get("/api/list-suggestions");

    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.suggestions).toEqual([
      {
        id: "a",
        kind: "new",
        name: "Space",
        targetListId: null,
        channels: [CHANNELS[0], CHANNELS[1], CHANNELS[2]],
      },
      {
        id: "b",
        kind: "extend",
        // the target list's current name, and only the channel it does not have yet
        name: "Cooking",
        targetListId: LIST_ID,
        channels: [CHANNELS[3]],
      },
    ]);
  });

  it.each([
    ["below the minimum", NEW_MIN_CHANNELS - 1, false],
    ["at the minimum", NEW_MIN_CHANNELS, true],
  ])("canGenerate with %s number of channels", async (_label, count, expected) => {
    vi.mocked(context.loadSubscribedChannels).mockResolvedValue(
      Array.from({ length: count }, (_, i) => ({
        channelId: `x${i}`,
        title: `X${i}`,
        thumbUrl: null,
      })),
    );

    const res = await request(buildApp()).get("/api/list-suggestions");

    expect(res.body.canGenerate).toBe(expected);
  });

  it.each([
    ["one below the limit", generate.AI_SUGGESTIONS_DAILY_LIMIT - 1, false],
    ["at the limit", generate.AI_SUGGESTIONS_DAILY_LIMIT, true],
  ])("capReached is decided %s", async (_label, count, expected) => {
    vi.mocked(generate.countRecentGenerations).mockResolvedValue(count);

    const res = await request(buildApp()).get("/api/list-suggestions");

    expect(res.body.capReached).toBe(expected);
  });
});

describe("POST /api/list-suggestions/generate", () => {
  it("generates for the signed in user and answers with the visible suggestions", async () => {
    vi.mocked(context.loadSuggestionRows).mockResolvedValue([row({ id: "a", slot: 1 })]);

    const res = await request(buildApp()).post("/api/list-suggestions/generate");

    expect(res.status).toBe(200);
    expect(generate.generateSuggestions).toHaveBeenCalledWith(USER);
    expect(res.body.suggestions.map((s: { id: string }) => s.id)).toEqual(["a"]);
  });

  it.each([
    ["AI_DISABLED", 503],
    ["GENERATION_IN_PROGRESS", 409],
    ["DAILY_LIMIT", 429],
    ["NOT_ENOUGH_CHANNELS", 422],
    ["GENERATION_FAILED", 502],
  ] as const)("maps %s to %i with its code and a message", async (code, status) => {
    vi.mocked(generate.generateSuggestions).mockRejectedValue(new generate.GenerationError(code));

    const res = await request(buildApp()).post("/api/list-suggestions/generate");

    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
    expect(typeof res.body.message).toBe("string");
    expect(res.body.message.length).toBeGreaterThan(0);
  });

  it("passes an unexpected error on to the error handler", async () => {
    vi.mocked(generate.generateSuggestions).mockRejectedValue(new Error("db down"));

    const res = await request(buildApp()).post("/api/list-suggestions/generate");

    expect(res.status).toBe(500);
  });
});

describe("POST /api/list-suggestions/:id/hide", () => {
  it("404s a malformed id without touching the database", async () => {
    const res = await request(buildApp()).post("/api/list-suggestions/not-a-uuid/hide");

    expect(res.status).toBe(404);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("hides the user's own row, matching on both the id and the user", async () => {
    vi.mocked(pool.query).mockResolvedValue(
      mockQueryResult({ rows: [{ id: SUGGESTION_ID }], rowCount: 1 }) as never,
    );

    const res = await request(buildApp()).post(`/api/list-suggestions/${SUGGESTION_ID}/hide`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const [sql, params] = vi.mocked(pool.query).mock.calls[0] ?? [];
    expect(params).toEqual([SUGGESTION_ID, USER]);
    // a mock cannot tell another user's row apart, so the condition itself is checked
    expect(sql).toContain("user_id = $2");
  });

  it("404s a row that is not the user's, which the query matches as no row", async () => {
    vi.mocked(pool.query).mockResolvedValue(mockQueryResult({ rows: [], rowCount: 0 }) as never);

    const res = await request(buildApp()).post(`/api/list-suggestions/${SUGGESTION_ID}/hide`);

    expect(res.status).toBe(404);
  });
});

type Script = {
  // rows the claim update returns, none means the claim matched nothing
  claim?: Record<string, unknown> | null;
  // whether the row exists for this user when the claim matched nothing
  exists?: boolean;
  // throw this when a query containing the text runs
  failOn?: { text: string; error: Error };
};

function mockAcceptClient(script: Script) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const release = vi.fn();

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (script.failOn && sql.includes(script.failOn.text)) throw script.failOn.error;

    if (sql.includes("update list_suggestions")) {
      return script.claim
        ? mockQueryResult({ rows: [script.claim], rowCount: 1 })
        : mockQueryResult({ rows: [], rowCount: 0 });
    }
    if (sql.includes("select 1 from list_suggestions")) {
      return mockQueryResult({ rows: [], rowCount: script.exists ? 1 : 0 });
    }
    if (sql.includes("insert into lists")) {
      return mockQueryResult({ rows: [{ id: NEW_LIST_ID }], rowCount: 1 });
    }
    return mockQueryResult();
  });

  mockedConnect(vi.mocked(pool.connect)).mockResolvedValue(asPoolClient({ query, release }));

  const starts = (text: string) => calls.filter((c) => c.sql.includes(text));
  return {
    calls,
    release,
    sent: (text: string) => starts(text).length > 0,
    first: (text: string) => starts(text)[0],
    statements: () => calls.map((c) => c.sql.trim().split(/\s/)[0]),
  };
}

const NEW_CLAIM = {
  kind: "new",
  name: "Space",
  target_list_id: null,
  channel_ids: ["ch1", "ch2", "ch3"],
};
const EXTEND_CLAIM = {
  kind: "extend",
  name: null,
  target_list_id: LIST_ID,
  channel_ids: ["ch1", "ch4"],
};

function accept() {
  return request(buildApp()).post(`/api/list-suggestions/${SUGGESTION_ID}/accept`);
}

describe("POST /api/list-suggestions/:id/accept", () => {
  it("404s a malformed id without opening a transaction", async () => {
    const res = await request(buildApp()).post("/api/list-suggestions/not-a-uuid/accept");

    expect(res.status).toBe(404);
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("claims the row for this user and only while it is pending", async () => {
    const client = mockAcceptClient({ claim: NEW_CLAIM });

    await accept();

    const claim = client.first("update list_suggestions");
    expect(claim?.params).toEqual([SUGGESTION_ID, USER]);
    // the atomic claim is what stops a double click, and the user condition is what
    // keeps it to the owner, a mock cannot show either so the text is checked
    expect(claim?.sql).toContain("status = 'pending'");
    expect(claim?.sql).toContain("user_id = $2");
  });

  it("404s a row that is not the user's and changes nothing", async () => {
    const client = mockAcceptClient({ claim: null, exists: false });

    const res = await accept();

    expect(res.status).toBe(404);
    expect(client.sent("insert into")).toBe(false);
    expect(client.statements()).toContain("ROLLBACK");
    expect(client.statements()).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("answers a second click on an accepted row with 409 and changes nothing", async () => {
    const client = mockAcceptClient({ claim: null, exists: true });

    const res = await accept();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SUGGESTION_STALE");
    expect(client.sent("insert into")).toBe(false);
    expect(client.statements()).not.toContain("COMMIT");
  });

  it("is stale when the rules no longer pass, and undoes the claim", async () => {
    // a list called Space exists now
    vi.mocked(context.loadUserLists).mockResolvedValue([
      { id: LIST_ID, name: "space", channelIds: [] },
    ]);
    const client = mockAcceptClient({ claim: NEW_CLAIM });

    const res = await accept();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SUGGESTION_STALE");
    expect(client.sent("insert into")).toBe(false);
    expect(client.statements()).toContain("ROLLBACK");
    expect(client.statements()).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("is stale when every channel of an extension is already in the list", async () => {
    vi.mocked(context.loadUserLists).mockResolvedValue([
      { id: LIST_ID, name: "Cooking", channelIds: ["ch1", "ch4"] },
    ]);
    const client = mockAcceptClient({ claim: EXTEND_CLAIM });

    const res = await accept();

    expect(res.status).toBe(409);
    expect(client.sent("insert into")).toBe(false);
  });

  it("creates a list and its channels for a new suggestion, in one transaction", async () => {
    const client = mockAcceptClient({ claim: NEW_CLAIM });

    const res = await accept();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      result: { kind: "new", listId: NEW_LIST_ID, listName: "Space", addedCount: 3 },
    });
    expect(client.first("insert into lists")?.params).toEqual([USER, "Space"]);
    expect(client.first("insert into list_channels")?.params).toEqual([
      NEW_LIST_ID,
      ["ch1", "ch2", "ch3"],
    ]);
    expect(client.statements().filter((s) => s === "BEGIN" || s === "COMMIT")).toEqual([
      "BEGIN",
      "COMMIT",
    ]);
    expect(client.statements()).not.toContain("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("only adds the missing channels to the existing list for an extension, no new list", async () => {
    const client = mockAcceptClient({ claim: EXTEND_CLAIM });

    const res = await accept();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      result: { kind: "extend", listId: LIST_ID, listName: "Cooking", addedCount: 1 },
    });
    expect(client.sent("insert into lists")).toBe(false);
    expect(client.first("update lists")?.params).toEqual([LIST_ID, USER]);
    expect(client.first("insert into list_channels")?.params).toEqual([LIST_ID, ["ch4"]]);
    expect(client.statements()).toContain("COMMIT");
  });

  it("is stale when a list with the name appears between the check and the insert", async () => {
    const duplicate = new DatabaseError("duplicate key", 1, "error");
    duplicate.code = "23505";
    const client = mockAcceptClient({
      claim: NEW_CLAIM,
      failOn: { text: "insert into lists", error: duplicate },
    });

    const res = await accept();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SUGGESTION_STALE");
    expect(client.statements()).toContain("ROLLBACK");
    expect(client.statements()).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("rolls back, releases and passes on any other database error", async () => {
    const client = mockAcceptClient({
      claim: NEW_CLAIM,
      failOn: { text: "insert into list_channels", error: new Error("boom") },
    });

    const res = await accept();

    expect(res.status).toBe(500);
    expect(client.statements()).toContain("ROLLBACK");
    expect(client.statements()).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("is stale when the target list is deleted between the check and the insert", async () => {
    const missingList = new DatabaseError("foreign key violation", 1, "error");
    missingList.code = "23503";
    const client = mockAcceptClient({
      claim: EXTEND_CLAIM,
      failOn: { text: "insert into list_channels", error: missingList },
    });

    const res = await accept();

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SUGGESTION_STALE");
    expect(client.statements()).toContain("ROLLBACK");
    expect(client.statements()).not.toContain("COMMIT");
  });

  // a handler that holds a connection and then asks the pool for more starves the
  // pool when accepts overlap, so everything read through the pool comes first
  it("reads the lists and channels before it takes a connection", async () => {
    mockAcceptClient({ claim: NEW_CLAIM });

    await accept();

    const connectedAt = vi.mocked(pool.connect).mock.invocationCallOrder[0] ?? 0;
    expect(vi.mocked(context.loadUserLists).mock.invocationCallOrder[0]).toBeLessThan(connectedAt);
    expect(vi.mocked(context.loadSubscribedChannels).mock.invocationCallOrder[0]).toBeLessThan(
      connectedAt,
    );
  });
});

describe("origin check", () => {
  const FOREIGN = "https://evil.example.test";
  const OWN = "https://app.example.test";

  it.each([
    ["/api/list-suggestions/generate"],
    [`/api/list-suggestions/${SUGGESTION_ID}/hide`],
    [`/api/list-suggestions/${SUGGESTION_ID}/accept`],
  ])("rejects a POST to %s from another origin before anything runs", async (url) => {
    const res = await request(buildApp()).post(url).set("Origin", FOREIGN);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("FORBIDDEN_ORIGIN");
    expect(generate.generateSuggestions).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("lets a POST from the app's own origin through", async () => {
    const res = await request(buildApp()).post("/api/list-suggestions/generate").set("Origin", OWN);

    expect(res.status).toBe(200);
    expect(generate.generateSuggestions).toHaveBeenCalledTimes(1);
  });

  it("does not hold a trailing slash in the configured origin against the app", async () => {
    mockEnv.CLIENT_ORIGIN = `${OWN}/`;

    const res = await request(buildApp()).post("/api/list-suggestions/generate").set("Origin", OWN);

    expect(res.status).toBe(200);
  });
});
