// server/src/suggestions/resolve.ts
// pure rules shared by generate, read and accept, no database in here

export const SUGGESTION_SLOTS = 3;
export const NEW_MIN_CHANNELS = 3;
export const NEW_MAX_CHANNELS = 15;
export const EXTEND_MIN_CHANNELS = 1;
export const EXTEND_MAX_CHANNELS = 10;
// same cap as MAX_NAME_LENGTH in routes/lists.ts
export const MAX_LIST_NAME_LENGTH = 100;

export type SubscribedChannel = { channelId: string; title: string; thumbUrl: string | null };
export type UserList = { id: string; name: string; channelIds: string[] };
export type SuggestionKind = "new" | "extend";

// what a stored or generated suggestion needs for the rules
export type SuggestionDraft = {
  kind: SuggestionKind;
  name: string | null;
  targetListId: string | null;
  channelIds: string[];
};

export type ResolveContext = {
  channels: Map<string, SubscribedChannel>;
  lists: UserList[];
};

export type ResolvedSuggestion = {
  kind: SuggestionKind;
  name: string;
  targetListId: string | null;
  channels: SubscribedChannel[];
};

// control characters and whitespace runs become one space
export function sanitizeListName(raw: string): string {
  return raw
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LIST_NAME_LENGTH)
    .trim();
}

// distinct and still subscribed, in the order given
function distinctSubscribed(
  channelIds: string[],
  channels: Map<string, SubscribedChannel>,
): SubscribedChannel[] {
  const seen = new Set<string>();
  const result: SubscribedChannel[] = [];
  for (const id of channelIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const channel = channels.get(id);
    if (channel) result.push(channel);
  }
  return result;
}

// null means the suggestion is hidden
export function resolveSuggestion(
  draft: SuggestionDraft,
  ctx: ResolveContext,
): ResolvedSuggestion | null {
  if (draft.kind === "new") {
    const name = sanitizeListName(draft.name ?? "");
    if (name === "") return null;

    // the database constraint is case sensitive, we hide on any case so it never looks like a duplicate
    const lowerName = name.toLowerCase();
    if (ctx.lists.some((list) => list.name.toLowerCase() === lowerName)) return null;

    const channels = distinctSubscribed(draft.channelIds, ctx.channels).slice(0, NEW_MAX_CHANNELS);
    if (channels.length < NEW_MIN_CHANNELS) return null;

    return { kind: "new", name, targetListId: null, channels };
  }

  const target = ctx.lists.find((list) => list.id === draft.targetListId);
  if (!target) return null;

  const members = new Set(target.channelIds);
  const channels = distinctSubscribed(draft.channelIds, ctx.channels)
    .filter((channel) => !members.has(channel.channelId))
    .slice(0, EXTEND_MAX_CHANNELS);
  if (channels.length < EXTEND_MIN_CHANNELS) return null;

  return { kind: "extend", name: target.name, targetListId: target.id, channels };
}

// what generate stores, already filtered and cut so it passes the rules today
export function selectSuggestionsToStore(
  drafts: SuggestionDraft[],
  ctx: ResolveContext,
): SuggestionDraft[] {
  const kept: SuggestionDraft[] = [];
  const newNames = new Set<string>();

  for (const draft of drafts) {
    if (kept.length >= SUGGESTION_SLOTS) break;

    const resolved = resolveSuggestion(draft, ctx);
    if (!resolved) continue;

    if (resolved.kind === "new") {
      const lowerName = resolved.name.toLowerCase();
      if (newNames.has(lowerName)) continue;
      newNames.add(lowerName);
    }

    kept.push({
      kind: resolved.kind,
      name: resolved.kind === "new" ? resolved.name : null,
      targetListId: resolved.targetListId,
      channelIds: resolved.channels.map((channel) => channel.channelId),
    });
  }

  return kept;
}
