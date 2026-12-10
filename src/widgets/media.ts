import { App, Notice, Setting, TFile, normalizePath, requestUrl, setIcon } from "obsidian";
import { formatRelativeTime, todayIso } from "../utils/date";
import { ensureFolder } from "../utils/vault";
import { addNumberSetting, addPathSetting, addSectionHeading } from "../ui/settingHelpers";
import { renderEmpty } from "../ui/dom";
import { ConfirmModal, PromptModal } from "../ui/modals";
import { parseOpml, exportOpml } from "../utils/opml";
import { WidgetDefinition, clampInt, normalizeWith } from "./types";

export interface CustomFeed {
  name: string;
  url: string;
  category?: string;
  enabled?: boolean;
  htmlUrl?: string;
  type?: string;
}

export type NavStyle = "dropdown" | "tabs";

export interface MediaConfig extends Record<string, unknown> {
  channel: string;
  navStyle: NavStyle;
  limit: number;
  customFeeds: CustomFeed[];
  clipFolder: string;
  showClipper: boolean;
}

const DEFAULTS: MediaConfig = {
  channel: "all",
  navStyle: "dropdown",
  limit: 20,
  customFeeds: [],
  clipFolder: "Clippings",
  showClipper: true
};

export interface MediaItem {
  id: string;
  sourceKey: "custom";
  sourceName: string;
  category?: string;
  title: string;
  author?: string;
  column?: string;
  issue?: string;
  date?: string;
  timestamp: number;
  url: string;
  summary?: string;
  fullHtml?: string;
  thumbnail?: string;
  mediaType?: "article" | "audio" | "video";
}

export interface MediaData {
  ready: boolean;
  items: MediaItem[];
  fetchedAt: number;
  error?: string;
}

// In-memory cache to ensure instant rendering across tab switches
const cacheStore = new Map<string, MediaData>();
const CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes

/** Fetch text over the network with a desktop browser user agent */
async function fetchText(url: string): Promise<string> {
  const response = await requestUrl({
    url,
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9"
    }
  });
  return response.text;
}

// ---- Generic RSS / Atom parsing ---------------------------------------------------

export interface ParseRssOptions {
  category?: string;
}

/** Regex fallback for RSS / Atom (for test environments without DOMParser, or slightly malformed XML) */
export function parseRssWithRegex(xmlText: string, feedName: string, options?: ParseRssOptions): MediaItem[] {
  const items: MediaItem[] = [];
  const category = options?.category;

  // 1. RSS 2.0 items
  const itemMatches = xmlText.match(/<item[\s>][\s\S]*?<\/item>/gi);
  if (itemMatches && itemMatches.length > 0) {
    for (const rawItem of itemMatches) {
      const titleMatch = rawItem.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      let title = titleMatch ? titleMatch[1].trim() : "";
      title = title.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();
      title = title.replace(/<[^>]+>/g, "").trim();

      const linkMatch = rawItem.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
      let link = linkMatch ? linkMatch[1].trim() : "";
      link = link.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();

      if (!title || !link) continue;

      const pubDateMatch = rawItem.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
      const pubDate = pubDateMatch ? pubDateMatch[1].trim() : "";

      const authorMatch = rawItem.match(/<(?:author|dc:creator|creator)[^>]*>([\s\S]*?)<\/(?:author|dc:creator|creator)>/i);
      let author = authorMatch ? authorMatch[1].trim() : "";
      author = author.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();

      const descMatch = rawItem.match(/<description[^>]*>([\s\S]*?)<\/description>/i);
      let desc = descMatch ? descMatch[1].trim() : "";
      desc = desc.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").replace(/<[^>]+>/g, "").slice(0, 150).trim();

      const encodedMatch = rawItem.match(/<(?:content:encoded|content)[^>]*>([\s\S]*?)<\/(?:content:encoded|content)>/i);
      let fullHtml = encodedMatch ? encodedMatch[1].trim() : "";
      fullHtml = fullHtml.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();

      const timestamp = pubDate ? Date.parse(pubDate) : Date.now();
      const dateStr = Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : "";

      // extract enclosure audio/video and thumbnail
      const encMatch = rawItem.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*type=["']([^"']+)["']/i)
        || rawItem.match(/<enclosure[^>]+type=["']([^"']+)["'][^>]*url=["']([^"']+)["']/i);
      const encUrl = encMatch ? (encMatch[1].startsWith("http") ? encMatch[1] : encMatch[2]) : "";
      const encType = encMatch ? (encMatch[1].startsWith("http") ? encMatch[2] : encMatch[1]) : "";

      let mediaType: "article" | "audio" | "video" = "article";
      if (encType.startsWith("audio/") || encUrl.match(/\.(mp3|m4a|aac|ogg)(\?.*)?$/i) || /podcast|audio/i.test(category ?? "") || /podcast/i.test(feedName)) {
        mediaType = "audio";
      } else if (encType.startsWith("video/") || encUrl.match(/\.(mp4|mkv|webm)(\?.*)?$/i) || link.includes("bilibili.com") || link.includes("youtube.com") || /video/i.test(category ?? "")) {
        mediaType = "video";
      }

      let thumbnail: string | undefined;
      const thumbMatch = rawItem.match(/<(?:media:thumbnail|itunes:image)[^>]+(?:url|href)=["']([^"']+)["']/i);
      if (thumbMatch) {
        thumbnail = thumbMatch[1];
      } else if (encType.startsWith("image/") && encUrl) {
        thumbnail = encUrl;
      } else {
        const imgMatch = (fullHtml || desc).match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
        if (imgMatch && !imgMatch[1].includes("emoji") && !imgMatch[1].includes("avatar") && !imgMatch[1].includes(".gif")) {
          thumbnail = imgMatch[1];
        }
      }

      items.push({
        id: `custom:${link}`,
        sourceKey: "custom",
        sourceName: feedName,
        category,
        title,
        author: author || undefined,
        date: dateStr,
        timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        url: link,
        summary: desc || undefined,
        fullHtml: fullHtml || undefined,
        thumbnail,
        mediaType
      });
    }
    return items;
  }

  // 2. Atom entries
  const entryMatches = xmlText.match(/<entry[\s>][\s\S]*?<\/entry>/gi);
  if (entryMatches && entryMatches.length > 0) {
    for (const rawEntry of entryMatches) {
      const titleMatch = rawEntry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      let title = titleMatch ? titleMatch[1].trim() : "";
      title = title.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();
      title = title.replace(/<[^>]+>/g, "").trim();

      const linkMatch = rawEntry.match(/<link[^>]+href=["']([^"']+)["']/i) || rawEntry.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
      const link = linkMatch ? linkMatch[1].trim() : "";

      if (!title || !link) continue;

      const pubMatch = rawEntry.match(/<(?:published|updated)[^>]*>([\s\S]*?)<\/(?:published|updated)>/i);
      const published = pubMatch ? pubMatch[1].trim() : "";

      const authorMatch = rawEntry.match(/<name[^>]*>([\s\S]*?)<\/name>/i) || rawEntry.match(/<author[^>]*>([\s\S]*?)<\/author>/i);
      let author = authorMatch ? authorMatch[1].trim() : "";
      author = author.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();

      const contentMatch = rawEntry.match(/<content[^>]*>([\s\S]*?)<\/content>/i);
      let fullHtml = contentMatch ? contentMatch[1].trim() : "";
      fullHtml = fullHtml.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();

      const summaryMatch = rawEntry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
      let summary = summaryMatch ? summaryMatch[1].trim() : "";
      summary = summary.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").replace(/<[^>]+>/g, "").slice(0, 150).trim();
      if (!summary && fullHtml) {
        summary = fullHtml.replace(/<[^>]+>/g, "").slice(0, 150).trim();
      }

      const timestamp = published ? Date.parse(published) : Date.now();
      const dateStr = Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : "";

      let mediaType: "article" | "audio" | "video" = "article";
      if (/podcast|audio/i.test(category ?? "") || /podcast/i.test(feedName)) {
        mediaType = "audio";
      } else if (link.includes("bilibili.com") || link.includes("youtube.com") || /video/i.test(category ?? "")) {
        mediaType = "video";
      }

      let thumbnail: string | undefined;
      const imgMatch = (fullHtml || summary).match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
      if (imgMatch && !imgMatch[1].includes("emoji") && !imgMatch[1].includes("avatar") && !imgMatch[1].includes(".gif")) {
        thumbnail = imgMatch[1];
      }

      items.push({
        id: `custom:${link}`,
        sourceKey: "custom",
        sourceName: feedName,
        category,
        title,
        author: author || undefined,
        date: dateStr,
        timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        url: link,
        summary: summary || undefined,
        fullHtml: fullHtml || undefined,
        thumbnail,
        mediaType
      });
    }
  }

  return items;
}

