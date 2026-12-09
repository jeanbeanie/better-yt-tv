import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  applyRoundRobin,
  createDemoStore,
  getDemoStore,
  resetDemoStore,
  type ChannelPatch,
  type DemoStore,
  type SaveListResult,
} from "./store";
import {
  DEMO_CHANNEL_IDS,
  DEMO_CHANNELS,
  DEMO_LISTS,
  DEMO_VIDEOS,
  type DemoList,
  type DemoVideo,
} from "./fixtures";
import type { Channel, FeedItem, ListDetail } from "../api";
import { FEED_PAGE_SIZE } from "../feedPageSize";

const NOW = new Date("2026-11-11T12:00:00Z");
const ALL = { offset: 0, limit: 200 };

// one-video fixture helper, hoursAgo 1 keeps published_at easy to reason about
function video(overrides: Partial<DemoVideo> = {}): DemoVideo {
  return {
    videoId: "v1",
    channelId: DEMO_CHANNEL_IDS.blender,
    title: "Video",
    hoursAgo: 1,
    thumbUrl: "https://example.test/v1.jpg",
    durationSeconds: null,
    ...overrides,
  };
}

function feedIds(store: DemoStore): string[] {
  return store.getAllFeed(ALL).items.map((i) => i.video_id);
}

// shorts are measured at 60 seconds or less, unknown durations stay visible
const VISIBLE_VIDEO_COUNT = DEMO_VIDEOS.filter(
  (v) => v.durationSeconds === null || v.durationSeconds > 60,
).length;

beforeEach(() => {
  resetDemoStore();
});

describe("applyRoundRobin", () => {
  type Row = { channel_id: string; video_id: string };

  it("spreads out a busy channel's videos instead of leaving them consecutive", () => {
    // already sorted published_at desc, same order the real query returns
    const rows: Row[] = [
      { channel_id: "A", video_id: "a3" },
      { channel_id: "A", video_id: "a2" },
      { channel_id: "B", video_id: "b1" },
      { channel_id: "A", video_id: "a1" },
      { channel_id: "C", video_id: "c1" },
    ];

    const result = applyRoundRobin(rows);

    expect(result.map((r) => r.video_id)).toEqual(["a3", "b1", "c1", "a2", "a1"]);
  });

  it("keeps every row, only reorders", () => {
    const rows: Row[] = [
      { channel_id: "A", video_id: "a1" },
      { channel_id: "B", video_id: "b1" },
      { channel_id: "A", video_id: "a2" },
    ];

    const result = applyRoundRobin(rows);

    expect(result).toHaveLength(rows.length);
    expect(result.map((r) => r.video_id).sort()).toEqual(["a1", "a2", "b1"]);
  });

  it("handles a single channel by leaving its order unchanged", () => {
    const rows: Row[] = [
      { channel_id: "A", video_id: "a3" },
      { channel_id: "A", video_id: "a2" },
      { channel_id: "A", video_id: "a1" },
    ];

    const result = applyRoundRobin(rows);

    expect(result.map((r) => r.video_id)).toEqual(["a3", "a2", "a1"]);
  });

  it("handles an empty array", () => {
    expect(applyRoundRobin([])).toEqual([]);
  });

  it("preserves extra fields on each row untouched", () => {
    const rows = [
      { channel_id: "A", video_id: "a1", title: "First" },
      { channel_id: "B", video_id: "b1", title: "Second" },
    ];

    const result = applyRoundRobin(rows);

    expect(result).toEqual(rows);
  });
});

describe("demo store feed filter", () => {
  it("keeps a video with unknown duration", () => {
    const store = createDemoStore(NOW, { videos: [video({ durationSeconds: null })] });

    expect(feedIds(store)).toEqual(["v1"]);
  });

  it("hides exactly 60 seconds when excludedShorts is on", () => {
    const store = createDemoStore(NOW, { videos: [video({ durationSeconds: 60 })] });

    expect(feedIds(store)).toEqual([]);
  });

  it("keeps 61 seconds when excludedShorts is on", () => {
    const store = createDemoStore(NOW, { videos: [video({ durationSeconds: 61 })] });

    expect(feedIds(store)).toEqual(["v1"]);
  });

  it("keeps a 60 second video when the channel's excludedShorts is off", () => {
    const channels = DEMO_CHANNELS.map((c) =>
      c.channelId === DEMO_CHANNEL_IDS.blender ? { ...c, excludedShorts: false } : c,
    );
    const store = createDemoStore(NOW, {
      channels,
      videos: [video({ durationSeconds: 60 })],
    });

    expect(feedIds(store)).toEqual(["v1"]);
  });

  it("hides every video of a channel with enabledAll off", () => {
    const channels = DEMO_CHANNELS.map((c) =>
      c.channelId === DEMO_CHANNEL_IDS.blender ? { ...c, enabledAll: false } : c,
    );
    const store = createDemoStore(NOW, {
      channels,
      videos: [
        video({ videoId: "v1" }),
        video({ videoId: "v2", channelId: DEMO_CHANNEL_IDS.nasa }),
      ],
    });

    expect(feedIds(store)).toEqual(["v2"]);
  });

  it("hides a video whose channel is not in the store", () => {
    const store = createDemoStore(NOW, {
      videos: [video({ channelId: "demo-missing" })],
    });

    expect(feedIds(store)).toEqual([]);
  });
});

describe("demo store feed shape", () => {
  it("resolves published_at against the injected now", () => {
    const store = createDemoStore(NOW);
    const item = store.getAllFeed(ALL).items.find((i) => i.video_id === "pvUy69I_Xuk");

    // hoursAgo 2 on the fixture
    expect(item).toEqual<FeedItem>({
      video_id: "pvUy69I_Xuk",
      channel_id: DEMO_CHANNEL_IDS.blender,
      channel_title: "Blender",
      title: "What's New in Blender 5.3! Official Overview",
      published_at: "2026-11-11T10:00:00.000Z",
      thumb_url: "https://i.ytimg.com/vi/pvUy69I_Xuk/mqdefault.jpg",
      watched_at: null,
      is_watched: false,
    });
  });

  it("orders the first page round robin with the most recent channel first", () => {
    const { items } = createDemoStore(NOW).getAllFeed({ offset: 0, limit: 11 });

    expect(items).toHaveLength(11);
    expect(new Set(items.map((i) => i.channel_id)).size).toBe(11);
    expect(items[0].channel_id).toBe(DEMO_CHANNEL_IDS.blender);
  });
});

