import { describe, it, expect } from "vitest";
import {
  EXTEND_MAX_CHANNELS,
  MAX_LIST_NAME_LENGTH,
  NEW_MAX_CHANNELS,
  NEW_MIN_CHANNELS,
  SUGGESTION_SLOTS,
  resolveSuggestion,
  sanitizeListName,
  selectSuggestionsToStore,
  type ResolveContext,
  type SubscribedChannel,
  type SuggestionDraft,
  type UserList,
} from "./resolve.js";

function channel(n: number): SubscribedChannel {
  return { channelId: `ch${n}`, title: `Channel ${n}`, thumbUrl: n % 2 ? `thumb${n}` : null };
}

function ids(from: number, to: number): string[] {
  const out: string[] = [];
  for (let n = from; n <= to; n++) out.push(`ch${n}`);
  return out;
}

// 30 subscribed channels ch1 to ch30
function makeCtx(lists: UserList[] = []): ResolveContext {
  const channels = new Map<string, SubscribedChannel>();
  for (let n = 1; n <= 30; n++) channels.set(`ch${n}`, channel(n));
  return { channels, lists };
}

function newDraft(name: string | null, channelIds: string[]): SuggestionDraft {
  return { kind: "new", name, targetListId: null, channelIds };
}

function extendDraft(targetListId: string | null, channelIds: string[]): SuggestionDraft {
  return { kind: "extend", name: null, targetListId, channelIds };
}

describe("sanitizeListName", () => {
  it.each([
    ["  Space   Talk  ", "Space Talk"],
    ["Line\nbreak\tand\u0007bell", "Line break and bell"],
    ["", ""],
    ["   \n  ", ""],
  ])("cleans %j to %j", (raw, expected) => {
    expect(sanitizeListName(raw)).toBe(expected);
  });

  it("cuts to the list name cap and leaves no trailing space", () => {
    const long = `${"a".repeat(MAX_LIST_NAME_LENGTH - 1)} ${"b".repeat(20)}`;
    const result = sanitizeListName(long);
    expect(result).toBe("a".repeat(MAX_LIST_NAME_LENGTH - 1));
    expect(result.length).toBeLessThanOrEqual(MAX_LIST_NAME_LENGTH);
  });
});

