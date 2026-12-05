// apps/mobile/src/screens/FeedScreen.tsx
//
// The "Feed" bottom tab.
//
// The feed is purely REAL Coin News: individual posts fetched from the same
// Coin News endpoints the dashboard uses (getCoinNewsPosts for the US
// Weekly and Japan Weekly feeds, served by the Sidecoin adapter's
// /v1/coin-news/* proxy), rendered as one timeline.
//
// There is NO mock data on this screen. The previous revision interleaved
// sample Nostr notes and fake encrypted DMs (badged "Mock"); that sample
// stream was removed per the 2026-11-29 de-mock order. A real relay client
// may be added later as an additive feature.

import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { GRAY } from "../theme/colors";
import {
  Badge,
  Body,
  Card,
  Eyebrow,
  Muted,
  Screen,
  SkeletonCard,
  Subtitle,
  Title,
} from "../components/ui";
import {
  getCoinNewsPosts,
  type CoinNewsPost,
} from "../api";

/** A single timeline entry — a real Coin News post. */
interface FeedItem {
  /** Display name of the author. */
  author: string;
  /** Feed the post arrived over. */
  channel: string;
  /** Short, human-readable age. */
  age: string;
  /** Post title. */
  body: string;
}

/** Turn a real Coin News post into a timeline entry. */
function newsToFeedItem(post: CoinNewsPost, feedLabel: string): FeedItem {
  return {
    author: post.author ?? feedLabel,
    channel: `Coin News · ${feedLabel}`,
    age: formatAge(post.created_at),
    body: post.title,
  };
}

/** Human-readable age from a Unix-seconds timestamp. */
function formatAge(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return "—";
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - timestamp);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export function FeedScreen(): React.JSX.Element {
  const [newsItems, setNewsItems] = useState<FeedItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError] = useState<string | null>(null);

  const loadNews = useCallback(async () => {
    setNewsLoading(true);
    setNewsError(null);
    try {
      const [us, japan] = await Promise.all([
        getCoinNewsPosts("us-weekly", { limit: 10 }),
        getCoinNewsPosts("japan-weekly", { limit: 10 }),
      ]);
      setNewsItems([
        ...us.posts.map((post) => newsToFeedItem(post, "US Weekly")),
        ...japan.posts.map((post) => newsToFeedItem(post, "Japan Weekly")),
      ]);
    } catch (e) {
      console.error("[FeedScreen] Failed to load Coin News posts:", e);
      setNewsItems([]);
      setNewsError("Live Coin News posts are unavailable.");
    } finally {
      setNewsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNews();
  }, [loadNews]);

  return (
    <Screen>
      {/* Rebranded SOCIAL (owner order 2026-12-05) — the full Nostr
          client for eCash community engagement ships in a future
          session; the live Coin News stream stays the content for
          now (docs/HANDOFF-SIDECOIN-SOCIAL-REBRAND.md). */}
      <Eyebrow>Social</Eyebrow>
      <Title>Social</Title>
      <Subtitle>
        Live Coin News posts from the US Weekly and Japan Weekly feeds, in one
        continuous scroll.
      </Subtitle>

      {newsLoading ? (
        // Skeleton rows that mirror the feed card shape, so the list does not
        // reflow when the Coin News posts land.
        <View testID="feed-skeleton" style={styles.list}>
          <SkeletonCard lines={2} />
          <SkeletonCard lines={3} />
        </View>
      ) : newsError ? (
        <Muted style={styles.warningText}>{newsError}</Muted>
      ) : null}

      <View style={styles.list}>
        {newsItems.map((item, index) => (
          <Card
            key={`${item.channel}-${item.body.slice(0, 24)}-${index}`}
            tone="surface"
            testID={`feed-item-${index}`}
          >
            <View style={styles.row}>
              <Body style={styles.author}>{item.author}</Body>
              <Badge label="Live" tone="active" />
            </View>

            <View style={styles.tagRow}>
              <Muted style={styles.meta}>
                {item.channel} · {item.age}
              </Muted>
            </View>

            <Body style={styles.body}>{item.body}</Body>
          </Card>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  warningText: {
    // Inter-section spacing comes from the Screen shell's gap (24).
    fontSize: 14,
    color: GRAY[400],
  },
  list: {
    gap: 12,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  author: {
    fontWeight: "700",
  },
  tagRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  meta: {
    fontSize: 14,
    color: GRAY[500],
  },
  body: {
    marginTop: 8,
  },
});