describe("demo store pagination", () => {
  it("pages the default fixtures at 50 with hasMore set", () => {
    const store = createDemoStore(NOW);

    const first = store.getAllFeed({ offset: 0, limit: FEED_PAGE_SIZE });
    const second = store.getAllFeed({ offset: FEED_PAGE_SIZE, limit: FEED_PAGE_SIZE });

    expect(first.items).toHaveLength(FEED_PAGE_SIZE);
    expect(first.hasMore).toBe(true);
    // 3 fixture videos are 45 or 46 seconds and hidden by the Shorts setting
    expect(second.items).toHaveLength(VISIBLE_VIDEO_COUNT - FEED_PAGE_SIZE);
    expect(second.hasMore).toBe(false);
    const ids = [...first.items, ...second.items].map((i) => i.video_id);
    expect(new Set(ids).size).toBe(VISIBLE_VIDEO_COUNT);
  });

  it("returns an empty page with hasMore false past the end", () => {
    const store = createDemoStore(NOW);

    expect(store.getAllFeed({ offset: 500, limit: 50 })).toEqual({ items: [], hasMore: false });
  });
});

describe("demo store watched state", () => {
  it("setWatched sets is_watched and watched_at to the store's now", () => {
    const store = createDemoStore(NOW);

    store.setWatched("pvUy69I_Xuk");
    const item = store.getAllFeed(ALL).items.find((i) => i.video_id === "pvUy69I_Xuk");

    expect(item?.is_watched).toBe(true);
    expect(item?.watched_at).toBe(NOW.toISOString());
  });

  it("setUnwatched nulls watched_at and keeps the video in the feed", () => {
    const store = createDemoStore(NOW);
    const before = feedIds(store);

    store.setWatched("pvUy69I_Xuk");
    store.setUnwatched("pvUy69I_Xuk");
    const item = store.getAllFeed(ALL).items.find((i) => i.video_id === "pvUy69I_Xuk");

    expect(item?.is_watched).toBe(false);
    expect(item?.watched_at).toBeNull();
    expect(feedIds(store)).toEqual(before);
  });

  it("accepts an unknown video id without changing the feed", () => {
    const store = createDemoStore(NOW);
    const before = store.getAllFeed(ALL);

    expect(() => store.setWatched("not-a-fixture")).not.toThrow();
    expect(() => store.setUnwatched("never-watched")).not.toThrow();

    expect(store.getAllFeed(ALL)).toEqual(before);
  });
});

describe("demo store isolation", () => {
  it("does not share watched state between stores", () => {
    const a = createDemoStore(NOW);
    const b = createDemoStore(NOW);

    a.setWatched("pvUy69I_Xuk");
    const item = b.getAllFeed(ALL).items.find((i) => i.video_id === "pvUy69I_Xuk");

    expect(item?.is_watched).toBe(false);
  });

  it("copies channel overrides so later input mutation does not reach the store", () => {
    const channels = DEMO_CHANNELS.map((c) => ({ ...c }));
    const store = createDemoStore(NOW, { channels });
    const before = feedIds(store);

    channels.forEach((c) => {
      c.enabledAll = false;
    });

    expect(feedIds(store)).toEqual(before);
  });

  it("leaves DEMO_CHANNELS untouched by store use", () => {
    const snapshot = structuredClone(DEMO_CHANNELS);
    const store = createDemoStore(NOW);

    store.setWatched("pvUy69I_Xuk");
    store.setUnwatched("pvUy69I_Xuk");
    store.getAllFeed(ALL);

    expect(DEMO_CHANNELS).toEqual(snapshot);
  });

  it("resetDemoStore makes getDemoStore build fresh initial data", () => {
    const first = getDemoStore();
    first.setWatched("pvUy69I_Xuk");

    resetDemoStore();
    const second = getDemoStore();

    expect(second).not.toBe(first);
    const item = second.getAllFeed(ALL).items.find((i) => i.video_id === "pvUy69I_Xuk");
    expect(item?.is_watched).toBe(false);
  });
});

describe("demo store channels", () => {
  // same en-US collation as the store
  const SERVER_ORDER = DEMO_CHANNELS.map((c) => c.title).sort(new Intl.Collator("en-US").compare);

  it("returns the fixture channels in the server's title order", () => {
    const channels = createDemoStore(NOW).getChannels();

    expect(channels).toHaveLength(DEMO_CHANNELS.length);
    expect(channels.map((c) => c.title)).toEqual(SERVER_ORDER);
    expect(channels[0]).toEqual({
      channelId: DEMO_CHANNEL_IDS.threeBlueOneBrown,
      title: "3Blue1Brown",
      thumbUrl: DEMO_CHANNELS.find((c) => c.channelId === DEMO_CHANNEL_IDS.threeBlueOneBrown)
        ?.thumbUrl,
      enabledAll: true,
      enabledLive: true,
      excludedShorts: true,
    });
  });

  it("returns copies, so mutating returned rows leaves the store and feed unchanged", () => {
    const store = createDemoStore(NOW);
    const returned = store.getChannels();
    returned.pop();
    returned[0].title = "Changed";
    returned[0].enabledAll = false;

    const again = store.getChannels();
    expect(again).toHaveLength(DEMO_CHANNELS.length);
    expect(again[0].title).toBe("3Blue1Brown");
    expect(again[0].enabledAll).toBe(true);
    expect(feedIds(store)).toContain("pvUy69I_Xuk");
  });

  it("keeps two stores separate, including from the override input", () => {
    const input = DEMO_CHANNELS.map((c) => ({ ...c }));
    const first = createDemoStore(NOW, { channels: input });
    const second = createDemoStore(NOW);

    input[1].title = "Mutated input";
    first.getChannels()[0].enabledLive = false;

    expect(first.getChannels().map((c) => c.title)).toContain("Blender");
    expect(first.getChannels().map((c) => c.title)).not.toContain("Mutated input");
    expect(second.getChannels().every((c) => c.enabledLive)).toBe(true);
  });

  it("leaves DEMO_CHANNELS unchanged after reads and mutations", () => {
    const snapshot = structuredClone(DEMO_CHANNELS);
    const store = createDemoStore(NOW);
    store.getChannels().forEach((c) => {
      c.title = "Changed";
      c.excludedShorts = false;
    });

    expect(DEMO_CHANNELS).toEqual(snapshot);
  });
});

