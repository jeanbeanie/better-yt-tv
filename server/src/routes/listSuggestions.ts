import express from "express";
import { DatabaseError } from "pg";
import { aiSuggestionsEnabled } from "../ai/openaiResponses.js";
import { requireAuth, type AuthedRequest } from "../auth/requireAuth.js";
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";
import { isValidUuid } from "../lib/uuid.js";
import { loadSuggestionRows } from "../suggestions/context.js";
import {
  AI_SUGGESTIONS_DAILY_LIMIT,
  GenerationError,
  countRecentGenerations,
  generateSuggestions,
  type GenerationErrorCode,
} from "../suggestions/generate.js";
import {
  listVisibleSuggestions,
  loadResolveContext,
  visibleSuggestions,
} from "../suggestions/read.js";
import { NEW_MIN_CHANNELS, resolveSuggestion } from "../suggestions/resolve.js";

export const listSuggestionsRouter = express.Router();

const GENERATION_ERRORS: Record<GenerationErrorCode, { status: number; message: string }> = {
  AI_DISABLED: { status: 503, message: "Suggestions are not available right now." },
  GENERATION_IN_PROGRESS: {
    status: 409,
    message: "Suggestions are already being made, give it a moment.",
  },
  DAILY_LIMIT: {
    status: 429,
    message: "You have used all of today's suggestion requests, try again later.",
  },
  NOT_ENOUGH_CHANNELS: {
    status: 422,
    message: `Subscribe to at least ${NEW_MIN_CHANNELS} channels to get suggestions.`,
  },
  GENERATION_FAILED: { status: 502, message: "Could not make suggestions this time, try again." },
};

const STALE = {
  code: "SUGGESTION_STALE",
  message: "This suggestion no longer applies.",
};

// a browser always sends Origin on a cross site POST, so a mismatch means another
// site is driving the signed in user. no Origin at all is not a browser, like curl
listSuggestionsRouter.use((req, res, next) => {
  const isSafeMethod = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
  const origin = req.get("origin");

  if (!isSafeMethod && origin !== undefined && origin !== new URL(env.CLIENT_ORIGIN).origin) {
    return res.status(403).json({
      code: "FORBIDDEN_ORIGIN",
      message: "This request did not come from the app.",
    });
  }

  next();
});

// GET /api/list-suggestions
// the saved suggestions that still apply, plus what the client needs to
// know about generating. no key answers without touching the database
listSuggestionsRouter.get("/", requireAuth, async (req, res, next) => {
  try {
    const userId = (req as AuthedRequest).userId;

    if (!aiSuggestionsEnabled()) {
      return res.json({ enabled: false, canGenerate: false, capReached: false, suggestions: [] });
    }

    const [ctx, rows, recentCount] = await Promise.all([
      loadResolveContext(userId),
      loadSuggestionRows(userId),
      countRecentGenerations(userId),
    ]);

    return res.json({
      enabled: true,
      canGenerate: ctx.channels.size >= NEW_MIN_CHANNELS,
      capReached: recentCount >= AI_SUGGESTIONS_DAILY_LIMIT,
      suggestions: visibleSuggestions(rows, ctx),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/list-suggestions/generate
// asks the model for a fresh batch and replaces the saved one
listSuggestionsRouter.post("/generate", requireAuth, async (req, res, next) => {
  try {
    const userId = (req as AuthedRequest).userId;

    await generateSuggestions(userId);

    return res.json({ suggestions: await listVisibleSuggestions(userId) });
  } catch (err) {
    if (err instanceof GenerationError) {
      const { status, message } = GENERATION_ERRORS[err.code];
      return res.status(status).json({ code: err.code, message });
    }
    next(err);
  }
});

// POST /api/list-suggestions/:id/hide
listSuggestionsRouter.post("/:id/hide", requireAuth, async (req, res, next) => {
  try {
    const userId = (req as AuthedRequest).userId;
    const { id } = req.params;

    // checked after requireAuth, not before: the id column is a uuid and an
    // invalid value would otherwise throw a raw Postgres error (22P02)
    if (typeof id !== "string" || !isValidUuid(id)) {
      return res.status(404).json({ error: "Suggestion not found" });
    }

    const result = await pool.query(
      `update list_suggestions set status = 'hidden' where id = $1 and user_id = $2 returning id`,
      [id, userId],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Suggestion not found" });
    }

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/list-suggestions/:id/accept
// turns a suggestion into a real list, or adds its channels to an existing
// one, in a single transaction. only the id comes from the client
listSuggestionsRouter.post("/:id/accept", requireAuth, async (req, res, next) => {
  const userId = (req as AuthedRequest).userId;
  const { id } = req.params;

  if (typeof id !== "string" || !isValidUuid(id)) {
    return res.status(404).json({ error: "Suggestion not found" });
  }

  // read before a connection is taken, holding one while asking the pool for more
  // can starve it when accepts overlap
  const ctx = await loadResolveContext(userId);

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // the claim is atomic, a double click matches no row the second time
    const claim = await client.query(
      `
      update list_suggestions
      set status = 'accepted'
      where id = $1 and user_id = $2 and status = 'pending'
      returning kind, name, target_list_id, channel_ids
      `,
      [id, userId],
    );

    if (claim.rowCount === 0) {
      const exists = await client.query(
        `select 1 from list_suggestions where id = $1 and user_id = $2`,
        [id, userId],
      );
      await client.query("ROLLBACK");

      if (exists.rowCount === 0) {
        return res.status(404).json({ error: "Suggestion not found" });
      }
      return res.status(409).json(STALE);
    }

    const row = claim.rows[0];
    const resolved = resolveSuggestion(
      {
        kind: row.kind,
        name: row.name ?? null,
        targetListId: row.target_list_id ?? null,
        channelIds: row.channel_ids ?? [],
      },
      ctx,
    );

    // hidden by the rules today, nothing changes and the claim is undone
    if (!resolved) {
      await client.query("ROLLBACK");
      return res.status(409).json(STALE);
    }

    const channelIds = resolved.channels.map((channel) => channel.channelId);
    let listId: string;

    if (resolved.kind === "new") {
      const created = await client.query(
        `insert into lists (user_id, name) values ($1, $2) returning id`,
        [userId, resolved.name],
      );
      listId = created.rows[0].id as string;
    } else {
      listId = resolved.targetListId as string;
      await client.query(`update lists set updated_at = now() where id = $1 and user_id = $2`, [
        listId,
        userId,
      ]);
    }

    await client.query(
      `
      insert into list_channels (list_id, channel_id)
      select $1, unnest($2::text[])
      on conflict do nothing
      `,
      [listId, channelIds],
    );

    await client.query("COMMIT");

    return res.json({
      result: {
        kind: resolved.kind,
        listId,
        listName: resolved.name,
        addedCount: channelIds.length,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    // 23505: a list with this name appeared after the rules ran
    // 23503: the target list was deleted after the rules ran
    if (err instanceof DatabaseError && (err.code === "23505" || err.code === "23503")) {
      return res.status(409).json(STALE);
    }
    return next(err);
  } finally {
    client.release();
  }
});
