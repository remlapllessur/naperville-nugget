import fs from 'fs';
import Parser from 'rss-parser';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const parser = new Parser({
  timeout: 6000,
  headers: { 'User-Agent': BROWSER_UA }
});
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const FEEDS = {
  local: [
    { url: 'https://www.nctv17.org/feed/', name: 'NCTV17' },
    { url: 'https://www.positivelynaperville.com/feed/', name: 'Positively Naperville' },
    { url: 'https://patch.com/feeds/aol/illinois/naperville', name: 'Naperville Patch' },
    { url: 'https://wgntv.com/news/naperville/feed/', name: 'WGN-TV' },
    { url: 'https://www.fox32chicago.com/tag/us/il/dupage-county/naperville/feed', name: 'FOX 32 Chicago' },
    { url: 'https://www.dailyherald.com/rss/feed/?feed=community_naperville', name: 'Daily Herald' }
  ],
  regional: [
    { url: 'https://www.wbez.org/rss', name: 'WBEZ Chicago' },
    { url: 'https://capitolnewsillinois.com/feed/', name: 'Capitol News Illinois' },
    { url: 'https://abc7chicago.com/feed/', name: 'ABC7 Chicago' },
    { url: 'https://wgntv.com/feed/', name: 'WGN-TV' }
  ],
  national: [
    { url: 'https://feeds.npr.org/1001/rss.xml', name: 'NPR' },
    { url: 'https://feeds.bbci.co.uk/news/world/us_and_canada/rss.xml', name: 'BBC News' },
    { url: 'https://www.cbsnews.com/latest/rss/main', name: 'CBS News' },
    { url: 'https://feeds.abcnews.com/abcnews/topstories', name: 'ABC News' }
  ]
};

function decodeHtmlEntities(str = '') {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
    .trim();
}

async function parseFeedSafe(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(7000),
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
    }
  });
  if (!res.ok) throw new Error(`Status ${res.status}`);
  const xml = await res.text();
  return parser.parseString(xml);
}

// Fetch real upcoming Naperville events from Positively Naperville's dedicated events portal
async function fetchUpcomingEvents() {
  const now = new Date();
  const sevenDaysOut = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const events = [];
  const seen = new Set();

  const addEvent = (title, url, startDateStr, locationName) => {
    const cleanTitle = decodeHtmlEntities(title);
    if (!cleanTitle || seen.has(cleanTitle.toLowerCase())) return;

    let whenLabel = 'Upcoming in Naperville';
    if (startDateStr) {
      const dt = new Date(startDateStr);
      if (!isNaN(dt.getTime())) {
        if (dt < new Date(now.getTime() - 3 * 60 * 60 * 1000) || dt > sevenDaysOut) return;
        const dayPart = dt.toLocaleDateString('en-US', {
          weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Chicago'
        });
        const timePart = dt.toLocaleTimeString('en-US', {
          hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago'
        });
        whenLabel = `${dayPart} at ${timePart}`;
      }
    }

    const cleanLoc = decodeHtmlEntities(locationName || 'Naperville, IL');
    seen.add(cleanTitle.toLowerCase());
    events.push({
      title: cleanTitle,
      source: 'Positively Naperville Events',
      url: url || 'https://events.positivelynaperville.com/',
      summary: `${whenLabel} • ${cleanLoc}`
    });
  };

  // 1. Try Positively Naperville Events RSS feed first
  try {
    const feed = await parseFeedSafe('https://events.positivelynaperville.com/feed/');
    for (const item of feed.items || []) {
      if (events.length >= 6) break;
      const snippet = (item.contentSnippet || '').replace(/\s+/g, ' ').trim();
      const title = decodeHtmlEntities(item.title || '');
      if (!title || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      events.push({
        title,
        source: 'Positively Naperville Events',
        url: item.link || 'https://events.positivelynaperville.com/',
        summary: snippet ? snippet.slice(0, 140) : 'Click for event time, location & ticket details.'
      });
    }
  } catch (err) {
    console.warn('Events RSS check skipped:', err.message);
  }

  // 2. Parse structured JSON-LD schema.org/Event blocks from events.positivelynaperville.com
  if (events.length < 6) {
    try {
      const res = await fetch('https://events.positivelynaperville.com/', {
        signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': BROWSER_UA, 'Accept': 'text/html' }
      });
      if (res.ok) {
        const html = await res.text();
        const ldMatches = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
        for (const m of ldMatches) {
          if (events.length >= 6) break;
          try {
            const parsed = JSON.parse(m[1].trim());
            const nodes = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
            for (const node of nodes) {
              if (events.length >= 6) break;
              if (node['@type'] === 'Event' || (Array.isArray(node['@type']) && node['@type'].includes('Event'))) {
                const loc = typeof node.location === 'string'
                  ? node.location
                  : (node.location?.name || node.location?.address?.addressLocality || 'Naperville');
                addEvent(node.name, node.url, node.startDate, loc);
              }
            }
          } catch {
            // Skip non-event JSON-LD script blocks
          }
        }
      }
    } catch (err) {
      console.warn('Events HTML schema check skipped:', err.message);
    }
  }

  console.log(`Loaded ${events.length} verified upcoming Naperville events`);
  return events.slice(0, 6);
}

async function summarizeStory(title, snippet, source) {
  const cleanSnippet = (snippet || '').replace(/<[^>]*>/g, '').trim();
  const fallback = cleanSnippet ? cleanSnippet.slice(0, 160) + '...' : 'Click headline for details.';
  if (!GEMINI_API_KEY) return fallback;

  const prompt = `Write a neutral, original 2-sentence news summary (max 35 words) for a morning briefing. Do not copy phrasing verbatim.\nSource: ${source}\nHeadline: ${title}\nSnippet: ${cleanSnippet.slice(0, 400)}`;

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 85 }
      })
    });
    if (!res.ok) return fallback;
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || fallback;
  } catch {
    return fallback;
  }
}