describe("demo store channel updates", () => {
  const NASA_SHORTS = ["29ixFQIGZaY", "3Yqi3D4b2RQ", "FkgVB19I6xw"];

  it.each([
    ["enabledAll", { enabledAll: false }],
    ["enabledLive", { enabledLive: false }],
    ["excludedShorts", { excludedShorts: false }],
  ] as const)("applies %s alone and leaves the other flags", (field, patch) => {
    const store = createDemoStore(NOW);

    const row = store.updateChannel(DEMO_CHANNEL_IDS.blender, patch);

    expect(row).toMatchObject({ channelId: DEMO_CHANNEL_IDS.blender, [field]: false });
    const others = (["enabledAll", "enabledLive", "excludedShorts"] as const).filter(
      (key) => key !== field,
    );
    for (const key of others) expect(row?.[key]).toBe(true);
  });

  it("applies several boolean fields together", () => {
    const store = createDemoStore(NOW);

    const row = store.updateChannel(DEMO_CHANNEL_IDS.blender, {
      enabledAll: false,
      enabledLive: false,
      excludedShorts: false,
    });

    expect(row).toMatchObject({
      enabledAll: false,
      enabledLive: false,
      excludedShorts: false,
    });
    expect(store.getChannels().find((c) => c.channelId === DEMO_CHANNEL_IDS.blender)).toMatchObject(
      {
        enabledAll: false,
        enabledLive: false,
        excludedShorts: false,
      },
    );
  });

  it("ignores non-boolean values and keeps the boolean ones", () => {
    const store = createDemoStore(NOW);
    const junk = {
      enabledAll: "no",
      enabledLive: 0,
      excludedShorts: null,
    } as unknown as ChannelPatch;

    expect(store.updateChannel(DEMO_CHANNEL_IDS.blender, junk)).toMatchObject({
      enabledAll: true,
      enabledLive: true,
      excludedShorts: true,
    });

    const mixed = { enabledLive: false, excludedShorts: "no" } as unknown as ChannelPatch;
    expect(store.updateChannel(DEMO_CHANNEL_IDS.blender, mixed)).toMatchObject({
      enabledLive: false,
      excludedShorts: true,
    });
  });

  it("returns null for a channel that is not in the store", () => {
    const store = createDemoStore(NOW);

    expect(store.updateChannel("demo-missing", { enabledAll: false })).toBeNull();
  });

  it("stamps updatedAt from the store clock", () => {
    const store = createDemoStore(NOW);

    expect(store.updateChannel(DEMO_CHANNEL_IDS.blender, { enabledAll: false })?.updatedAt).toBe(
      NOW.toISOString(),
    );
  });

  it("returns a copy, so mutating it leaves the store unchanged", () => {
    const store = createDemoStore(NOW);
    const row = store.updateChannel(DEMO_CHANNEL_IDS.blender, { enabledAll: false });
    if (!row) throw new Error("expected a row");
    row.enabledAll = true;
    row.excludedShorts = false;

    const blender = store.getChannels().find((c) => c.channelId === DEMO_CHANNEL_IDS.blender);
    expect(blender).toMatchObject({ title: "Blender", enabledAll: false, excludedShorts: true });
  });

  it("keeps two stores separate", () => {
    const first = createDemoStore(NOW);
    const second = createDemoStore(NOW);

    first.updateChannel(DEMO_CHANNEL_IDS.blender, { enabledAll: false });

    expect(second.getChannels().every((c) => c.enabledAll)).toBe(true);
    expect(feedIds(second)).toContain("pvUy69I_Xuk");
  });

  it("leaves DEMO_CHANNELS unchanged after updates", () => {
    const snapshot = structuredClone(DEMO_CHANNELS);
    const store = createDemoStore(NOW);
    store.updateChannel(DEMO_CHANNEL_IDS.blender, { enabledAll: false, excludedShorts: false });
    store.updateChannel(DEMO_CHANNEL_IDS.nasa, { enabledLive: false });

    expect(DEMO_CHANNELS).toEqual(snapshot);
  });

  it("hides a channel's videos with enabledAll off and restores them when it is flipped back", () => {
    const store = createDemoStore(NOW);
    const blenderIds = DEMO_VIDEOS.filter((v) => v.channelId === DEMO_CHANNEL_IDS.blender).map(
      (v) => v.videoId,
    );
    const before = feedIds(store);
    expect(blenderIds.every((id) => before.includes(id))).toBe(true);

    store.updateChannel(DEMO_CHANNEL_IDS.blender, { enabledAll: false });
    const hidden = feedIds(store);
    expect(hidden).toHaveLength(before.length - blenderIds.length);
    expect(blenderIds.some((id) => hidden.includes(id))).toBe(false);

    store.updateChannel(DEMO_CHANNEL_IDS.blender, { enabledAll: true });
    expect(feedIds(store)).toEqual(before);
  });

  it("shows NASA's short clips in the feed once excludedShorts is off", () => {
    const store = createDemoStore(NOW);
    expect(feedIds(store)).toHaveLength(VISIBLE_VIDEO_COUNT);
    expect(NASA_SHORTS.some((id) => feedIds(store).includes(id))).toBe(false);

    store.updateChannel(DEMO_CHANNEL_IDS.nasa, { excludedShorts: false });

    const ids = feedIds(store);
    expect(ids).toHaveLength(DEMO_VIDEOS.length);
    for (const id of NASA_SHORTS) expect(ids).toContain(id);
  });

  it("reflects updates in getChannels", () => {
    const store = createDemoStore(NOW);

    store.updateChannel(DEMO_CHANNEL_IDS.nasa, { enabledAll: false, excludedShorts: false });

    expect(store.getChannels().find((c) => c.channelId === DEMO_CHANNEL_IDS.nasa)).toMatchObject({
      enabledAll: false,
      enabledLive: true,
      excludedShorts: false,
    });
  });
});