/** Parse a generic RSS 2.0 / Atom feed */
export function parseRssArticles(xmlText: string, feedName: string, options?: ParseRssOptions): MediaItem[] {
  const category = options?.category;
  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const xml = parser.parseFromString(xmlText, "text/xml");
      if (!xml.querySelector("parsererror")) {
        const items: MediaItem[] = [];

        // 1. RSS 2.0 (<item>)
        const rssItems = Array.from(xml.querySelectorAll("item"));
        if (rssItems.length > 0) {
          for (const el of rssItems) {
            let title = el.querySelector("title")?.textContent?.trim() ?? "";
            title = title.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();
            title = title.replace(/<[^>]+>/g, "").trim();

            const link = el.querySelector("link")?.textContent?.trim() ?? "";
            const pubDate = el.querySelector("pubDate")?.textContent?.trim() ?? "";
            const author = el.querySelector("author, creator")?.textContent?.trim()
              || Array.from(el.children).find((c) => c.localName === "creator")?.textContent?.trim()
              || "";
            const desc = el.querySelector("description")?.textContent?.replace(/<[^>]+>/g, "").slice(0, 150) ?? "";

            // extract full text from the feed (content:encoded or content)
            const encodedNode = Array.from(el.children).find((c) => c.localName === "encoded" || c.tagName.toLowerCase().endsWith(":encoded") || c.tagName.toLowerCase() === "content");
            const fullHtml = encodedNode?.textContent?.trim() || "";

            if (!title || !link) continue;
            const timestamp = pubDate ? Date.parse(pubDate) : Date.now();
            const dateStr = Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : "";

            const enclosure = el.querySelector("enclosure");
            const encType = enclosure?.getAttribute("type") || "";
            const encUrl = enclosure?.getAttribute("url") || "";

            let mediaType: "article" | "audio" | "video" = "article";
            if (encType.startsWith("audio/") || encUrl.match(/\.(mp3|m4a|aac|ogg)(\?.*)?$/i) || /podcast|audio/i.test(category ?? "") || /podcast/i.test(feedName)) {
              mediaType = "audio";
            } else if (encType.startsWith("video/") || encUrl.match(/\.(mp4|mkv|webm)(\?.*)?$/i) || link.includes("bilibili.com") || link.includes("youtube.com") || /video/i.test(category ?? "")) {
              mediaType = "video";
            }

            let thumbnail: string | undefined;
            const mediaThumb = el.querySelector("media\\:thumbnail, thumbnail")?.getAttribute("url")
              || el.querySelector("media\\:content[medium='image']")?.getAttribute("url")
              || el.querySelector("itunes\\:image")?.getAttribute("href");
            if (mediaThumb) {
              thumbnail = mediaThumb;
            } else if (encType.startsWith("image/") && encUrl) {
              thumbnail = encUrl;
            } else {
              const imgMatch = (fullHtml || desc).match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
              if (imgMatch && !imgMatch[1].includes("emoji") && !imgMatch[1].includes("avatar") && !imgMatch[1].includes(".gif")) {
                thumbnail = imgMatch[1];
              }
            }

            items.push({
              id: `custom:${link}`,
              sourceKey: "custom",
              sourceName: feedName,
              category,
              title,
              author: author || undefined,
              date: dateStr,
              timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
              url: link,
              summary: desc || undefined,
              fullHtml: fullHtml || undefined,
              thumbnail,
              mediaType
            });
          }
          if (items.length > 0) return items;
        }

        // 2. Atom (<entry>)
        const atomEntries = Array.from(xml.querySelectorAll("entry"));
        for (const el of atomEntries) {
          let title = el.querySelector("title")?.textContent?.trim() ?? "";
          title = title.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/g, "$1").trim();
          title = title.replace(/<[^>]+>/g, "").trim();

          const linkEl = el.querySelector("link");
          const link = linkEl?.getAttribute("href") || linkEl?.textContent?.trim() || "";
          const published = el.querySelector("published, updated")?.textContent?.trim() ?? "";
          const author = el.querySelector("author name, author")?.textContent?.trim() ?? "";
          const contentEl = el.querySelector("content");
          const fullHtml = contentEl?.textContent?.trim() || "";
          const summary = el.querySelector("summary")?.textContent?.replace(/<[^>]+>/g, "").slice(0, 150)
            || fullHtml.replace(/<[^>]+>/g, "").slice(0, 150)
            || "";

          if (!title || !link) continue;
          const timestamp = published ? Date.parse(published) : Date.now();
          const dateStr = Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : "";

          let mediaType: "article" | "audio" | "video" = "article";
          if (/podcast|audio/i.test(category ?? "") || /podcast/i.test(feedName)) {
            mediaType = "audio";
          } else if (link.includes("bilibili.com") || link.includes("youtube.com") || /video/i.test(category ?? "")) {
            mediaType = "video";
          }

          let thumbnail: string | undefined;
          const imgMatch = (fullHtml || summary).match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
          if (imgMatch && !imgMatch[1].includes("emoji") && !imgMatch[1].includes("avatar") && !imgMatch[1].includes(".gif")) {
            thumbnail = imgMatch[1];
          }

          items.push({
            id: `custom:${link}`,
            sourceKey: "custom",
            sourceName: feedName,
            category,
            title,
            author: author || undefined,
            date: dateStr,
            timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
            url: link,
            summary: summary || undefined,
            fullHtml: fullHtml || undefined,
            thumbnail,
            mediaType
          });
        }

        if (items.length > 0) return items;
      }
    } catch {
      // DOMParser failed, fallback to regex
    }
  }

  return parseRssWithRegex(xmlText, feedName, options);
}

