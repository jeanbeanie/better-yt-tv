// server/src/suggestions/generate.ts
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";
import {
  aiSuggestionsEnabled,
  callOpenAiJson,
  type OpenAiJsonResult,
} from "../ai/openaiResponses.js";
import {
  loadRecentVideos,
  loadSubscribedChannels,
  loadSuggestionRows,
  loadUserLists,
} from "./context.js";
import {
  SUGGESTION_SCHEMA,
  SUGGESTION_SCHEMA_NAME,
  buildPrompt,
  parseModelOutput,
} from "./prompt.js";
import { NEW_MIN_CHANNELS, selectSuggestionsToStore, type SuggestionDraft } from "./resolve.js";

// generations per user in any rolling 24 hours, failed ones count (grill Q5)
export const AI_SUGGESTIONS_DAILY_LIMIT = 10;

const USAGE_ACTION = "suggest_lists";

export type GenerationErrorCode =
  | "AI_DISABLED"
  | "GENERATION_IN_PROGRESS"
  | "DAILY_LIMIT"
  | "NOT_ENOUGH_CHANNELS"
  | "GENERATION_FAILED";

export class GenerationError extends Error {
  code: GenerationErrorCode;

  constructor(code: GenerationErrorCode) {
    super(code);
    this.name = "GenerationError";
    this.code = code;
  }
}

// one generation per user at a time, in memory is enough while there is one server process
const inFlight = new Set<string>();

export async function countRecentGenerations(userId: string): Promise<number> {
  const result = await pool.query(
    `
    select count(*)::int as count
    from ai_usage_log
    where user_id = $1
      and action = $2
      and called_at > now() - interval '24 hours'
    `,
    [userId, USAGE_ACTION],
  );
  return (result.rows[0]?.count as number | undefined) ?? 0;
}

// fails open so a logging error never hides a real result
async function recordUsage(
  userId: string,
  status: "ok" | "failed",
  tokens: { inputTokens: number | null; outputTokens: number | null },
): Promise<void> {
  try {
    await pool.query(
      `
      insert into ai_usage_log (user_id, action, status, model, input_tokens, output_tokens)
      values ($1, $2, $3, $4, $5, $6)
      `,
      [userId, USAGE_ACTION, status, env.OPENAI_MODEL, tokens.inputTokens, tokens.outputTokens],
    );
  } catch (err) {
    console.error("Failed to record AI usage:", err);
  }
}

const NO_TOKENS = { inputTokens: null, outputTokens: null };

// one short transaction, the model call is long finished by now
async function replaceSuggestions(userId: string, drafts: SuggestionDraft[]): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(`delete from list_suggestions where user_id = $1`, [userId]);

    for (const [index, draft] of drafts.entries()) {
      await client.query(
        `
        insert into list_suggestions (user_id, slot, kind, name, target_list_id, channel_ids)
        values ($1, $2, $3, $4, $5, $6)
        `,
        [userId, index + 1, draft.kind, draft.name, draft.targetListId, draft.channelIds],
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// the whole pipeline for one user: cap, load, prompt, model call, log, store
async function generateSuggestions(userId: string): Promise<void> {
  if ((await countRecentGenerations(userId)) >= AI_SUGGESTIONS_DAILY_LIMIT) {
    throw new GenerationError("DAILY_LIMIT");
  }

  const [channels, recentVideos, lists, previousRows] = await Promise.all([
    loadSubscribedChannels(userId),
    loadRecentVideos(userId),
    loadUserLists(userId),
    loadSuggestionRows(userId),
  ]);

  if (channels.length < NEW_MIN_CHANNELS) throw new GenerationError("NOT_ENOUGH_CHANNELS");

  const prompt = buildPrompt({
    channels: channels.map((channel) => ({
      channelId: channel.channelId,
      title: channel.title,
      videoTitles: recentVideos.get(channel.channelId)?.titles ?? [],
      newestVideoAt: recentVideos.get(channel.channelId)?.newestAt ?? null,
    })),
    lists,
    previous: previousRows,
  });

  let result: OpenAiJsonResult;
  try {
    result = await callOpenAiJson({
      system: prompt.system,
      user: prompt.user,
      schemaName: SUGGESTION_SCHEMA_NAME,
      schema: SUGGESTION_SCHEMA,
    });
  } catch (err) {
    console.error("Suggestion generation failed:", err);
    await recordUsage(userId, "failed", NO_TOKENS);
    throw new GenerationError("GENERATION_FAILED");
  }

  const tokens = { inputTokens: result.inputTokens, outputTokens: result.outputTokens };

  // the call is billed by now, so every outcome from here writes its log row
  let toStore: SuggestionDraft[] = [];
  try {
    const drafts = parseModelOutput(result.text, prompt.refs);
    toStore = selectSuggestionsToStore(drafts, {
      channels: new Map(channels.map((channel) => [channel.channelId, channel])),
      lists,
    });
  } catch (err) {
    console.error("Suggestion output was unusable:", err);
  }

  if (toStore.length === 0) {
    await recordUsage(userId, "failed", tokens);
    throw new GenerationError("GENERATION_FAILED");
  }

  await recordUsage(userId, "ok", tokens);
  await replaceSuggestions(userId, toStore);
}

// the entry point, refuses when the feature is off or this user already has one running
export async function requestGeneration(userId: string): Promise<void> {
  if (!aiSuggestionsEnabled()) throw new GenerationError("AI_DISABLED");

  // checked and set with no await in between, so two requests cannot both get in
  if (inFlight.has(userId)) throw new GenerationError("GENERATION_IN_PROGRESS");
  inFlight.add(userId);

  try {
    await generateSuggestions(userId);
  } finally {
    inFlight.delete(userId);
  }
}