describe("demo store bulk updates", () => {
  const ALL_IDS = DEMO_CHANNELS.map((c) => c.channelId);

  it("applies each flag to every listed channel and leaves the others alone", () => {
    const store = createDemoStore(NOW);
    const listed: string[] = [DEMO_CHANNEL_IDS.blender, DEMO_CHANNEL_IDS.nasa];

    const count = store.updateChannels(listed, {
      enabledAll: false,
      enabledLive: false,
      excludedShorts: false,
    });

    expect(count).toBe(2);
    const channels = store.getChannels();
    for (const channel of channels.filter((c) => listed.includes(c.channelId))) {
      expect(channel).toMatchObject({
        enabledAll: false,
        enabledLive: false,
        excludedShorts: false,
      });
    }
    for (const channel of channels.filter((c) => !listed.includes(c.channelId))) {
      expect(channel).toMatchObject({ enabledAll: true, enabledLive: true, excludedShorts: true });
    }
  });

  it("returns the matched count and ignores unknown ids", () => {
    const store = createDemoStore(NOW);

    expect(
      store.updateChannels([DEMO_CHANNEL_IDS.blender, "demo-missing"], { enabledAll: false }),
    ).toBe(1);

    expect(store.getChannels()).toHaveLength(DEMO_CHANNELS.length);
    expect(
      store.getChannels().find((c) => c.channelId === DEMO_CHANNEL_IDS.blender)?.enabledAll,
    ).toBe(false);
  });

  it("returns 0 and changes nothing when every id is unknown", () => {
    const store = createDemoStore(NOW);
    const before = store.getChannels();

    expect(store.updateChannels(["demo-missing", "demo-also-missing"], { enabledAll: false })).toBe(
      0,
    );

    expect(store.getChannels()).toEqual(before);
    expect(feedIds(store)).toHaveLength(VISIBLE_VIDEO_COUNT);
  });

  it("counts a duplicated id once", () => {
    const store = createDemoStore(NOW);

    expect(
      store.updateChannels([DEMO_CHANNEL_IDS.blender, DEMO_CHANNEL_IDS.blender], {
        enabledAll: false,
      }),
    ).toBe(1);
  });

  it("ignores non-string ids and non-boolean values", () => {
    const store = createDemoStore(NOW);
    const badIds = [5, null, { id: DEMO_CHANNEL_IDS.blender }] as unknown as string[];

    expect(store.updateChannels(badIds, { enabledAll: false })).toBe(0);

    const junk = {
      enabledAll: "no",
      enabledLive: 0,
      excludedShorts: null,
    } as unknown as ChannelPatch;
    expect(store.updateChannels([DEMO_CHANNEL_IDS.blender], junk)).toBe(1);
    expect(store.getChannels().find((c) => c.channelId === DEMO_CHANNEL_IDS.blender)).toMatchObject(
      {
        enabledAll: true,
        enabledLive: true,
        excludedShorts: true,
      },
    );
  });

  it("keeps two stores separate and leaves DEMO_CHANNELS unchanged", () => {
    const snapshot = structuredClone(DEMO_CHANNELS);
    const first = createDemoStore(NOW);
    const second = createDemoStore(NOW);

    first.updateChannels(ALL_IDS, { enabledAll: false, excludedShorts: false });

    expect(second.getChannels().every((c) => c.enabledAll && c.excludedShorts)).toBe(true);
    expect(DEMO_CHANNELS).toEqual(snapshot);
  });

  it("removes the videos of every disabled channel from getAllFeed", () => {
    const store = createDemoStore(NOW);
    const targets: string[] = [DEMO_CHANNEL_IDS.blender, DEMO_CHANNEL_IDS.nasa];
    const before = feedIds(store);
    const removed = DEMO_VIDEOS.filter((v) => targets.includes(v.channelId))
      .map((v) => v.videoId)
      .filter((id) => before.includes(id));
    expect(removed.length).toBeGreaterThan(0);

    store.updateChannels(targets, { enabledAll: false });

    const after = feedIds(store);
    expect(after).toHaveLength(before.length - removed.length);
    expect(removed.some((id) => after.includes(id))).toBe(false);
  });

  it("shows every fixture video once excludedShorts is off on every channel", () => {
    const store = createDemoStore(NOW);
    expect(feedIds(store)).toHaveLength(VISIBLE_VIDEO_COUNT);

    expect(store.updateChannels(ALL_IDS, { excludedShorts: false })).toBe(ALL_IDS.length);

    expect(feedIds(store)).toHaveLength(DEMO_VIDEOS.length);
  });
});

