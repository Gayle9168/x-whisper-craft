// Server-only RSS/Atom fetch + parsing + scoring.
// Pure-JS, no native deps (Cloudflare Worker-safe).

export type FeedSource = { url: string; name: string };

export type FeedItem = {
  title: string;
  link: string;
  summary: string;
  image: string | null;
  publishedAt: number; // ms epoch
  source: string;
  score: number;
};

const decodeEntities = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

const stripHtml = (s: string) =>
  decodeEntities(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

const cdataOrText = (s: string) => {
  const m = s.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return decodeEntities(m ? m[1] : s).trim();
};

const matchTag = (xml: string, tag: string): string | null => {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = xml.match(re);
  return m ? m[1] : null;
};

const matchAttr = (xml: string, tag: string, attr: string): string | null => {
  const re = new RegExp(`<${tag}[^>]*\\b${attr}=["']([^"']+)["']`, "i");
  const m = xml.match(re);
  return m ? m[1] : null;
};

const extractImage = (block: string): string | null => {
  const enclosure = matchAttr(block, "enclosure", "url");
  if (enclosure && /\.(png|jpe?g|webp|gif)/i.test(enclosure)) return enclosure;
  const mediaContent = matchAttr(block, "media:content", "url");
  if (mediaContent) return mediaContent;
  const mediaThumb = matchAttr(block, "media:thumbnail", "url");
  if (mediaThumb) return mediaThumb;
  const desc = matchTag(block, "description") || matchTag(block, "content:encoded") || "";
  const img = desc.match(/<img[^>]+src=["']([^"']+)["']/i);
  return img ? img[1] : null;
};

const parseRss = (xml: string, sourceName: string): FeedItem[] => {
  const items: FeedItem[] = [];
  const itemRe = /<item\b[\s\S]*?<\/item>/gi;
  const entryRe = /<entry\b[\s\S]*?<\/entry>/gi;
  const blocks = xml.match(itemRe) ?? xml.match(entryRe) ?? [];
  for (const block of blocks) {
    const title = stripHtml(matchTag(block, "title") ?? "");
    let link =
      cdataOrText(matchTag(block, "link") ?? "") ||
      matchAttr(block, "link", "href") ||
      "";
    link = link.trim();
    const desc =
      matchTag(block, "description") ||
      matchTag(block, "summary") ||
      matchTag(block, "content:encoded") ||
      "";
    const summary = stripHtml(desc).slice(0, 600);
    const pubDate =
      cdataOrText(matchTag(block, "pubDate") ?? "") ||
      cdataOrText(matchTag(block, "published") ?? "") ||
      cdataOrText(matchTag(block, "updated") ?? "");
    const publishedAt = pubDate ? Date.parse(pubDate) || Date.now() : Date.now();
    const image = extractImage(block);
    if (!title || !link) continue;
    items.push({
      title,
      link,
      summary,
      image,
      publishedAt,
      source: sourceName,
      score: 0,
    });
  }
  return items;
};

export async function fetchFeed(src: FeedSource): Promise<FeedItem[]> {
  try {
    const res = await fetch(src.url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; LovableTrendBot/1.0)",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
      },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseRss(xml, src.name);
  } catch {
    return [];
  }
}

// Crude near-dup detection on normalized titles.
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function dedupe(items: FeedItem[]): FeedItem[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const out: FeedItem[] = [];
  for (const it of items) {
    const url = it.link.split("?")[0];
    const titleKey = normalize(it.title).split(" ").slice(0, 8).join(" ");
    if (seenUrls.has(url) || seenTitles.has(titleKey)) continue;
    seenUrls.add(url);
    seenTitles.add(titleKey);
    out.push(it);
  }
  return out;
}

export function filterByKeywords(items: FeedItem[], csv: string): FeedItem[] {
  const kws = csv
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  if (kws.length === 0) return items;
  return items.filter((it) => {
    const hay = `${it.title} ${it.summary}`.toLowerCase();
    return kws.some((k) => hay.includes(k));
  });
}

export function scoreItems(items: FeedItem[]): FeedItem[] {
  const now = Date.now();
  return items
    .map((it) => {
      const ageHours = Math.max(1, (now - it.publishedAt) / 3_600_000);
      // freshness decays, with a small bonus for having an image
      const freshness = 100 / Math.pow(ageHours, 0.6);
      const imageBonus = it.image ? 10 : 0;
      const lenBonus = Math.min(20, (it.summary?.length ?? 0) / 30);
      return { ...it, score: Math.round((freshness + imageBonus + lenBonus) * 10) / 10 };
    })
    .sort((a, b) => b.score - a.score);
}
