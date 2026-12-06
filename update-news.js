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
  ],
  events: [
    { url: 'https://www.naperville-lib.org/feed/', name: 'Naperville Public Library' },
    { url: 'https://www.positivelynaperville.com/category/events/feed/', name: 'Positively Naperville' },
    { url: 'https://www.nctv17.org/c/talk-events/feed/', name: 'NCTV17' },
    { url: 'https://downtownnaperville.com/feed/', name: 'Downtown Naperville' }
  ]
};

const EVENT_KEYWORDS = /\b(event|festival|concert|parade|market|holiday|lights|walk|run|5k|workshop|exhibit|performance|show|gala|open house|celebration|storytime|program|tour|fair|fundraiser)\b/i;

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

async function summarizeStory(title, snippet, source, isEvent = false) {
  const cleanSnippet = (snippet || '').replace(/<[^>]*>/g, '').trim();
  const fallback = cleanSnippet ? cleanSnippet.slice(0, 160) + '...' : 'Click headline for details.';
  if (!GEMINI_API_KEY) return fallback;

  const prompt = isEvent
    ? `Write a concise 1-sentence event preview (max 25 words) including date, time, or Naperville location if mentioned. Do not copy phrasing verbatim.\nEvent: ${title}\nDetails: ${cleanSnippet.slice(0, 350)}`
    : `Write a neutral, original 2-sentence news summary (max 35 words) for a morning briefing. Do not copy phrasing verbatim.\nSource: ${source}\nHeadline: ${title}\nSnippet: ${cleanSnippet.slice(0, 400)}`;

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

function interleaveBuckets(buckets, limit, maxRounds = 3, excludeTitles = new Set()) {
  const picks = [];
  const seen = new Set(excludeTitles);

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

async function summarizeList(rawPicks, isEvent = false) {
  const results = [];
  for (let i = 0; i < rawPicks.length; i += 4) {
    const batch = rawPicks.slice(i, i + 4);
    const done = await Promise.all(batch.map(async (item) => ({
      title: item.title,
      source: item.source,
      url: item.url,
      summary: await summarizeStory(item.title, item.snippet, item.source, isEvent)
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

  const [localBuckets, regionalBuckets, nationalBuckets, eventBuckets] = await Promise.all([
    fetchRawBuckets(FEEDS.local, 5),
    fetchRawBuckets(FEEDS.regional, 3),
    fetchRawBuckets(FEEDS.national, 3),
    fetchRawBuckets(FEEDS.events, 3)
  ]);

  const rawLocal = interleaveBuckets(localBuckets, 8, 3);
  const usedLocalKeys = new Set(rawLocal.map(i => i.title.toLowerCase().slice(0, 55)));

  // Pull dedicated events first; if fewer than 4, backfill with event-related local items
  const rawEvents = interleaveBuckets(eventBuckets, 6, 3, usedLocalKeys);
  if (rawEvents.length < 4) {
    const seenEventKeys = new Set([...usedLocalKeys, ...rawEvents.map(i => i.title.toLowerCase().slice(0, 55))]);
    for (const bucket of localBuckets) {
      for (const item of bucket) {
        if (rawEvents.length >= 6) break;
        const key = item.title.toLowerCase().slice(0, 55);
        if (seenEventKeys.has(key)) continue;
        if (EVENT_KEYWORDS.test(`${item.title} ${item.snippet}`)) {
          seenEventKeys.add(key);
          rawEvents.push(item);
        }
      }
    }
  }

  const rawRegional = interleaveBuckets(regionalBuckets, 8, 3);
  const rawNational = interleaveBuckets(nationalBuckets, 8, 3);

  const [local, regional, national, events] = await Promise.all([
    summarizeList(rawLocal, false),
    summarizeList(rawRegional, false),
    summarizeList(rawNational, false),
    summarizeList(rawEvents, true)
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