// ---- Data loading and scheduling ----------------------------------------------------

// per-feed in-memory cache
interface FeedCacheEntry {
  items: MediaItem[];
  fetchedAt: number;
}
const feedCacheStore = new Map<string, FeedCacheEntry>();
const FEED_CACHE_TTL_MS = 30 * 60 * 1000; // 30-minute per-feed cache

const DISK_CACHE_FILE = "media-cache.json";
let isDiskCacheLoaded = false;
let diskSaveTimer: number | null = null;

function stripItemForCache(item: MediaItem): MediaItem {
  return {
    id: item.id,
    sourceKey: item.sourceKey,
    sourceName: item.sourceName,
    category: item.category,
    title: item.title,
    author: item.author,
    column: item.column,
    issue: item.issue,
    date: item.date,
    timestamp: item.timestamp,
    url: item.url,
    summary: item.summary ? item.summary.slice(0, 300) : undefined,
    thumbnail: item.thumbnail,
    mediaType: item.mediaType
  };
}

/** Load the persisted disk cache from .obsidian/plugins/home-pages-en/media-cache.json for an instant cold start */
export async function loadDiskCache(app: App): Promise<void> {
  try {
    if (!app?.vault?.adapter) return;
    const configDir = app.vault.configDir;
    if (!configDir) return;
    const cachePath = normalizePath(`${configDir}/plugins/home-pages-en/${DISK_CACHE_FILE}`);
    if (!(await app.vault.adapter.exists(cachePath))) return;

    const text = await app.vault.adapter.read(cachePath);
    const parsed = JSON.parse(text) as {
      feedCache?: Array<[string, FeedCacheEntry]>;
      lastMediaData?: Record<string, MediaData>;
    };

    if (Array.isArray(parsed.feedCache)) {
      for (const [url, entry] of parsed.feedCache) {
        if (url && entry?.items && !feedCacheStore.has(url)) {
          feedCacheStore.set(url, entry);
        }
      }
    }
    if (parsed.lastMediaData && typeof parsed.lastMediaData === "object") {
      for (const [key, data] of Object.entries(parsed.lastMediaData)) {
        if (!cacheStore.has(key) && data?.items) {
          cacheStore.set(key, data);
        }
      }
    }
  } catch (err) {
    console.warn("Home Pages: failed to load the feed disk cache", err);
  }
}

/** Write the disk cache now */
export async function saveDiskCacheNow(app: App): Promise<void> {
  try {
    if (!app?.vault?.adapter) return;
    const configDir = app.vault.configDir;
    if (!configDir) return;
    const cacheFolder = normalizePath(`${configDir}/plugins/home-pages-en`);
    const cachePath = normalizePath(`${cacheFolder}/${DISK_CACHE_FILE}`);

    const feedEntries: Array<[string, FeedCacheEntry]> = [];
    for (const [url, entry] of Array.from(feedCacheStore.entries()).slice(-100)) {
      feedEntries.push([
        url,
        {
          fetchedAt: entry.fetchedAt,
          items: entry.items.slice(0, 30).map(stripItemForCache)
        }
      ]);
    }

    const lastMediaMap: Record<string, MediaData> = {};
    for (const [key, data] of Array.from(cacheStore.entries()).slice(-5)) {
      lastMediaMap[key] = {
        ready: data.ready,
        fetchedAt: data.fetchedAt,
        items: data.items.slice(0, 100).map(stripItemForCache)
      };
    }

    const payload = JSON.stringify({
      feedCache: feedEntries,
      lastMediaData: lastMediaMap
    });

    await app.vault.adapter.write(cachePath, payload);
  } catch (err) {
    console.warn("Home Pages: failed to save the feed disk cache", err);
  }
}

/** Debounced write of the disk cache */
export function scheduleSaveDiskCache(app: App): void {
  if (diskSaveTimer !== null) {
    window.clearTimeout(diskSaveTimer);
  }
  diskSaveTimer = window.setTimeout(() => {
    diskSaveTimer = null;
    void saveDiskCacheNow(app);
  }, 2000);
}

/** Synchronously get cached data (memory/disk) for instant rendering */
export function getCachedMediaData(config: MediaConfig): MediaData | null {
  const cacheKey = JSON.stringify({ customFeeds: config.customFeeds });
  const cached = cacheStore.get(cacheKey);
  if (cached && cached.items && cached.items.length > 0) {
    return cached;
  }

  // fallback: assemble from cached individual feeds
  const items: MediaItem[] = [];
  let found = false;
  const enabledFeeds = (Array.isArray(config.customFeeds) ? config.customFeeds : [])
    .filter((feed) => feed.enabled !== false && feed.url?.trim());
  for (const feed of enabledFeeds) {
    const f = feedCacheStore.get(feed.url.trim());
    if (f?.items?.length) {
      items.push(...f.items);
      found = true;
    }
  }

  if (found && items.length > 0) {
    items.sort((a, b) => b.timestamp - a.timestamp);
    const assembled: MediaData = {
      ready: true,
      items,
      fetchedAt: Date.now()
    };
    cacheStore.set(cacheKey, assembled);
    return assembled;
  }

  return null;
}

/** Per-feed request with a 4 s timeout so a slow feed can't block the rest; cleans up its timer */
async function fetchWithTimeout(url: string, timeoutMs = 4000): Promise<string> {
  let timerId: number | undefined;
  try {
    return await Promise.race([
      fetchText(url),
      new Promise<string>((_, reject) => {
        timerId = window.setTimeout(() => reject(new Error(`Request timed out (>${timeoutMs}ms): ${url}`)), timeoutMs);
      })
    ]);
  } finally {
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
    }
  }
}

export interface SyncProgressCallback {
  (completed: number, total: number, currentItems: MediaItem[], isComplete: boolean): void;
}

export interface SyncOptions {
  forceRefresh?: boolean;
  activeChannel?: string;
  onProgress?: SyncProgressCallback;
}

