// server/src/suggestions/context.ts
import { pool } from "../db/pool.js";
import { RECENT_TITLES_PER_CHANNEL } from "./prompt.js";
import type { SubscribedChannel, SuggestionKind, UserList } from "./resolve.js";

export async function loadSubscribedChannels(userId: string): Promise<SubscribedChannel[]> {
  const result = await pool.query(
    `
    select channel_id, channel_title, channel_thumb_url
    from user_subscriptions
    where user_id = $1
    order by channel_title, channel_id
    `,
    [userId],
  );

  return result.rows.map((row) => ({
    channelId: row.channel_id as string,
    title: row.channel_title as string,
    thumbUrl: (row.channel_thumb_url as string | null) ?? null,
  }));
}

export type RecentVideos = { titles: string[]; newestAt: number | null };

// newest cached titles per subscribed channel, upcoming streams are not videos yet
export async function loadRecentVideos(userId: string): Promise<Map<string, RecentVideos>> {
  const result = await pool.query(
    `
    select channel_id, title, published_at
    from (
      select
        v.channel_id,
        v.title,
        v.published_at,
        row_number() over (partition by v.channel_id order by v.published_at desc) as rn
      from videos_cache v
      join user_subscriptions us on us.channel_id = v.channel_id and us.user_id = $1
      where coalesce(v.live_broadcast_content, 'none') <> 'upcoming'
    ) t
    where rn <= $2
    order by channel_id, rn
    `,
    [userId, RECENT_TITLES_PER_CHANNEL],
  );

  const byChannel = new Map<string, RecentVideos>();
  for (const row of result.rows) {
    const channelId = row.channel_id as string;
    let entry = byChannel.get(channelId);
    if (!entry) {
      // rows come newest first, so the first one holds the newest time
      const time = new Date(row.published_at as string | Date).getTime();
      entry = { titles: [], newestAt: Number.isNaN(time) ? null : time };
      byChannel.set(channelId, entry);
    }
    entry.titles.push(row.title as string);
  }
  return byChannel;
}

export async function loadUserLists(userId: string): Promise<UserList[]> {
  // left join on purpose, a list with no channels still loads
  const result = await pool.query(
    `
    select
      l.id,
      l.name,
      coalesce(array_agg(lc.channel_id) filter (where lc.channel_id is not null), '{}') as channel_ids
    from lists l
    left join list_channels lc on lc.list_id = l.id
    where l.user_id = $1
    group by l.id, l.name, l.created_at
    order by l.created_at, l.id
    `,
    [userId],
  );

  return result.rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    channelIds: (row.channel_ids as string[] | null) ?? [],
  }));
}

export type StoredSuggestionRow = {
  id: string;
  slot: number;
  kind: SuggestionKind;
  name: string | null;
  targetListId: string | null;
  channelIds: string[];
  status: "pending" | "hidden" | "accepted";
};

// no status filter on purpose, the previous batch in the prompt includes hidden and accepted rows
export async function loadSuggestionRows(userId: string): Promise<StoredSuggestionRow[]> {
  const result = await pool.query(
    `
    select id, slot, kind, name, target_list_id, channel_ids, status
    from list_suggestions
    where user_id = $1
    order by slot
    `,
    [userId],
  );

  return result.rows.map((row) => ({
    id: row.id as string,
    slot: row.slot as number,
    kind: row.kind as SuggestionKind,
    name: (row.name as string | null) ?? null,
    targetListId: (row.target_list_id as string | null) ?? null,
    channelIds: (row.channel_ids as string[] | null) ?? [],
    status: row.status as StoredSuggestionRow["status"],
  }));
}