describe("demo store lists", () => {
  const SAVED_AT = "2026-11-11T12:00:00.000Z";

  // list-one names gamma before alpha, title order comes from the sort
  // demo-ghost is missing from the store, dropped from counts and detail
  const SMALL_CHANNELS: Channel[] = [
    {
      channelId: "demo-alpha",
      title: "Alpha",
      thumbUrl: "https://example.test/alpha.jpg",
      enabledAll: true,
      enabledLive: true,
      excludedShorts: true,
    },
    {
      channelId: "demo-beta",
      title: "Beta",
      thumbUrl: null,
      enabledAll: true,
      enabledLive: true,
      excludedShorts: true,
    },
    {
      channelId: "demo-gamma",
      title: "gamma",
      thumbUrl: null,
      enabledAll: true,
      enabledLive: true,
      excludedShorts: true,
    },
    {
      channelId: "demo-delta",
      title: "Delta",
      thumbUrl: null,
      enabledAll: true,
      enabledLive: true,
      excludedShorts: true,
    },
  ];

  const SMALL_LISTS: DemoList[] = [
    { listId: "list-one", name: "One", channelIds: ["demo-gamma", "demo-alpha", "demo-ghost"] },
    { listId: "list-two", name: "Two", channelIds: ["demo-beta"] },
    { listId: "list-empty", name: "Empty", channelIds: ["demo-ghost"] },
  ];

  // oracle written out by hand, not read from the store
  const LIST_ONE_DETAIL: ListDetail = {
    id: "list-one",
    name: "One",
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    channelIds: ["demo-alpha", "demo-gamma"],
    channels: [
      { channelId: "demo-alpha", title: "Alpha", thumbUrl: "https://example.test/alpha.jpg" },
      { channelId: "demo-gamma", title: "gamma", thumbUrl: null },
    ],
  };

  function listStore(videos: DemoVideo[] = []): DemoStore {
    return createDemoStore(NOW, { channels: SMALL_CHANNELS, videos, lists: SMALL_LISTS });
  }

  function listFeedIds(store: DemoStore, listId: string): string[] {
    return store.getListFeed(listId, ALL)!.items.map((i) => i.video_id);
  }

  function itemFor(items: FeedItem[], videoId: string): FeedItem | undefined {
    return items.find((i) => i.video_id === videoId);
  }

  // list-one holds gamma and alpha, delta is in no list
  function roundRobinVideos(): DemoVideo[] {
    return [
      video({ videoId: "d1", channelId: "demo-delta", hoursAgo: 0.5 }),
      video({ videoId: "g1", channelId: "demo-gamma", hoursAgo: 1 }),
      video({ videoId: "g2", channelId: "demo-gamma", hoursAgo: 2 }),
      video({ videoId: "a1", channelId: "demo-alpha", hoursAgo: 3 }),
      video({ videoId: "a2", channelId: "demo-alpha", hoursAgo: 4 }),
      video({ videoId: "b1", channelId: "demo-beta", hoursAgo: 5 }),
    ];
  }

  it("lists summaries in creation order with channel counts that skip unknown ids", () => {
    expect(listStore().getLists()).toEqual([
      { id: "list-one", name: "One", channelCount: 2, createdAt: SAVED_AT, updatedAt: SAVED_AT },
      { id: "list-two", name: "Two", channelCount: 1, createdAt: SAVED_AT, updatedAt: SAVED_AT },
      {
        id: "list-empty",
        name: "Empty",
        channelCount: 0,
        createdAt: SAVED_AT,
        updatedAt: SAVED_AT,
      },
    ]);
  });

  it("returns list detail with channels in title order and unknown ids dropped", () => {
    expect(listStore().getList("list-one")).toEqual(LIST_ONE_DETAIL);
  });

  it("returns an empty detail when every channel id is unknown", () => {
    expect(listStore().getList("list-empty")).toEqual({
      id: "list-empty",
      name: "Empty",
      createdAt: SAVED_AT,
      updatedAt: SAVED_AT,
      channelIds: [],
      channels: [],
    });
  });

  it("counts a channel listed twice once", () => {
    const store = createDemoStore(NOW, {
      channels: SMALL_CHANNELS,
      videos: [],
      lists: [{ listId: "dup", name: "Dup", channelIds: ["demo-alpha", "demo-alpha"] }],
    });

    expect(store.getLists()[0].channelCount).toBe(1);
    expect(store.getList("dup")!.channelIds).toEqual(["demo-alpha"]);
  });

  it("returns null for an unknown list id in both detail and feed", () => {
    const store = listStore(roundRobinVideos());

    expect(store.getList("list-missing")).toBeNull();
    expect(store.getListFeed("list-missing", ALL)).toBeNull();
  });

  it("keeps a channel switched off in the All feed, while the All feed drops it", () => {
    const store = listStore([
      video({ videoId: "g1", channelId: "demo-gamma", hoursAgo: 1 }),
      video({ videoId: "a1", channelId: "demo-alpha", hoursAgo: 2 }),
    ]);

    store.updateChannel("demo-alpha", { enabledAll: false });

    expect(feedIds(store)).toEqual(["g1"]);
    expect(listFeedIds(store, "list-one")).toEqual(["g1", "a1"]);
  });

  it("hides a known short in a list when excludedShorts is on", () => {
    const store = listStore([
      video({ videoId: "g1", channelId: "demo-gamma", hoursAgo: 1, durationSeconds: 60 }),
      video({ videoId: "g2", channelId: "demo-gamma", hoursAgo: 2, durationSeconds: 61 }),
      video({ videoId: "g3", channelId: "demo-gamma", hoursAgo: 3, durationSeconds: null }),
      video({ videoId: "a1", channelId: "demo-alpha", hoursAgo: 4, durationSeconds: 30 }),
    ]);

    expect(listFeedIds(store, "list-one")).toEqual(["g2", "g3"]);
  });

  it("keeps a known short in a list when the channel's excludedShorts is off", () => {
    const store = listStore([
      video({ videoId: "g1", channelId: "demo-gamma", hoursAgo: 1, durationSeconds: 60 }),
      video({ videoId: "g2", channelId: "demo-gamma", hoursAgo: 2, durationSeconds: 61 }),
      video({ videoId: "g3", channelId: "demo-gamma", hoursAgo: 3, durationSeconds: null }),
      video({ videoId: "a1", channelId: "demo-alpha", hoursAgo: 4, durationSeconds: 30 }),
    ]);

    store.updateChannel("demo-gamma", { excludedShorts: false });

    expect(listFeedIds(store, "list-one")).toEqual(["g1", "g2", "g3"]);
  });

  it("drops a video whose channel is missing from the store", () => {
    const store = listStore([
      video({ videoId: "gh1", channelId: "demo-ghost", hoursAgo: 1 }),
      video({ videoId: "g1", channelId: "demo-gamma", hoursAgo: 2 }),
    ]);

    expect(listFeedIds(store, "list-one")).toEqual(["g1"]);
  });

  it("keeps only the list's channels and round robins across them", () => {
    const store = listStore(roundRobinVideos());

    expect(listFeedIds(store, "list-one")).toEqual(["g1", "a1", "g2", "a2"]);
    expect(listFeedIds(store, "list-two")).toEqual(["b1"]);
    expect(store.getListFeed("list-one", ALL)!.list).toEqual({ id: "list-one", name: "One" });
  });

  it("slices list pages and sets hasMore only when items remain", () => {
    const store = listStore(roundRobinVideos());
    const page = (offset: number, limit: number) => {
      const feed = store.getListFeed("list-one", { offset, limit })!;
      return { ids: feed.items.map((i) => i.video_id), hasMore: feed.hasMore };
    };

    expect(page(0, 3)).toEqual({ ids: ["g1", "a1", "g2"], hasMore: true });
    expect(page(3, 3)).toEqual({ ids: ["a2"], hasMore: false });
    expect(page(0, 2)).toEqual({ ids: ["g1", "a1"], hasMore: true });
    expect(page(2, 2)).toEqual({ ids: ["g2", "a2"], hasMore: false });
    expect(page(0, 4)).toEqual({ ids: ["g1", "a1", "g2", "a2"], hasMore: false });
  });

  it("shows watched state in both feeds and clears it on unwatch", () => {
    const store = listStore(roundRobinVideos());

    store.setWatched("g1");
    expect(itemFor(store.getAllFeed(ALL).items, "g1")).toMatchObject({
      is_watched: true,
      watched_at: SAVED_AT,
    });
    expect(itemFor(store.getListFeed("list-one", ALL)!.items, "g1")).toMatchObject({
      is_watched: true,
      watched_at: SAVED_AT,
    });

    store.setUnwatched("g1");
    expect(itemFor(store.getAllFeed(ALL).items, "g1")).toMatchObject({
      is_watched: false,
      watched_at: null,
    });
    expect(itemFor(store.getListFeed("list-one", ALL)!.items, "g1")).toMatchObject({
      is_watched: false,
      watched_at: null,
    });
  });

  it("returns copies of list summaries", () => {
    const store = listStore();

    const summaries = store.getLists();
    summaries[0].name = "Changed";
    summaries[0].channelCount = 99;
    summaries.pop();

    expect(store.getLists()).toEqual([
      { id: "list-one", name: "One", channelCount: 2, createdAt: SAVED_AT, updatedAt: SAVED_AT },
      { id: "list-two", name: "Two", channelCount: 1, createdAt: SAVED_AT, updatedAt: SAVED_AT },
      {
        id: "list-empty",
        name: "Empty",
        channelCount: 0,
        createdAt: SAVED_AT,
        updatedAt: SAVED_AT,
      },
    ]);
  });

  it("returns copies of list details", () => {
    const store = listStore();

    const detail = store.getList("list-one")!;
    detail.name = "Changed";
    detail.channelIds.push("demo-beta");
    detail.channels[0].title = "Changed";
    detail.channels.pop();

    expect(store.getList("list-one")).toEqual(LIST_ONE_DETAIL);
  });

  it("returns copies of list feeds and their items", () => {
    const store = listStore(roundRobinVideos());

    const feed = store.getListFeed("list-one", ALL)!;
    feed.list.name = "Changed";
    feed.items[0].is_watched = true;
    feed.items[0].title = "Changed";
    feed.items.pop();

    const next = store.getListFeed("list-one", ALL)!;
    expect(next.list).toEqual({ id: "list-one", name: "One" });
    expect(next.items.map((i) => i.video_id)).toEqual(["g1", "a1", "g2", "a2"]);
    expect(next.items[0]).toMatchObject({ is_watched: false, title: "Video" });
  });

  it("copies override lists so later input mutation does not reach the store", () => {
    const lists = structuredClone(SMALL_LISTS);
    const store = createDemoStore(NOW, { channels: SMALL_CHANNELS, videos: [], lists });

    lists[0].name = "Changed";
    lists[0].channelIds.push("demo-beta");
    lists.push({ listId: "list-late", name: "Late", channelIds: ["demo-alpha"] });

    expect(store.getLists().map((l) => [l.id, l.name, l.channelCount])).toEqual([
      ["list-one", "One", 2],
      ["list-two", "Two", 1],
      ["list-empty", "Empty", 0],
    ]);
    expect(store.getList("list-one")).toEqual(LIST_ONE_DETAIL);
  });

  it("counts ids up and skips an id already in use", () => {
    const probe = createDemoStore(NOW);
    const [taken, second, third] = [
      probe.createList("A")!.id,
      probe.createList("B")!.id,
      probe.createList("C")!.id,
    ];
    const store = createDemoStore(NOW, {
      channels: SMALL_CHANNELS,
      videos: [],
      lists: [{ listId: taken, name: "Taken", channelIds: [] }],
    });

    expect(store.createList("Alpha")!.id).toBe(second);
    expect(store.createList("Beta")!.id).toBe(third);
  });

  it("gives different first ids to stores built at different times", () => {
    const first = createDemoStore(NOW).createList("Alpha")!.id;
    const later = createDemoStore(new Date(NOW.getTime() + 1)).createList("Alpha")!.id;

    expect(later).not.toBe(first);
  });

  it("keeps ids distinct and matching the allowed pattern within one store", () => {
    const store = createDemoStore(NOW);
    const ids = ["Alpha", "Beta", "Gamma"].map((name) => store.createList(name)!.id);

    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9-]+$/);
  });

  it("keeps ids unique after a delete and a create", () => {
    const store = listStore();
    const first = store.createList("Alpha")!;
    const second = store.createList("Beta")!;
    store.deleteList(first.id);
    const third = store.createList("Gamma")!;

    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
  });

  it("appends a new list last in the summaries with 0 channels", () => {
    const store = listStore();

    const created = store.createList("Fresh")!;

    expect(store.getLists()).toHaveLength(4);
    expect(store.getLists()[3]).toEqual({
      id: created.id,
      name: "Fresh",
      channelCount: 0,
      createdAt: SAVED_AT,
      updatedAt: SAVED_AT,
    });
  });

  it("returns null for an exact duplicate name and adds nothing", () => {
    const store = listStore();

    expect(store.createList("One")).toBeNull();
    expect(store.getLists().map((list) => list.id)).toEqual(["list-one", "list-two", "list-empty"]);
  });

  it("treats a different case as a new name", () => {
    const store = listStore();

    expect(store.createList("one")).not.toBeNull();
    expect(store.getLists().map((list) => list.name)).toEqual(["One", "Two", "Empty", "one"]);
  });

  it("returns the create result without a channels key", () => {
    const store = listStore();

    const created = store.createList("Fresh")!;

    expect(Object.keys(created).sort()).toEqual([
      "channelIds",
      "createdAt",
      "id",
      "name",
      "updatedAt",
    ]);
    expect(created).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9-]+$/),
      name: "Fresh",
      createdAt: SAVED_AT,
      updatedAt: SAVED_AT,
      channelIds: [],
    });
    expect(store.getList(created.id)).toEqual({ ...created, channels: [] });
  });

  it("deletes a list once and reports false after that", () => {
    const store = listStore();

    expect(store.deleteList("list-two")).toBe(true);
    expect(store.deleteList("list-two")).toBe(false);
    expect(store.deleteList("list-missing")).toBe(false);
  });

  it("removes a deleted list from summaries, detail, and list feed", () => {
    const store = listStore(roundRobinVideos());

    store.deleteList("list-one");

    expect(store.getLists().map((l) => l.id)).toEqual(["list-two", "list-empty"]);
    expect(store.getList("list-one")).toBeNull();
    expect(store.getListFeed("list-one", ALL)).toBeNull();
  });

  it("leaves other lists, channels, and the All feed alone after a delete", () => {
    const store = listStore(roundRobinVideos());
    const feedBefore = feedIds(store);
    const channelsBefore = store.getChannels();

    store.deleteList("list-one");

    expect(store.getList("list-two")).toEqual({
      id: "list-two",
      name: "Two",
      createdAt: SAVED_AT,
      updatedAt: SAVED_AT,
      channelIds: ["demo-beta"],
      channels: [{ channelId: "demo-beta", title: "Beta", thumbUrl: null }],
    });
    expect(store.getChannels()).toEqual(channelsBefore);
    expect(feedIds(store)).toEqual(feedBefore);
  });

  it("never changes the fixture lists when creating or deleting", () => {
    const snapshot = structuredClone(DEMO_LISTS);
    const store = createDemoStore(NOW);

    store.createList("Fresh");
    store.deleteList(DEMO_LISTS[0].listId);

    expect(DEMO_LISTS).toEqual(snapshot);
  });

  it("resetDemoStore brings the fixture lists and the id counter back", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const first = getDemoStore();
      first.deleteList(DEMO_LISTS[0].listId);
      const fresh = first.createList("Fresh")!.id;

      resetDemoStore();
      const second = getDemoStore();

      expect(second.getLists().map((l) => l.id)).toEqual(DEMO_LISTS.map((l) => l.listId));
      expect(second.createList("Again")!.id).toBe(fresh);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renames a list and replaces its membership", () => {
    const store = listStore();

    const result = store.saveList("list-one", "Renamed", ["demo-beta"]);

    expect(result).toEqual({
      list: {
        id: "list-one",
        name: "Renamed",
        createdAt: SAVED_AT,
        updatedAt: SAVED_AT,
        channelIds: ["demo-beta"],
        channels: [{ channelId: "demo-beta", title: "Beta", thumbUrl: null }],
      },
    });
    expect(store.getList("list-one")).toEqual(savedDetail(result));
    expect(store.getLists().find((l) => l.id === "list-one")).toMatchObject({
      name: "Renamed",
      channelCount: 1,
    });
  });

  it("dedupes channel ids and returns them sorted by title", () => {
    const store = listStore();

    const detail = savedDetail(
      store.saveList("list-two", "Two", [
        "demo-gamma",
        "demo-alpha",
        "demo-gamma",
        "demo-beta",
        "demo-alpha",
      ]),
    );

    expect(detail.channelIds).toEqual(["demo-alpha", "demo-beta", "demo-gamma"]);
    expect(detail.channels.map((c) => c.title)).toEqual(["Alpha", "Beta", "gamma"]);
  });

  it("drops unknown and non string channel ids", () => {
    const store = listStore();
    const junk = [
      "demo-ghost",
      5,
      null,
      { channelId: "demo-alpha" },
      "demo-alpha",
    ] as unknown as string[];

    const detail = savedDetail(store.saveList("list-two", "Two", junk));

    expect(detail.channelIds).toEqual(["demo-alpha"]);
  });

  it("allows a save that keeps the list's own name", () => {
    const store = listStore();

    const result = store.saveList("list-one", "One", ["demo-alpha", "demo-gamma"]);

    expect(savedDetail(result)).toEqual(LIST_ONE_DETAIL);
  });

  it("refuses another list's exact name and changes nothing", () => {
    const store = listStore();
    const before = store.getList("list-one");
    const summaries = store.getLists();

    const result = store.saveList("list-one", "Two", ["demo-delta"]);

    expect(result).toEqual({ error: "duplicate" });
    expect(store.getList("list-one")).toEqual(before);
    expect(store.getLists()).toEqual(summaries);
  });

  it("allows another list's name in a different case", () => {
    const store = listStore();

    const detail = savedDetail(store.saveList("list-one", "two", ["demo-beta"]));

    expect(detail.name).toBe("two");
  });

  it("returns not_found for an unknown id before checking the name", () => {
    const store = listStore();
    const summaries = store.getLists();

    expect(store.saveList("list-missing", "Two", ["demo-beta"])).toEqual({ error: "not_found" });
    expect(store.saveList("list-missing", "Fresh", ["demo-beta"])).toEqual({ error: "not_found" });
    expect(store.getLists()).toEqual(summaries);
  });

  it("empties the list when channelIds is empty", () => {
    const store = listStore();

    const detail = savedDetail(store.saveList("list-one", "One", []));

    expect(detail.channelIds).toEqual([]);
    expect(detail.channels).toEqual([]);
    expect(store.getLists().find((l) => l.id === "list-one")).toMatchObject({ channelCount: 0 });
  });

  it("reflects the saved membership in the list feed", () => {
    const store = listStore(roundRobinVideos());
    expect(listFeedIds(store, "list-one")).toEqual(["g1", "a1", "g2", "a2"]);

    store.saveList("list-one", "One", ["demo-alpha", "demo-beta"]);

    expect(listFeedIds(store, "list-one")).toEqual(["a1", "b1", "a2"]);
  });

  it("returns a detail the caller can change without touching the store", () => {
    const store = listStore();
    const result = store.saveList("list-one", "One", ["demo-alpha"]);

    savedDetail(result).channels.pop();
    savedDetail(result).channelIds.push("demo-beta");

    expect(store.getList("list-one")!.channelIds).toEqual(["demo-alpha"]);
  });

  it("never changes the fixture lists or channels when saving", () => {
    const listsSnapshot = structuredClone(DEMO_LISTS);
    const store = createDemoStore(NOW);
    const other = store.getList("demo-list-space-nerd");
    const channelsBefore = store.getChannels();

    store.saveList("demo-list-dev-talk", "Renamed", [DEMO_CHANNEL_IDS.blender]);

    expect(DEMO_LISTS).toEqual(listsSnapshot);
    expect(store.getList("demo-list-space-nerd")).toEqual(other);
    expect(store.getChannels()).toEqual(channelsBefore);
  });

  // unwraps a successful save, fails the test otherwise
  function savedDetail(result: SaveListResult): ListDetail {
    if (!("list" in result)) throw new Error(`expected a saved list, got ${result.error}`);
    return result.list;
  }
});