describe("resolveSuggestion, new", () => {
  it("returns the sanitized name and the channel objects in order", () => {
    const result = resolveSuggestion(newDraft("  Space  Talk ", ["ch3", "ch1", "ch2"]), makeCtx());

    expect(result).toEqual({
      kind: "new",
      name: "Space Talk",
      targetListId: null,
      channels: [channel(3), channel(1), channel(2)],
    });
  });

  it("hides an empty or whitespace name or a null name", () => {
    const ctx = makeCtx();
    expect(resolveSuggestion(newDraft("", ids(1, 5)), ctx)).toBeNull();
    expect(resolveSuggestion(newDraft("  \n ", ids(1, 5)), ctx)).toBeNull();
    expect(resolveSuggestion(newDraft(null, ids(1, 5)), ctx)).toBeNull();
  });

  it("hides a name that matches an existing list in any case", () => {
    const ctx = makeCtx([{ id: "l1", name: "Space Talk", channelIds: [] }]);
    expect(resolveSuggestion(newDraft("space talk", ids(1, 5)), ctx)).toBeNull();
    expect(resolveSuggestion(newDraft("SPACE TALK", ids(1, 5)), ctx)).toBeNull();
  });

  it("matches the clash after sanitizing, so extra spaces do not dodge it", () => {
    const ctx = makeCtx([{ id: "l1", name: "Space Talk", channelIds: [] }]);
    expect(resolveSuggestion(newDraft("Space   Talk ", ids(1, 5)), ctx)).toBeNull();
  });

  it("keeps a name that differs by one letter", () => {
    const ctx = makeCtx([{ id: "l1", name: "Space Talk", channelIds: [] }]);
    expect(resolveSuggestion(newDraft("Space Talks", ids(1, 5)), ctx)).not.toBeNull();
  });

  it("hides below the minimum and shows at the minimum", () => {
    const ctx = makeCtx();
    expect(resolveSuggestion(newDraft("A", ids(1, NEW_MIN_CHANNELS - 1)), ctx)).toBeNull();
    const shown = resolveSuggestion(newDraft("A", ids(1, NEW_MIN_CHANNELS)), ctx);
    expect(shown?.channels).toHaveLength(NEW_MIN_CHANNELS);
  });

  it("cuts to the maximum and keeps the first ones", () => {
    const result = resolveSuggestion(newDraft("A", ids(1, NEW_MAX_CHANNELS + 1)), makeCtx());
    expect(result?.channels.map((c) => c.channelId)).toEqual(ids(1, NEW_MAX_CHANNELS));
  });

  it("counts only distinct subscribed channels toward the minimum", () => {
    const ctx = makeCtx();
    // ch1 twice and two ids the user is not subscribed to, so only 2 distinct subscribed remain
    const draft = newDraft("A", ["ch1", "ch1", "ch2", "gone1", "gone2"]);
    expect(NEW_MIN_CHANNELS).toBeGreaterThan(2);
    expect(resolveSuggestion(draft, ctx)).toBeNull();
  });

  it("drops unsubscribed and duplicate ids from the result", () => {
    const draft = newDraft("A", ["ch1", "gone", "ch2", "ch1", "ch3"]);
    const result = resolveSuggestion(draft, makeCtx());
    expect(result?.channels.map((c) => c.channelId)).toEqual(["ch1", "ch2", "ch3"]);
  });

  it("cuts after removing duplicates and unsubscribed ids, not before", () => {
    const padded = ["gone", ...ids(1, NEW_MAX_CHANNELS), "ch1"];
    const result = resolveSuggestion(newDraft("A", padded), makeCtx());
    expect(result?.channels).toHaveLength(NEW_MAX_CHANNELS);
  });
});

describe("resolveSuggestion, extend", () => {
  const target: UserList = { id: "l1", name: "Cooking", channelIds: ["ch1", "ch2"] };

  it("shows the target list's current name and only the channels to add", () => {
    const result = resolveSuggestion(extendDraft("l1", ["ch2", "ch3", "ch4"]), makeCtx([target]));

    expect(result).toEqual({
      kind: "extend",
      name: "Cooking",
      targetListId: "l1",
      channels: [channel(3), channel(4)],
    });
  });

  it("hides when the target is null or no longer exists", () => {
    const ctx = makeCtx([target]);
    expect(resolveSuggestion(extendDraft(null, ["ch3"]), ctx)).toBeNull();
    expect(resolveSuggestion(extendDraft("deleted", ["ch3"]), ctx)).toBeNull();
  });

  it("hides when every channel is already in the list", () => {
    expect(resolveSuggestion(extendDraft("l1", ["ch1", "ch2"]), makeCtx([target]))).toBeNull();
  });

  it("hides when the only new channels are unsubscribed", () => {
    expect(resolveSuggestion(extendDraft("l1", ["ch1", "gone"]), makeCtx([target]))).toBeNull();
  });

  it("shows at the minimum of one channel", () => {
    const result = resolveSuggestion(extendDraft("l1", ["ch1", "ch9"]), makeCtx([target]));
    expect(result?.channels.map((c) => c.channelId)).toEqual(["ch9"]);
  });

  it("cuts to the maximum after removing members, keeping order", () => {
    const draft = extendDraft("l1", ids(1, EXTEND_MAX_CHANNELS + 5));
    const result = resolveSuggestion(draft, makeCtx([target]));
    expect(result?.channels.map((c) => c.channelId)).toEqual(ids(3, EXTEND_MAX_CHANNELS + 2));
  });

  it("drops duplicates", () => {
    const result = resolveSuggestion(extendDraft("l1", ["ch5", "ch5", "ch6"]), makeCtx([target]));
    expect(result?.channels.map((c) => c.channelId)).toEqual(["ch5", "ch6"]);
  });

  it("picks the right list when the user has several", () => {
    const other: UserList = { id: "l2", name: "Music", channelIds: ["ch7"] };
    const result = resolveSuggestion(extendDraft("l2", ["ch7", "ch8"]), makeCtx([target, other]));
    expect(result?.name).toBe("Music");
    expect(result?.channels.map((c) => c.channelId)).toEqual(["ch8"]);
  });
});

