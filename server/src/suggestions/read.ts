// server/src/suggestions/read.ts
import {
  loadSubscribedChannels,
  loadSuggestionRows,
  loadUserLists,
  type StoredSuggestionRow,
} from "./context.js";
import {
  resolveSuggestion,
  type ResolveContext,
  type SubscribedChannel,
  type SuggestionKind,
} from "./resolve.js";

// one card in a response, the client never sends channel ids back
export type SuggestionView = {
  id: string;
  kind: SuggestionKind;
  name: string;
  targetListId: string | null;
  channels: SubscribedChannel[];
};

export async function loadResolveContext(userId: string): Promise<ResolveContext> {
  const [channels, lists] = await Promise.all([
    loadSubscribedChannels(userId),
    loadUserLists(userId),
  ]);
  return {
    channels: new Map(channels.map((channel) => [channel.channelId, channel])),
    lists,
  };
}

// pending rows that still pass the rules today, in slot order
export function visibleSuggestions(
  rows: StoredSuggestionRow[],
  ctx: ResolveContext,
): SuggestionView[] {
  const views: SuggestionView[] = [];

  for (const row of rows) {
    if (row.status !== "pending") continue;

    const resolved = resolveSuggestion(row, ctx);
    if (!resolved) continue;

    views.push({
      id: row.id,
      kind: resolved.kind,
      name: resolved.name,
      targetListId: resolved.targetListId,
      channels: resolved.channels,
    });
  }

  return views;
}

export async function listVisibleSuggestions(userId: string): Promise<SuggestionView[]> {
  const [ctx, rows] = await Promise.all([loadResolveContext(userId), loadSuggestionRows(userId)]);
  return visibleSuggestions(rows, ctx);
}