/** Concurrent feed sync with channel priority and progressive first-paint callbacks */
export async function syncMediaData(config: MediaConfig, options: SyncOptions = {}): Promise<MediaData> {
  const { forceRefresh = false, activeChannel = "all", onProgress } = options;
  const cacheKey = JSON.stringify({ customFeeds: config.customFeeds });

  const tasks: Array<{
    id: string;
    sourceKey: "custom";
    priority: number;
    run: () => Promise<MediaItem[]>;
  }> = [];

  // feed tasks (active channel first)
  const enabledFeeds = (Array.isArray(config.customFeeds) ? config.customFeeds : [])
    .filter((feed) => feed.enabled !== false && feed.url?.trim());

  for (const feed of enabledFeeds) {
    let priority = 1;
    if (activeChannel === "custom") {
      priority = 0;
    } else if (activeChannel.startsWith("cat:") && feed.category === activeChannel.slice(4)) {
      priority = 0;
    } else if (activeChannel.startsWith("custom:") && feed.name === activeChannel.slice(7)) {
      priority = 0;
    }

    tasks.push({
      id: `custom:${feed.url.trim()}`,
      sourceKey: "custom",
      priority,
      run: async () => {
        const feedUrl = feed.url.trim();
        const cached = feedCacheStore.get(feedUrl);
        if (!forceRefresh && cached && Date.now() - cached.fetchedAt < FEED_CACHE_TTL_MS) {
          return cached.items;
        }
        try {
          const xml = await fetchWithTimeout(feedUrl, 4000);
          const feedArticles = parseRssArticles(xml, feed.name || "Custom feed", { category: feed.category });
          if (feedArticles.length > 0) {
            feedCacheStore.set(feedUrl, { items: feedArticles, fetchedAt: Date.now() });
          }
          return feedArticles;
        } catch (err) {
          console.warn(`Home Pages: failed to load feed [${feed.name}]`, err);
          if (cached?.items?.length) return cached.items;
          return [];
        }
      }
    });
  }

  const total = tasks.length;
  if (total === 0) {
    const emptyResult: MediaData = { ready: false, items: [], fetchedAt: Date.now() };
    cacheStore.set(cacheKey, emptyResult);
    onProgress?.(0, 0, [], true);
    return emptyResult;
  }

  // sort: the active channel's tasks run first
  tasks.sort((a, b) => a.priority - b.priority);

  const itemsMap = new Map<string, MediaItem>();
  const existingCache = cacheStore.get(cacheKey);
  if (existingCache?.items) {
    for (const it of existingCache.items) {
      itemsMap.set(it.id, it);
    }
  }

  let completed = 0;
  const CONCURRENCY = 10;
  let taskIndex = 0;

  const workers = Array.from({ length: Math.min(CONCURRENCY, total) }, async () => {
    while (taskIndex < total) {
      const currentTask = tasks[taskIndex++];
      try {
        const newItems = await currentTask.run();
        for (const item of newItems) {
          itemsMap.set(item.id, item);
        }
      } catch {
        // Safe worker catch
      } finally {
        completed++;
        const currentSorted = Array.from(itemsMap.values()).sort((a, b) => b.timestamp - a.timestamp);
        onProgress?.(completed, total, currentSorted, completed === total);
      }
    }
  });

  await Promise.all(workers);

  const finalItems = Array.from(itemsMap.values()).sort((a, b) => b.timestamp - a.timestamp);
  const result: MediaData = {
    ready: finalItems.length > 0,
    items: finalItems,
    fetchedAt: Date.now()
  };

  cacheStore.set(cacheKey, result);
  return result;
}

export async function loadMediaData(config: MediaConfig, forceRefresh = false): Promise<MediaData> {
  const cacheKey = JSON.stringify({ customFeeds: config.customFeeds });
  if (!forceRefresh) {
    const cached = cacheStore.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached;
    }
  }
  return await syncMediaData(config, { forceRefresh });
}

function renderSkeleton(container: HTMLElement, count = 4): HTMLElement {
  const skeletonWrap = container.createDiv({ cls: "hp-media-skeleton" });
  for (let i = 0; i < count; i++) {
    const item = skeletonWrap.createDiv({ cls: "hp-media-skeleton-item" });
    const content = item.createDiv({ cls: "hp-media-skeleton-content" });
    content.createDiv({ cls: "hp-media-skeleton-line" });
    content.createDiv({ cls: "hp-media-skeleton-line is-short" });
    if (i % 2 === 0) {
      item.createDiv({ cls: "hp-media-skeleton-thumb" });
    }
  }
  return skeletonWrap;
}

// ---- One-click clip to an Obsidian note ------------------------------------------------