describe("demo store list summaries", () => {
  const SPACE_NERD = "demo-list-space-nerd";
  const DEV_TALK = "demo-list-dev-talk";
  const ALL_CHANNEL_IDS = DEMO_CHANNELS.map((c) => c.channelId);

  // a list holding every fixture channel, so its queue runs past one page
  function allChannelsListId(store: DemoStore): string {
    const { id } = store.createList("Everything")!;
    store.saveList(id, "Everything", ALL_CHANNEL_IDS);
    return id;
  }

  function cardFor(store: DemoStore, listId: string, saved = new Map<string, string>()) {
    const card = store.getListsSummary(saved).find((list) => list.id === listId);
    if (!card) throw new Error(`no summary card for ${listId}`);
    return card;
  }

  it("counts the non watched items of the full feed for every demo list", () => {
    const store = createDemoStore(NOW);
    store.setWatched(store.getListFeed(SPACE_NERD, ALL)!.items[0].video_id);

    const cards = store.getListsSummary(new Map());
    expect(cards).toHaveLength(store.getLists().length);
    for (const card of cards) {
      const items = store.getListFeed(card.id, ALL)!.items;
      expect(card.videoCount).toBe(items.length);
      expect(card.unwatchedCount).toBe(items.filter((item) => !item.is_watched).length);
    }
  });

  it("counts every video in a list whose queue runs past one page", () => {
    const store = createDemoStore(NOW);
    const listId = allChannelsListId(store);
    const items = store.getListFeed(listId, ALL)!.items;
    expect(items.length).toBeGreaterThan(FEED_PAGE_SIZE);
    store.setWatched(items[0].video_id);

    const card = cardFor(store, listId);
    expect(card.videoCount).toBe(items.length);
    expect(card.unwatchedCount).toBe(items.length - 1);
  });

  it("lowers the unwatched count when a queue video is watched", () => {
    const store = createDemoStore(NOW);
    const before = cardFor(store, SPACE_NERD);

    store.setWatched(store.getListFeed(SPACE_NERD, ALL)!.items[0].video_id);

    const after = cardFor(store, SPACE_NERD);
    expect(after.unwatchedCount).toBe(before.unwatchedCount - 1);
    expect(after.videoCount).toBe(before.videoCount);
  });

  it("features the first queue item when nothing is saved", () => {
    const store = createDemoStore(NOW);
    const first = store.getListFeed(SPACE_NERD, ALL)!.items[0];

    expect(cardFor(store, SPACE_NERD).featuredVideo).toEqual({
      videoId: first.video_id,
      title: first.title,
      thumbUrl: first.thumb_url,
      kind: "next",
    });
  });

  it("features the saved video when it sits inside the first page", () => {
    const store = createDemoStore(NOW);
    const listId = allChannelsListId(store);
    const saved = store.getListFeed(listId, ALL)!.items[FEED_PAGE_SIZE - 1];

    expect(cardFor(store, listId, new Map([[listId, saved.video_id]])).featuredVideo).toEqual({
      videoId: saved.video_id,
      title: saved.title,
      thumbUrl: saved.thumb_url,
      kind: "resume",
    });
  });

  it("ignores a saved video past the first page and features the first item", () => {
    const store = createDemoStore(NOW);
    const listId = allChannelsListId(store);
    const items = store.getListFeed(listId, ALL)!.items;

    const card = cardFor(store, listId, new Map([[listId, items[FEED_PAGE_SIZE].video_id]]));
    expect(card.featuredVideo?.videoId).toBe(items[0].video_id);
    expect(card.featuredVideo?.kind).toBe("next");
  });

  it("skips watched items on the first page when featuring the next video", () => {
    const store = createDemoStore(NOW);
    const listId = allChannelsListId(store);
    const items = store.getListFeed(listId, ALL)!.items;
    store.setWatched(items[0].video_id);

    const card = cardFor(store, listId);
    expect(card.featuredVideo?.videoId).toBe(items[1].video_id);
    expect(card.featuredVideo?.kind).toBe("next");
  });

  it("gives next when the saved video is not in the list", () => {
    const store = createDemoStore(NOW);
    const devFirst = store.getListFeed(DEV_TALK, ALL)!.items[0];
    const spaceFirst = store.getListFeed(SPACE_NERD, ALL)!.items[0];

    const card = cardFor(store, DEV_TALK, new Map([[DEV_TALK, spaceFirst.video_id]]));
    expect(card.featuredVideo?.videoId).toBe(devFirst.video_id);
    expect(card.featuredVideo?.kind).toBe("next");
  });

  it("ignores saved hints for ids that are not in the store", () => {
    const store = createDemoStore(NOW);
    const spaceFirst = store.getListFeed(SPACE_NERD, ALL)!.items[0];

    expect(store.getListsSummary(new Map([["demo-list-nope", spaceFirst.video_id]]))).toEqual(
      store.getListsSummary(new Map()),
    );
  });

  it("gives no videos shape with null featured for a created empty list", () => {
    // one slot free under the six list summary cap
    const store = createDemoStore(NOW, { lists: DEMO_LISTS.slice(0, 5) });
    const { id } = store.createList("Fresh")!;

    const someVideo = store.getListFeed(SPACE_NERD, ALL)!.items[0].video_id;
    expect(cardFor(store, id, new Map([[id, someVideo]]))).toEqual({
      id,
      name: "Fresh",
      channels: [],
      videoCount: 0,
      unwatchedCount: 0,
      featuredVideo: null,
    });
  });

  // empty list first in store order, then caught up, then unwatched
  function tierStore(): DemoStore {
    return createDemoStore(NOW, {
      lists: [
        { listId: "tier-empty", name: "Empty", channelIds: [] },
        { listId: "tier-caught", name: "Caught", channelIds: [DEMO_CHANNEL_IDS.nasa] },
        { listId: "tier-unwatched", name: "Unwatched", channelIds: [DEMO_CHANNEL_IDS.blender] },
      ],
    });
  }

  it("orders unwatched lists first, caught up lists next and empty lists last", () => {
    const store = tierStore();
    const caughtItems = store.getListFeed("tier-caught", ALL)!.items;
    expect(caughtItems.length).toBeGreaterThan(0);
    caughtItems.forEach((item) => store.setWatched(item.video_id));

    expect(store.getListsSummary(new Map()).map((list) => list.id)).toEqual([
      "tier-unwatched",
      "tier-caught",
      "tier-empty",
    ]);
  });

  it("keeps store order for lists in the same tier", () => {
    const store = createDemoStore(NOW, {
      lists: [
        { listId: "tie-first", name: "First", channelIds: [] },
        { listId: "tie-second", name: "Second", channelIds: [] },
      ],
    });

    expect(store.getListsSummary(new Map()).map((list) => list.id)).toEqual([
      "tie-first",
      "tie-second",
    ]);
  });

  // two videos on one channel, both watched
  function caughtUpStore(): DemoStore {
    const store = createDemoStore(NOW, {
      videos: [
        video({ videoId: "caught-1", channelId: DEMO_CHANNEL_IDS.nasa }),
        video({ videoId: "caught-2", channelId: DEMO_CHANNEL_IDS.nasa, hoursAgo: 2 }),
      ],
      lists: [{ listId: "caught", name: "Caught", channelIds: [DEMO_CHANNEL_IDS.nasa] }],
    });
    store.getListFeed("caught", ALL)!.items.forEach((item) => store.setWatched(item.video_id));
    return store;
  }

  it("puts the list with more unwatched videos first within a tier", () => {
    const store = createDemoStore(NOW, {
      videos: [
        video({ videoId: "small-1", channelId: DEMO_CHANNEL_IDS.nasa }),
        video({ videoId: "big-1", channelId: DEMO_CHANNEL_IDS.blender }),
        video({ videoId: "big-2", channelId: DEMO_CHANNEL_IDS.blender, hoursAgo: 2 }),
        video({ videoId: "big-3", channelId: DEMO_CHANNEL_IDS.blender, hoursAgo: 3 }),
      ],
      lists: [
        { listId: "small", name: "Small", channelIds: [DEMO_CHANNEL_IDS.nasa] },
        { listId: "big", name: "Big", channelIds: [DEMO_CHANNEL_IDS.blender] },
      ],
    });

    expect(store.getListsSummary(new Map()).map((list) => list.id)).toEqual(["big", "small"]);
  });

  it("keeps a later unwatched list ahead of the six list cap", () => {
    const empties = Array.from({ length: 6 }, (_, i) => ({
      listId: `empty-${i + 1}`,
      name: `Empty ${i + 1}`,
      channelIds: [],
    }));
    const store = createDemoStore(NOW, {
      lists: [...empties, { listId: "late", name: "Late", channelIds: [DEMO_CHANNEL_IDS.blender] }],
    });

    const ids = store.getListsSummary(new Map()).map((list) => list.id);
    expect(ids).toHaveLength(6);
    expect(ids[0]).toBe("late");
  });

  it("features the first queue item once every video is watched", () => {
    const store = caughtUpStore();
    const queue = store.getListFeed("caught", ALL)!.items;

    expect(cardFor(store, "caught").featuredVideo).toEqual({
      videoId: queue[0].video_id,
      title: queue[0].title,
      thumbUrl: queue[0].thumb_url,
      kind: "next",
    });
  });

  it("keeps resume for a watched saved video inside the first page", () => {
    const store = caughtUpStore();
    const saved = store.getListFeed("caught", ALL)!.items[1];

    expect(cardFor(store, "caught", new Map([["caught", saved.video_id]])).featuredVideo).toEqual({
      videoId: saved.video_id,
      title: saved.title,
      thumbUrl: saved.thumb_url,
      kind: "resume",
    });
  });

  it("returns at most six lists, dropping the last ones in store order", () => {
    const lists = Array.from({ length: 7 }, (_, i) => ({
      listId: `cap-${i + 1}`,
      name: `Cap ${i + 1}`,
      channelIds: [],
    }));
    const store = createDemoStore(NOW, { lists });

    expect(store.getLists()).toHaveLength(7);
    expect(store.getListsSummary(new Map()).map((list) => list.id)).toEqual(
      lists.slice(0, 6).map((list) => list.listId),
    );
  });
});