describe("selectSuggestionsToStore", () => {
  it("keeps valid drafts in order and skips hidden ones", () => {
    const ctx = makeCtx([{ id: "l1", name: "Cooking", channelIds: ["ch1"] }]);
    const kept = selectSuggestionsToStore(
      [
        newDraft("", ids(1, 5)),
        newDraft("Space", ids(2, 6)),
        extendDraft("deleted", ["ch9"]),
        extendDraft("l1", ["ch9"]),
      ],
      ctx,
    );

    expect(kept.map((d) => [d.kind, d.name])).toEqual([
      ["new", "Space"],
      ["extend", null],
    ]);
  });

  it("stops at the slot count even with more valid drafts", () => {
    const drafts = Array.from({ length: SUGGESTION_SLOTS + 2 }, (_, i) =>
      newDraft(`List ${i}`, ids(1, 5)),
    );
    const kept = selectSuggestionsToStore(drafts, makeCtx());
    expect(kept.map((d) => d.name)).toEqual(
      Array.from({ length: SUGGESTION_SLOTS }, (_, i) => `List ${i}`),
    );
  });

  it("fills a slot after a hidden draft instead of leaving it empty", () => {
    const valid = Array.from({ length: SUGGESTION_SLOTS }, (_, i) => newDraft(`L${i}`, ids(1, 5)));
    const drafts = [newDraft("", ids(1, 5)), ...valid];
    expect(selectSuggestionsToStore(drafts, makeCtx())).toHaveLength(SUGGESTION_SLOTS);
  });

  it("drops a later new with the same name in another case, keeping the first", () => {
    const kept = selectSuggestionsToStore(
      [newDraft("Space", ids(1, 4)), newDraft("SPACE", ids(5, 9)), newDraft("Cars", ids(1, 4))],
      makeCtx(),
    );
    expect(kept.map((d) => d.name)).toEqual(["Space", "Cars"]);
    expect(kept[0]?.channelIds).toEqual(ids(1, 4));
  });

  it("normalises an extend draft to a null name and keeps the target", () => {
    const ctx = makeCtx([{ id: "l1", name: "Cooking", channelIds: [] }]);
    const draft: SuggestionDraft = { ...extendDraft("l1", ["ch1"]), name: "Model chose this" };
    expect(selectSuggestionsToStore([draft], ctx)).toEqual([
      { kind: "extend", name: null, targetListId: "l1", channelIds: ["ch1"] },
    ]);
  });

  it("stores the sanitized name and the filtered and cut channel ids", () => {
    const padded = ["gone", ...ids(1, NEW_MAX_CHANNELS + 3)];
    const kept = selectSuggestionsToStore([newDraft("  Big   List ", padded)], makeCtx());
    expect(kept).toEqual([
      { kind: "new", name: "Big List", targetListId: null, channelIds: ids(1, NEW_MAX_CHANNELS) },
    ]);
  });

  it("returns an empty array when nothing passes", () => {
    const ctx = makeCtx([{ id: "l1", name: "Cooking", channelIds: ["ch1"] }]);
    const kept = selectSuggestionsToStore(
      [newDraft("cooking", ids(1, 5)), newDraft("X", ["ch1"]), extendDraft("l1", ["ch1"])],
      ctx,
    );
    expect(kept).toEqual([]);
  });
});
