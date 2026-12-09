import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  getLists,
  getListFeed,
  markVideoWatched,
  markVideoUnwatched,
  type ListSummary,
  type FeedItem,
} from "../lib/api";
import { useAuthRedirect } from "../lib/useAuthRedirect";
import { useBackgroundRefresh } from "../lib/useBackgroundRefresh";
import FeedView from "../components/FeedView";
import ErrorText from "../components/ErrorText";
import MutedText from "../components/MutedText";
import Spinner from "../components/Spinner";
import RefreshPausedNotice from "../components/RefreshPausedNotice";
import { prefStorageKey } from "../lib/demo/prefStorageKey";
import { FEED_PAGE_SIZE } from "../lib/feedPageSize";

const SELECTED_LIST_STORAGE_KEY = "betterYtTv.selectedListId";
const DEFAULT_LIMIT = FEED_PAGE_SIZE;

export default function ListsPage() {
  const [searchParams] = useSearchParams();
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [items, setItems] = useState<FeedItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingLists, setLoadingLists] = useState(true);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshPaused, setRefreshPaused] = useState(false);

  const redirectIfAuthError = useAuthRedirect(setError);
  useBackgroundRefresh(refreshItems, setRefreshPaused, setRefreshing);

  async function loadLists() {
    try {
      setLoadingLists(true);
      setError(null);

      const data = await getLists();
      const loadedLists = data.lists ?? [];
      setLists(loadedLists);

      if (loadedLists.length > 0) {
        // a listId in the URL (from the View link on the list settings page)
        // takes priority over the remembered selection
        const requestedListId = searchParams.get("listId");
        const isRequestedValid =
          requestedListId && loadedLists.some((list) => list.id === requestedListId);

        if (isRequestedValid) {
          setSelectedListId(requestedListId);
        } else {
          // restore the previously selected list if it still exists, else default to the first
          const stored = window.localStorage.getItem(prefStorageKey(SELECTED_LIST_STORAGE_KEY));
          const isStoredStillValid = stored && loadedLists.some((list) => list.id === stored);
          setSelectedListId(isStoredStillValid ? stored : loadedLists[0].id);
        }
      }
    } catch (err) {
      if (redirectIfAuthError(err)) return;
      setError(err instanceof Error ? err.message : "Failed to load lists");
    } finally {
      setLoadingLists(false);
    }
  }

  useEffect(() => {
    void loadLists();
  }, []);

  useEffect(() => {
    // Persist the selected list so it's remembered next time this page loads
    if (!selectedListId) return;
    window.localStorage.setItem(prefStorageKey(SELECTED_LIST_STORAGE_KEY), selectedListId);
  }, [selectedListId]);

  async function loadFeed() {
    if (!selectedListId) return;

    try {
      setLoadingFeed(true);
      setError(null);

      const data = await getListFeed(selectedListId, { limit: DEFAULT_LIMIT });
      setItems(data.items ?? []);
      setHasMore(data.hasMore ?? false);
    } catch (err) {
      if (redirectIfAuthError(err)) return;
      setError(err instanceof Error ? err.message : "Failed to load list feed");
    } finally {
      setLoadingFeed(false);
    }
  }

  useEffect(() => {
    void loadFeed();
  }, [selectedListId]);

  // re-fetch at least as many items as are already loaded, so a
  // background refresh doesnt collapse how far youve scrolled, also
  // avoids unmounting FeedView (and the player) on every watch/unwatch click
  async function refreshItems() {
    if (!selectedListId) return;

    try {
      const data = await getListFeed(selectedListId, {
        limit: Math.max(items.length, DEFAULT_LIMIT),
      });
      setItems(data.items ?? []);
      setHasMore(data.hasMore ?? false);
    } catch (err) {
      if (redirectIfAuthError(err)) return;
      setError(err instanceof Error ? err.message : "Failed to load list feed");
    }
  }

  async function loadMore() {
    if (!selectedListId) return;

    try {
      const data = await getListFeed(selectedListId, {
        offset: items.length,
        limit: DEFAULT_LIMIT,
      });
      setItems((prev) => [...prev, ...(data.items ?? [])]);
      setHasMore(data.hasMore ?? false);
    } catch (err) {
      if (redirectIfAuthError(err)) return;
      setError(err instanceof Error ? err.message : "Failed to load more videos");
    }
  }

  async function handleSetWatched(videoId: string, watched: boolean) {
    try {
      // Clear any earlier toggle failure so a successful retry doesn't
      // leave a stale error banner behind
      setError(null);

      if (watched) {
        await markVideoWatched(videoId);
      } else {
        await markVideoUnwatched(videoId);
      }

      await refreshItems();
    } catch (err) {
      if (redirectIfAuthError(err)) return;
      setError(err instanceof Error ? err.message : "Failed to update watched state");
    }
  }

  return (
    <main>
      <h1>Lists</h1>
      <p>Pick a list to watch a queue of its videos.</p>

      {loadingLists && <Spinner label="Loading lists..." />}
      {error && <ErrorText>{error}</ErrorText>}
      {refreshPaused && <RefreshPausedNotice />}

      {!loadingLists && !error && lists.length === 0 && (
        <p>
          You don&apos;t have any lists yet. <Link to="/settings/lists">Create one</Link>
        </p>
      )}

      {!loadingLists && lists.length > 0 && (
        <>
          <div style={{ margin: "1rem 0" }}>
            <label>
              Select list:{" "}
              <select
                value={selectedListId ?? ""}
                onChange={(event) => setSelectedListId(event.target.value)}
              >
                {lists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {list.name}
                  </option>
                ))}
              </select>
            </label>{" "}
            <Link to="/settings/lists">Create new list</Link>
          </div>

          {loadingFeed && <Spinner label="Loading feed..." />}

          {!loadingFeed && items.length === 0 && refreshing && (
            <Spinner label="Fetching your videos, this may take a moment the first time..." />
          )}

          {!loadingFeed && (
            <FeedView
              items={items}
              onSetWatched={handleSetWatched}
              storageKey={selectedListId ? `betterYtTv.selectedVideoId.list.${selectedListId}` : ""}
              hasMore={hasMore}
              onLoadMore={loadMore}
              emptyState={
                <div>
                  <p>No videos available for this list right now.</p>
                  <MutedText style={{ marginTop: "0.5rem" }}>
                    This can happen if the list has no channels yet, a channel&apos;s been
                    unsubscribed from, a channel hasn&apos;t synced yet, or every cached video from
                    its channels is a Short you&apos;ve excluded.
                  </MutedText>
                  <p style={{ marginTop: "1rem" }}>
                    <Link to={`/settings/lists/${selectedListId}`}>Manage this list</Link>
                  </p>
                </div>
              }
            />
          )}
        </>
      )}
    </main>
  );
}
