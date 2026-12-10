export interface OpmlFeed {
  name: string;
  url: string;
  category?: string;
  htmlUrl?: string;
  type?: string;
}

export interface OpmlCategorySummary {
  category: string;
  count: number;
}

/**
 * Normalize a category name:
 * - Nested categories starting with Follow's default "Articles" (e.g. Articles / Tech) become "Tech"
 * - "Videos / Politics" stays "Videos / Politics"
 * - "Audios" becomes "Podcasts"
 */
export function normalizeCategoryName(rawCategory: string): string {
  const trimmed = rawCategory.trim();
  if (!trimmed) return "Uncategorized";

  let parts = trimmed.split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return "Uncategorized";

  if (parts.length > 1 && parts[0].toLowerCase() === "articles") {
    parts = parts.slice(1);
  } else if (parts.length === 1 && parts[0].toLowerCase() === "articles") {
    return "Articles";
  }

  if (parts[0].toLowerCase() === "videos") {
    parts[0] = "Videos";
  } else if (parts[0].toLowerCase() === "audios") {
    parts[0] = "Podcasts";
  } else if (parts[0].toLowerCase() === "notifications") {
    parts[0] = "Notifications";
  }

  return parts.join(" / ");
}

/** Unescape basic XML entities */
function unescapeXml(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

/** Escape basic XML entities */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Regex/stack OPML parser (fallback for Node, tests, or unusual XML) */
export function parseOpmlWithRegex(xmlText: string): OpmlFeed[] {
  const feeds: OpmlFeed[] = [];
  const regex = /<(\/)?outline\b([^>]*?)(\/)?>/gi;
  let match: RegExpExecArray | null;
  const stack: Array<{ type: "folder" | "feed"; name: string }> = [];

  while ((match = regex.exec(xmlText)) !== null) {
    const isClose = Boolean(match[1]);
    const rawAttrs = match[2] || "";
    const isSelfClose = Boolean(match[3]);

    if (isClose) {
      stack.pop();
      continue;
    }

    const attrs: Record<string, string> = {};
    const attrRegex = /([a-zA-Z0-9_:]+)="([^"]*)"/g;
    let am: RegExpExecArray | null;
    while ((am = attrRegex.exec(rawAttrs)) !== null) {
      attrs[am[1].toLowerCase()] = unescapeXml(am[2]);
    }

    const xmlUrl = attrs.xmlurl || attrs.url;
    const title = attrs.title || attrs.text || "Untitled feed";

    if (xmlUrl) {
      const folders = stack.filter((s) => s.type === "folder").map((s) => s.name);
      const rawCat = folders.join("/");
      feeds.push({
        name: title.trim(),
        url: xmlUrl.trim(),
        category: normalizeCategoryName(rawCat),
        htmlUrl: attrs.htmlurl?.trim(),
        type: attrs.type?.trim() || "rss"
      });
      if (!isSelfClose) {
        stack.push({ type: "feed", name: title });
      }
    } else {
      if (!isSelfClose) {
        stack.push({ type: "folder", name: title.trim() });
      }
    }
  }

  return feeds;
}

/**
 * Parse an OPML 1.0 / 2.0 file.
 * Uses DOMParser in the browser for platform-consistent XML handling; falls back to the regex/stack parser in Node.js or if DOMParser fails.
 */
export function parseOpml(xmlText: string): OpmlFeed[] {
  const cleanXml = xmlText.replace(/^\uFEFF/, "").trim(); // strip UTF-8 BOM
  if (!cleanXml) return [];

  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(cleanXml, "text/xml");
      if (!doc.querySelector("parsererror")) {
        const feeds: OpmlFeed[] = [];
        const walk = (node: Element, folderStack: string[]): void => {
          for (const child of Array.from(node.children)) {
            if (child.tagName.toLowerCase() !== "outline") continue;

            const xmlUrl = child.getAttribute("xmlUrl") || child.getAttribute("xmlurl") || child.getAttribute("url");
            const text = child.getAttribute("text") || child.getAttribute("title") || "Untitled feed";
            const htmlUrl = child.getAttribute("htmlUrl") || child.getAttribute("htmlurl") || undefined;
            const type = child.getAttribute("type") || "rss";

            if (xmlUrl) {
              feeds.push({
                name: text.trim(),
                url: xmlUrl.trim(),
                category: normalizeCategoryName(folderStack.join("/")),
                htmlUrl: htmlUrl?.trim(),
                type: type.trim()
              });
            } else {
              walk(child, [...folderStack, text.trim()]);
            }
          }
        };

        const body = doc.querySelector("body") || doc.documentElement;
        if (body) {
          walk(body, []);
        }

        if (feeds.length > 0) return feeds;
      }
    } catch {
      // fall back to the regex parser
    }
  }

  return parseOpmlWithRegex(cleanXml);
}

/**
 * Export the current feed list as standard OPML 2.0 XML
 */
export function exportOpml(
  feeds: Array<{ name: string; url: string; category?: string; htmlUrl?: string; type?: string }>,
  title = "Home Pages Subscriptions"
): string {
  const now = new Date().toUTCString();

  // group by category
  const groups = new Map<string, typeof feeds>();
  for (const feed of feeds) {
    const cat = feed.category?.trim() || "Uncategorized";
    const list = groups.get(cat) ?? [];
    list.push(feed);
    groups.set(cat, list);
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${escapeXml(title)}</title>`,
    `    <dateCreated>${now}</dateCreated>`,
    "  </head>",
    "  <body>"
  ];

  for (const [category, items] of groups.entries()) {
    lines.push(`    <outline text="${escapeXml(category)}" title="${escapeXml(category)}">`);
    for (const item of items) {
      const escapedName = escapeXml(item.name || "Untitled feed");
      const escapedUrl = escapeXml(item.url);
      const htmlAttr = item.htmlUrl ? ` htmlUrl="${escapeXml(item.htmlUrl)}"` : "";
      const typeAttr = ` type="${escapeXml(item.type || "rss")}"`;
      lines.push(`      <outline text="${escapedName}" title="${escapedName}" xmlUrl="${escapedUrl}"${htmlAttr}${typeAttr} />`);
    }
    lines.push("    </outline>");
  }

  lines.push("  </body>");
  lines.push("</opml>");
  return lines.join("\n");
}