/** Convert HTML into readable Markdown */
export function htmlToMarkdown(html: string): string {
  let containerHtml = html;
  const detailMatch = html.match(/<div[^>]+id=["']detailContent["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)
    || html.match(/<div[^>]+(?:id=["']js_content["']|class=["'][^"']*rich_media_content[^"']*["'])[^>]*>([\s\S]*?)<\/div>/i)
    || html.match(/<div[^>]+class=["'](?:doc-html-content|news_content|content)["'][^>]*>([\s\S]*?)<\/div>/i)
    || html.match(/<div[^>]+id=["']detail["'][^>]*>([\s\S]*?)<\/div>/i);
  if (detailMatch) {
    containerHtml = detailMatch[1];
  }

  containerHtml = containerHtml
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>/gi, "")
    .replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, "")
    .replace(/<div class=["'](?:xl_ewm|sharebox|wp_top)["'][\\s\\S]*?<\/div>/gi, "");

  let md = containerHtml
    .replace(/<p[^>]*>/gi, "\n\n")
    .replace(/<\/p>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
    .replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
    // handles standard src and lazy-loaded data-src images
    .replace(/<img[^>]+(?:data-src|src)=["']([^"']+)["'][^>]*>/gi, "\n\n![]($1)\n\n")
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, "\n> $1\n")
    .replace(/<[^>]+>/g, "");

  md = md
    .replace(/&emsp;/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

  return md.split("\n").map((line) => line.trim()).filter(Boolean).join("\n\n");
}

/** Clip one article into the vault */
export async function clipArticleToVault(app: App, item: MediaItem, folderName: string): Promise<string> {
  const folder = folderName.trim() || "Clippings";
  await ensureFolder(app, folder);

  const safeTitle = item.title.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 60);
  const targetPath = normalizePath(`${folder}/${safeTitle}.md`);

  let bodyMd = "";
  // 1. If the feed carries full HTML (content:encoded), convert it offline first so a failed fetch doesn't matter
  if (item.fullHtml && item.fullHtml.trim().length > 100) {
    bodyMd = htmlToMarkdown(item.fullHtml);
  } else {
    try {
      const rawHtml = await fetchText(item.url);
      bodyMd = htmlToMarkdown(rawHtml);
    } catch (err) {
      console.warn("Home Pages: couldn't fetch the article body; using the summary", err);
      bodyMd = item.summary || `> (Couldn't fetch the full text automatically; use the link below to read the original.)\n\n[Read the original](${item.url})`;
    }
  }

  const tags = ["clipping", item.sourceName];

  const frontmatter = [
    "---",
    `title: "${item.title.replace(/"/g, '\\"')}"`,
    `source: "${item.sourceName}"`,
    item.column ? `column: "${item.column}"` : null,
    item.issue ? `issue: "${item.issue}"` : null,
    item.author ? `author: "${item.author.replace(/"/g, '\\"')}"` : null,
    `url: "${item.url}"`,
    item.date ? `published: "${item.date}"` : null,
    `clipped_at: "${todayIso()}"`,
    "tags:",
    ...tags.map((t) => `  - ${t}`),
    "---",
    "",
    `# ${item.title}`,
    "",
    `> **Source**: ${item.sourceName}${item.issue ? ` · ${item.issue}` : ""}${item.column ? ` · [${item.column}]` : ""}${item.author ? ` · **Author**: ${item.author}` : ""}`,
    `> **Published**: ${item.date || "unknown"}`,
    `> **Original**: [${item.url}](${item.url})`,
    "",
    "---",
    "",
    bodyMd
  ].filter((line) => line !== null).join("\n");

  const existing = app.vault.getAbstractFileByPath(targetPath);
  if (existing instanceof TFile) {
    await app.vault.modify(existing, frontmatter);
  } else {
    await app.vault.create(targetPath, frontmatter);
  }

  return targetPath;
}

// ---- Widget definition ----------------------------------------------------------------

export const mediaWidget: WidgetDefinition<MediaConfig> = {
  kind: "media",
  name: "Feed reader",
  description: "RSS / Atom reader with OPML import and export, and one-click clipping of articles into notes.",
  icon: "newspaper",
  accent: "#dc2626",
  defaultSize: { w: 6, h: 7 },
  defaultConfig: () => ({ ...DEFAULTS, customFeeds: [] }),
  normalizeConfig: (raw) => {
    const config = normalizeWith(DEFAULTS, raw);
    config.limit = clampInt(config.limit, 5, 200, DEFAULTS.limit);
    config.navStyle = config.navStyle === "tabs" ? "tabs" : "dropdown";
    config.channel = typeof config.channel === "string" && config.channel ? config.channel : "all";
    config.clipFolder = config.clipFolder?.trim() || DEFAULTS.clipFolder;
    config.customFeeds = (Array.isArray(config.customFeeds) ? config.customFeeds : []).map((feed) => ({
      name: String(feed?.name ?? "").trim(),
      url: String(feed?.url ?? "").trim(),
      category: String(feed?.category ?? "").trim() || undefined,
      enabled: feed?.enabled !== false,
      htmlUrl: typeof feed?.htmlUrl === "string" ? feed.htmlUrl.trim() : undefined,
      type: typeof feed?.type === "string" ? feed.type.trim() : undefined
    })).filter((feed) => feed.url);
    return config;
  },

  async render(body, ctx) {
    const { app, config } = ctx;

    // 1. Restore the disk cache on first load
    if (!isDiskCacheLoaded) {
      isDiskCacheLoaded = true;
      await loadDiskCache(app);
    }
    if (!ctx.isAlive()) return;

    // 2. Check the memory cache: if present, render it immediately
    const initialCached = getCachedMediaData(config);
    let currentItems: MediaItem[] = initialCached?.items ? [...initialCached.items] : [];
    let isInitialLoad = currentItems.length === 0;

    const updateSubtitle = (time: number, issue?: string): void => {
      const issueStr = issue ? ` · ${issue}` : "";
      const timeStr = time ? formatRelativeTime(time) : "just now";
      ctx.setSubtitle(`Updated ${timeStr}${issueStr}`);
    };

    if (currentItems.length > 0) {
      updateSubtitle(initialCached?.fetchedAt || Date.now());
    } else {
      ctx.setSubtitle("Fetching the latest articles…");
    }

    // 3. Header actions: refresh button (spins) and a shortcut to the clip folder
    let refreshBtnEl: HTMLElement | null = null;
    refreshBtnEl = ctx.addHeaderAction("refresh-cw", "Refresh articles", () => {
      new Notice("Refreshing feeds…", 2000);
      startSync(true);
    });

    if (config.showClipper && config.clipFolder.trim()) {
      ctx.addHeaderAction("folder", `Open clip folder (${config.clipFolder})`, (event) => {
        void ctx.openPath(config.clipFolder, { event });
      });
    }

    ctx.registerInterval(() => {
      startSync(true);
    }, 60 * 60 * 1000);

    const wrap = body.createDiv({ cls: "hp-media" });

    // thin gradient progress bar along the top
    const progressTrack = wrap.createDiv({ cls: `hp-media-progress-track${isInitialLoad ? "" : " is-done"}` });
    const progressFill = progressTrack.createDiv({ cls: "hp-media-progress-fill" });

    let searchKeyword = "";
    const batchSize = Math.max(config.limit || 20, 20);
    let visibleCount = batchSize;

    // toolbar (channel picker + live search)
    const toolbar = wrap.createDiv({ cls: "hp-media-toolbar" });
    let selectEl: HTMLSelectElement | null = null;
    let tabsEl: HTMLElement | null = null;

    if (config.navStyle === "dropdown") {
      const selectWrap = toolbar.createDiv({ cls: "hp-media-select-wrap" });
      selectEl = selectWrap.createEl("select", { cls: "dropdown hp-media-channel-select" });
      selectEl.addEventListener("change", () => {
        if (selectEl) {
          visibleCount = batchSize;
          config.channel = selectEl.value;
          void ctx.saveConfig({ channel: selectEl.value });
          renderListItems();
        }
      });
    } else {
      tabsEl = toolbar.createDiv({ cls: "hp-media-tabs" });
    }

    const searchWrap = toolbar.createDiv({ cls: "hp-media-search-wrap" });
    const searchInput = searchWrap.createEl("input", {
      cls: "hp-media-search",
      attr: { type: "search", placeholder: "Search articles / authors / categories...", value: searchKeyword }
    });

    // list container
    const list = wrap.createDiv({ cls: "hp-media-list" });

    // compute channel and category options
    const computeChannelOptions = (items: MediaItem[]): Array<{ key: string; label: string; count: number }> => {
      const options: Array<{ key: string; label: string; count: number }> = [
        { key: "all", label: "All feeds", count: items.length }
      ];

      const customItems = items.filter((i) => i.sourceKey === "custom");
      const catCounts = new Map<string, number>();
      for (const item of customItems) {
        const cat = item.category || "Uncategorized";
        catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
      }

      if (catCounts.size >= 2) {
        options.push({ key: "custom", label: "All feeds", count: customItems.length });
        for (const [catName, count] of catCounts.entries()) {
          options.push({ key: `cat:${catName}`, label: `📁 ${catName}`, count });
        }
      } else if (customItems.length > 0) {
        options.push({ key: "custom", label: "All feeds", count: customItems.length });
      }

      const customFeedNames = Array.from(new Set(customItems.map((i) => i.sourceName)));
      if (customFeedNames.length > 0 && customFeedNames.length <= 25) {
        for (const name of customFeedNames) {
          const count = customItems.filter((i) => i.sourceName === name).length;
          options.push({ key: `custom:${name}`, label: `↳ ${name}`, count });
        }
      }

      return options;
    };

    const renderToolbarOptions = (): void => {
      const options = computeChannelOptions(currentItems);

      if (selectEl) {
        selectEl.empty();
        for (const opt of options) {
          const optionEl = selectEl.createEl("option", {
            value: opt.key,
            text: `${opt.label} (${opt.count})`
          });
          if (config.channel === opt.key) {
            optionEl.selected = true;
          }
        }
      } else if (tabsEl) {
        tabsEl.empty();
        for (const opt of options) {
          const pill = tabsEl.createEl("button", {
            cls: `hp-media-pill${config.channel === opt.key ? " is-active" : ""}`,
            text: opt.label,
            attr: { type: "button" }
          });
          if (opt.count > 0) {
            pill.createSpan({ cls: "hp-media-pill-count", text: String(opt.count) });
          }
          pill.addEventListener("click", () => {
            config.channel = opt.key;
            visibleCount = batchSize;
            void ctx.saveConfig({ channel: opt.key });
            renderToolbarOptions();
            renderListItems();
          });
        }
      }
    };

    const renderListItems = (): void => {
      list.empty();

      let items = currentItems;
      // channel filter
      if (config.channel !== "all") {
        if (config.channel === "custom") {
          items = items.filter((item) => item.sourceKey === "custom");
        } else if (config.channel.startsWith("cat:")) {
          const targetCat = config.channel.slice("cat:".length);
          items = items.filter((item) => (item.category || "Uncategorized") === targetCat);
        } else if (config.channel.startsWith("custom:")) {
          const feedName = config.channel.slice("custom:".length);
          items = items.filter((item) => item.sourceKey === "custom" && item.sourceName === feedName);
        } else {
          items = items.filter((item) => item.sourceKey === config.channel);
        }
      }

      // keyword filter
      const q = searchKeyword.trim().toLowerCase();
      if (q) {
        items = items.filter((item) =>
          item.title.toLowerCase().includes(q)
          || (item.author && item.author.toLowerCase().includes(q))
          || (item.column && item.column.toLowerCase().includes(q))
          || item.sourceName.toLowerCase().includes(q)
          || (item.category && item.category.toLowerCase().includes(q))
        );
      }

      const totalItemsCount = items.length;
      const displayedItems = items.slice(0, visibleCount);

      if (totalItemsCount === 0) {
        if (isInitialLoad) {
          renderSkeleton(list, 4);
          return;
        }
        renderEmpty(list, {
          icon: "newspaper",
          text: q ? `No articles match "${q}"` : "No articles loaded. Check your connection or refresh.",
          action: q ? undefined : {
            label: "Refresh now",
            onClick: () => {
              startSync(true);
            }
          }
        });
        return;
      }

      for (const item of displayedItems) {
        const row = list.createDiv({ cls: `hp-media-item hp-media-source-${item.sourceKey}` });

        row.addEventListener("click", (e) => {
          const target = e.target as HTMLElement;
          if (target.closest(".hp-media-btn")) return;
          window.open(item.url, "_blank");
        });

        const content = row.createDiv({ cls: "hp-media-content" });

        const titleRow = content.createDiv({ cls: "hp-media-title-row" });
        const badge = titleRow.createSpan({
          cls: `hp-media-badge hp-media-badge-${item.sourceKey}`,
          text: item.sourceName || "Feed"
        });

        if (item.category && item.category !== "Uncategorized") {
          titleRow.createSpan({ cls: "hp-media-badge hp-media-badge-cat", text: item.category });
        }
        if (item.mediaType === "audio") {
          titleRow.createSpan({ cls: "hp-media-badge hp-media-badge-audio", text: "🎙️ Podcast" });
        } else if (item.mediaType === "video") {
          titleRow.createSpan({ cls: "hp-media-badge hp-media-badge-video", text: "🎬 Video" });
        }

        if (item.column) {
          titleRow.createSpan({ cls: "hp-media-column", text: item.column });
        }

        const cleanDisplayTitle = item.title.trim() || "(untitled)";
        titleRow.createSpan({ cls: "hp-media-title", text: cleanDisplayTitle, attr: { title: cleanDisplayTitle } });

        const metaRow = content.createDiv({ cls: "hp-media-meta" });
        if (item.author) {
          metaRow.createSpan({ cls: "hp-media-author", text: `By ${item.author}` });
        }
        if (item.date) {
          metaRow.createSpan({ cls: "hp-media-time", text: item.date });
        }

        // thumbnail (if there's a cover)
        if (item.thumbnail) {
          const thumb = row.createEl("img", {
            cls: "hp-media-thumb",
            attr: { src: item.thumbnail, alt: "Cover", loading: "lazy" }
          });
          thumb.addEventListener("error", () => {
            thumb.remove();
          });
        }

        const actions = row.createDiv({ cls: "hp-media-actions" });

        const openBtn = actions.createEl("button", {
          cls: "hp-media-btn clickable-icon",
          attr: { "aria-label": "Open the original in a new window", title: "Open original" }
        });
        setIcon(openBtn, "external-link");
        openBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          window.open(item.url, "_blank");
        });

        if (config.showClipper) {
          const safeTitle = item.title.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 60);
          const expectedPath = normalizePath(`${config.clipFolder}/${safeTitle}.md`);
          const alreadyClipped = Boolean(app.vault.getAbstractFileByPath(expectedPath));

          const clipBtn = actions.createEl("button", {
            cls: `hp-media-btn clickable-icon hp-media-clip-btn${alreadyClipped ? " is-clipped" : ""}`,
            attr: {
              "aria-label": alreadyClipped ? "Already clipped (click to open)" : "Clip to a note",
              title: alreadyClipped ? `Clipped: ${expectedPath} (click to open)` : "Clip to a note"
            }
          });
          setIcon(clipBtn, alreadyClipped ? "check" : "bookmark-plus");

          clipBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            void (async () => {
              if (alreadyClipped) {
                await ctx.openPath(expectedPath, { event: e });
                return;
              }

              clipBtn.addClass("is-loading");
              try {
                const savedPath = await clipArticleToVault(app, item, config.clipFolder);
                clipBtn.removeClass("is-loading");
                clipBtn.addClass("is-clipped");
                setIcon(clipBtn, "check");
                clipBtn.setAttribute("title", `Clipped: ${savedPath} (click to open)`);
                new Notice(`Clipped: "${item.title}"`, 4000);
              } catch (err) {
                clipBtn.removeClass("is-loading");
                new Notice(`Clip failed: ${err instanceof Error ? err.message : String(err)}`);
              }
            })();
          });
        }
      }

      // end-of-list hint and load more
      const footer = list.createDiv({ cls: "hp-media-footer" });
      if (displayedItems.length < totalItemsCount) {
        const loadMoreBtn = footer.createEl("button", {
          cls: "hp-media-load-more",
          text: `Scroll for more, or click to load more (${displayedItems.length} of ${totalItemsCount})`,
          attr: { type: "button" }
        });
        loadMoreBtn.addEventListener("click", () => {
          visibleCount += batchSize;
          renderListItems();
        });
      } else {
        footer.createSpan({
          cls: "hp-media-footer-end",
          text: `— All ${totalItemsCount} articles shown —`
        });
      }
    };

    // load more when scrolled to the bottom
    let isAutoLoading = false;
    list.addEventListener("scroll", () => {
      if (isAutoLoading) return;
      const { scrollTop, scrollHeight, clientHeight } = list;
      if (scrollTop + clientHeight >= scrollHeight - 60) {
        let totalCount = currentItems.length;
        if (config.channel !== "all") {
          if (config.channel === "custom") {
            totalCount = currentItems.filter((i) => i.sourceKey === "custom").length;
          } else if (config.channel.startsWith("cat:")) {
            const targetCat = config.channel.slice("cat:".length);
            totalCount = currentItems.filter((i) => (i.category || "Uncategorized") === targetCat).length;
          } else if (config.channel.startsWith("custom:")) {
            const feedName = config.channel.slice("custom:".length);
            totalCount = currentItems.filter((i) => i.sourceKey === "custom" && i.sourceName === feedName).length;
          } else {
            totalCount = currentItems.filter((i) => i.sourceKey === config.channel).length;
          }
        }
        if (visibleCount < totalCount) {
          isAutoLoading = true;
          visibleCount += batchSize;
          renderListItems();
          window.setTimeout(() => { isAutoLoading = false; }, 120);
        }
      }
    });

    searchInput.addEventListener("input", () => {
      searchKeyword = searchInput.value;
      visibleCount = batchSize;
      renderListItems();
    });

    // initial render
    renderToolbarOptions();
    if (isInitialLoad) {
      renderSkeleton(list, 4);
    } else {
      renderListItems();
    }

    // background sync (stale-while-revalidate, streaming results in progressively)
    let isSyncing = false;
    let syncThrottleTimer: number | null = null;

    const startSync = (forceRefresh = false): void => {
      if (isSyncing) return;
      isSyncing = true;
      refreshBtnEl?.addClass("is-spinning");
      progressTrack.removeClass("is-done");
      progressFill.setCssProps({ "--hp-media-progress": "4%" });

      void syncMediaData(config, {
        forceRefresh,
        activeChannel: config.channel,
        onProgress: (completed, total, latestItems, isComplete) => {
          if (!ctx.isAlive()) return;
          const pct = Math.min(100, Math.round((completed / Math.max(1, total)) * 100));
          progressFill.setCssProps({ "--hp-media-progress": `${pct}%` });

          // while showing the skeleton, render the first batch as soon as it arrives
          if (isInitialLoad && latestItems.length > 0) {
            isInitialLoad = false;
            currentItems = latestItems;
            renderToolbarOptions();
            renderListItems();
          } else if (!isInitialLoad && !isComplete && latestItems.length > currentItems.length) {
            if (syncThrottleTimer === null) {
              syncThrottleTimer = window.setTimeout(() => {
                syncThrottleTimer = null;
                if (!ctx.isAlive()) return;
                currentItems = latestItems;
                renderToolbarOptions();
                renderListItems();
              }, 600);
            }
          }

          if (isComplete) {
            if (syncThrottleTimer !== null) {
              window.clearTimeout(syncThrottleTimer);
              syncThrottleTimer = null;
            }
            isSyncing = false;
            refreshBtnEl?.removeClass("is-spinning");
            progressFill.setCssProps({ "--hp-media-progress": "100%" });
            window.setTimeout(() => {
              if (ctx.isAlive()) {
                progressTrack.addClass("is-done");
              }
            }, 400);

            currentItems = latestItems;
            renderToolbarOptions();
            renderListItems();
            updateSubtitle(Date.now());
            scheduleSaveDiskCache(app);
          }
        }
      });
    };

    // start the silent background sync
    startSync(false);
  },

  renderSettings(container, ctx) {
    const { config } = ctx;

    addSectionHeading(container, "Channels and layout");

    new Setting(container).setName("Channel picker")
      .setDesc("A dropdown saves the most space and never wraps; pills scroll in a single row.")
      .addDropdown((dropdown) => dropdown
        .addOptions({ dropdown: "Dropdown (recommended, compact)", tabs: "Scrolling pills (one row)" })
        .setValue(config.navStyle)
        .onChange((value) => ctx.update({ navStyle: value as NavStyle })));

    new Setting(container).setName("Default channel")
      .addDropdown((dropdown) => dropdown
        .addOptions({ all: "All feeds", custom: "Custom feeds" })
        .setValue(config.channel.startsWith("custom:") || config.channel.startsWith("cat:") ? "custom" : config.channel)
        .onChange((value) => ctx.update({ channel: value })));

    addNumberSetting(container, {
      name: "Items per batch",
      desc: "Scrolling to the bottom loads the next batch until every article is shown.",
      value: config.limit,
      min: 5,
      max: 100,
      onChange: (value) => ctx.update({ limit: value })
    });

    addSectionHeading(container, "Clip to notes");
    new Setting(container).setName("Enable clipping")
      .setDesc("Show a clip button next to each article that fetches the text and saves it as a Markdown note.")
      .addToggle((toggle) => toggle.setValue(config.showClipper).onChange((val) => ctx.update({ showClipper: val })));

    addPathSetting(container, ctx.app, {
      name: "Clip folder",
      desc: "Clipped articles are saved here with generated frontmatter.",
      value: config.clipFolder,
      placeholder: "Clippings",
      suggest: { files: false, folders: true },
      onChange: (val) => ctx.update({ clipFolder: val })
    });

    addSectionHeading(container, "RSS / OPML feeds");

    const feeds = (config.customFeeds || []).map((f) => ({ ...f }));
    const commitFeeds = (): void => ctx.update({ customFeeds: feeds.map((f) => ({ ...f })) });

    // OPML import/export toolbar
    const opmlBar = container.createDiv({ cls: "hp-media-opml-toolbar" });

    // helper: confirm an import
    const handleImportedFeeds = (incoming: CustomFeed[]): void => {
      const catCounts = new Map<string, number>();
      for (const item of incoming) {
        const cat = item.category || "Uncategorized";
        catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
      }
      const summary = Array.from(catCounts.entries()).map(([c, n]) => `${c} (${n})`).join(", ");

      new ConfirmModal(ctx.app, {
        title: `Found ${incoming.length} feeds`,
        message: `Categories: ${summary}.\n\nImporting adds them to your current list (duplicate URLs are skipped).`,
        confirmText: "Import all"
      }, () => {
        // merge, de-duplicating by URL
        const existingUrls = new Set(feeds.map((f) => f.url));
        let addedCount = 0;
        for (const item of incoming) {
          if (!existingUrls.has(item.url)) {
            feeds.push({ ...item, enabled: true });
            existingUrls.add(item.url);
            addedCount++;
          }
        }
        commitFeeds();
        ctx.refresh();
        new Notice(`Imported ${addedCount} new feeds`);
      }).open();
    };

    // 1. Import a local OPML file
    const fileInput = opmlBar.createEl("input", {
      attr: { type: "file", accept: ".opml,.xml", style: "display: none;" }
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === "string" ? reader.result : "";
        const parsed = parseOpml(text);
        if (parsed.length === 0) {
          new Notice("No valid OPML feeds found in that file.");
          return;
        }
        handleImportedFeeds(parsed);
      };
      reader.readAsText(file);
    });

    const importFileBtn = opmlBar.createEl("button", {
      cls: "mod-cta hp-opml-btn",
      text: "📥 Import OPML file",
      attr: { type: "button" }
    });
    importFileBtn.addEventListener("click", () => fileInput.click());

    // 2. Paste OPML
    const pasteBtn = opmlBar.createEl("button", {
      cls: "hp-opml-btn",
      text: "📋 Paste OPML",
      attr: { type: "button" }
    });
    pasteBtn.addEventListener("click", () => {
      new PromptModal(ctx.app, {
        title: "Paste OPML XML",
        placeholder: "<?xml version=\"1.0\"?>\n<opml version=\"2.0\">...",
        confirmText: "Parse and import"
      }, (val) => {
        const parsed = parseOpml(val);
        if (parsed.length === 0) {
          new Notice("No valid OPML feeds found.");
          return;
        }
        handleImportedFeeds(parsed);
      }).open();
    });

    // 3. Export OPML
    const exportBtn = opmlBar.createEl("button", {
      cls: "hp-opml-btn",
      text: "📤 Export OPML file",
      attr: { type: "button" }
    });
    exportBtn.addEventListener("click", () => {
      if (feeds.length === 0) {
        new Notice("There are no feeds to export.");
        return;
      }
      const opmlXml = exportOpml(feeds, "Home Pages feeds");
      const blob = new Blob([opmlXml], { type: "application/xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = createEl("a", { attr: { href: url, download: `home-pages-subscriptions-${todayIso()}.opml` } });
      a.click();
      URL.revokeObjectURL(url);
      new Notice(`Exported ${feeds.length} feeds to an OPML file`);
    });

    // collapsible panel per category
    const catGroups = new Map<string, Array<{ feed: CustomFeed; originalIndex: number }>>();
    feeds.forEach((feed, originalIndex) => {
      const cat = feed.category?.trim() || "Uncategorized";
      const list = catGroups.get(cat) ?? [];
      list.push({ feed, originalIndex });
      catGroups.set(cat, list);
    });

    if (feeds.length === 0) {
      container.createEl("p", {
        cls: "hp-setting-tip",
        text: "No feeds yet. Import an OPML file with the buttons above, or use + Add feed below."
      });
    }

    for (const [catName, groupItems] of catGroups.entries()) {
      const groupEl = container.createDiv({ cls: "hp-media-cat-group" });
      const headerEl = groupEl.createDiv({ cls: "hp-media-cat-header" });
      const titleWrap = headerEl.createDiv({ cls: "hp-media-cat-title" });
      titleWrap.createSpan({ text: `📁 ${catName}` });
      titleWrap.createSpan({ cls: "hp-media-cat-badge", text: `${groupItems.length} feeds` });

      const actionsEl = headerEl.createDiv({ cls: "hp-media-cat-actions" });

      // pause/enable all in this group
      const allEnabled = groupItems.every((item) => item.feed.enabled !== false);
      const toggleCatBtn = actionsEl.createEl("button", {
        cls: "hp-opml-btn",
        text: allEnabled ? "Pause all" : "Enable all",
        attr: { type: "button" }
      });
      toggleCatBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nextState = !allEnabled;
        for (const item of groupItems) {
          item.feed.enabled = nextState;
        }
        commitFeeds();
        ctx.refresh();
      });

      // delete the whole category
      const delCatBtn = actionsEl.createEl("button", {
        cls: "hp-opml-btn mod-warning",
        text: "Delete category",
        attr: { type: "button" }
      });
      delCatBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        new ConfirmModal(ctx.app, {
          title: `Delete the category "${catName}"?`,
          message: `This removes all ${groupItems.length} feeds in the category.`,
          confirmText: "Delete",
          danger: true
        }, () => {
          const toRemove = new Set(groupItems.map((item) => item.originalIndex));
          const next = feeds.filter((_, idx) => !toRemove.has(idx));
          feeds.length = 0;
          feeds.push(...next);
          commitFeeds();
          ctx.refresh();
        }).open();
      });

      const bodyEl = groupEl.createDiv({ cls: "hp-media-cat-body" });
      headerEl.addEventListener("click", () => {
        bodyEl.toggleClass("is-collapsed", !bodyEl.hasClass("is-collapsed"));
      });

      // render each feed
      for (const item of groupItems) {
        const row = bodyEl.createDiv({ cls: "hp-setting-row" });
        const setting = new Setting(row);

        setting.addToggle((toggle) => {
          toggle.setTooltip("Enable/pause this feed")
            .setValue(item.feed.enabled !== false)
            .onChange((val) => {
              item.feed.enabled = val;
              commitFeeds();
            });
        });

        setting.addText((t) => t.setPlaceholder("Feed name").setValue(item.feed.name).onChange((v) => {
          item.feed.name = v.trim();
          commitFeeds();
        }));

        setting.addText((t) => t.setPlaceholder("RSS URL").setValue(item.feed.url).onChange((v) => {
          item.feed.url = v.trim();
          commitFeeds();
        }));

        setting.addExtraButton((btn) => btn.setIcon("trash-2").setTooltip("Delete this feed").onClick(() => {
          feeds.splice(item.originalIndex, 1);
          commitFeeds();
          ctx.refresh();
        }));
      }
    }

    const footerBar = container.createDiv({ cls: "hp-media-footer-actions", attr: { style: "display: flex; gap: 8px; margin-top: 12px;" } });
    new Setting(footerBar).addButton((btn) => btn.setButtonText("+ Add feed").onClick(() => {
      feeds.push({ name: "", url: "", category: "Uncategorized", enabled: true });
      commitFeeds();
      ctx.refresh();
    }));

    if (feeds.length > 0) {
      new Setting(footerBar).addButton((btn) => btn.setButtonText("Remove all feeds").setWarning().onClick(() => {
        new ConfirmModal(ctx.app, {
          title: "Remove all feeds?",
          message: `Permanently remove all ${feeds.length} feeds? This can't be undone.`,
          confirmText: "Remove all",
          danger: true
        }, () => {
          feeds.length = 0;
          commitFeeds();
          ctx.refresh();
        }).open();
      }));
    }
  }
};