async function fetchRawBuckets(feedList, maxPerSource = 3) {
  return Promise.all(feedList.map(async (entry) => {
    try {
      const feed = await parseFeedSafe(entry.url);
      console.log(`Loaded ${feed.items?.length || 0} items from ${entry.name}`);
      return (feed.items || []).slice(0, maxPerSource).map(item => ({
        title: item.title?.trim() || '',
        source: entry.name,
        url: item.link,
        snippet: item.contentSnippet || item.content || ''
      }));
    } catch (err) {
      console.warn(`Skipped ${entry.name} (${entry.url}):`, err.message);
      return [];
    }
  }));
}

function interleaveBuckets(buckets, limit, maxRounds = 3) {
  const picks = [];
  const seen = new Set();

  for (let round = 0; round < maxRounds && picks.length < limit; round++) {
    for (const bucket of buckets) {
      const item = bucket[round];
      if (!item || !item.title) continue;
      const key = item.title.toLowerCase().slice(0, 55);
      if (seen.has(key)) continue;
      seen.add(key);
      picks.push(item);
      if (picks.length >= limit) break;
    }
  }
  return picks;
}

async function summarizeList(rawPicks) {
  const results = [];
  for (let i = 0; i < rawPicks.length; i += 4) {
    const batch = rawPicks.slice(i, i + 4);
    const done = await Promise.all(batch.map(async (item) => ({
      title: item.title,
      source: item.source,
      url: item.url,
      summary: await summarizeStory(item.title, item.snippet, item.source)
    })));
    results.push(...done);
  }
  return results;
}

async function run() {
  const now = new Date();
  const chicagoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now);
  const displayDate = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  }).format(now);

  console.log(`Building edition for ${displayDate} (${chicagoDate})...`);

  const [localBuckets, regionalBuckets, nationalBuckets, events] = await Promise.all([
    fetchRawBuckets(FEEDS.local, 3),
    fetchRawBuckets(FEEDS.regional, 3),
    fetchRawBuckets(FEEDS.national, 3),
    fetchUpcomingEvents()
  ]);

  const rawLocal = interleaveBuckets(localBuckets, 8, 3);
  const rawRegional = interleaveBuckets(regionalBuckets, 8, 3);
  const rawNational = interleaveBuckets(nationalBuckets, 8, 3);

  const [local, regional, national] = await Promise.all([
    summarizeList(rawLocal),
    summarizeList(rawRegional),
    summarizeList(rawNational)
  ]);

  let db = { editions: [] };
  if (fs.existsSync('news-data.json')) {
    db = JSON.parse(fs.readFileSync('news-data.json', 'utf8'));
  }

  db.editions = db.editions.filter(e => e.id !== chicagoDate);
  db.editions.unshift({
    id: chicagoDate,
    dateLabel: displayDate,
    publishedAt: '6:00 AM CT',
    local,
    regional,
    national,
    events
  });

  db.editions = db.editions.slice(0, 365);
  db.lastUpdated = now.toISOString();

  fs.writeFileSync('news-data.json', JSON.stringify(db, null, 2));
  console.log(`Successfully updated news-data.json (local: ${local.length}, events: ${events.length})`);
  process.exit(0);
}

run();
