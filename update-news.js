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

async function verifyLink(url, fallbackUrl) {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': BROWSER_UA }
    });
    if (res.ok) {
      return { ok: true, finalUrl: res.url || url, status: res.status };
    }
    return { ok: false, finalUrl: fallbackUrl, status: res.status };
  } catch (err) {
    return { ok: false, finalUrl: fallbackUrl, status: err.message };
  }
}

function normalizeUrl(rawUrl = '') {
  try {
    const u = new URL(rawUrl.trim());
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
  }
}

function normalizeTitle(title = '') {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60);
}

// Build a lookup of URLs and titles already published in the last 14 editions
function getPreviouslyPublishedSet(db, todayId) {
  const seen = new Set();
  const recentEditions = (db.editions || [])
    .filter(e => e.id !== todayId)
    .slice(0, 14);

  for (const ed of recentEditions) {
    for (const section of ['local', 'regional', 'national']) {
      for (const item of ed[section] || []) {
        if (item.url) seen.add(`url:${normalizeUrl(item.url)}`);
        if (item.title) seen.add(`title:${normalizeTitle(item.title)}`);
      }
    }
  }
  return seen;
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

async function fetchUpcomingEvents(displayDate) {
  // 1. Try Gemini + Google Search grounding first
  if (GEMINI_API_KEY) {
    const prompt = `Today is ${displayDate}. Find 6 real, verified upcoming public events happening in Naperville, Illinois over the next 7 days (concerts, festivals, markets, holiday lights, library programs, theater/North Central College shows, or park district events). Do NOT include news stories, crime reports, or past events.

Return ONLY a valid JSON array of up to 6 objects with these exact keys:
- "title": string (official event name)
- "source": string (organizer or venue name)
- "url": string (direct event or organizer URL in Naperville, or "https://events.positivelynaperville.com/")
- "summary": string (concise 1-line date, time, and Naperville venue/location, max 110 characters)`;

    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`, {
        method: 'POST',
        signal: AbortSignal.timeout(25000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.2 }
        })
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        console.warn(`fetchUpcomingEvents Gemini HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      } else {
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
        const cleaned = rawText.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
        const match = cleaned.match(/\[[\s\S]*\]/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed
              .filter(ev => ev && ev.title && ev.summary)
              .slice(0, 6)
              .map(ev => ({
                title: String(ev.title).trim(),
                source: String(ev.source || 'Naperville Community Calendar').trim(),
                url: String(ev.url || 'https://events.positivelynaperville.com/').trim(),
                summary: String(ev.summary).trim()
              }));
          }
        } else {
          console.warn('fetchUpcomingEvents: Gemini returned no JSON array.');
        }
      }
    } catch (err) {
      console.warn('fetchUpcomingEvents Gemini error:', err.message);
    }
  } else {
    console.warn('fetchUpcomingEvents: GEMINI_API_KEY is missing.');
  }

  // 2. Fallback: Google News RSS search for Naperville events (always fast & free)
  try {
    const query = encodeURIComponent('"Naperville" (events OR "things to do" OR concert OR festival OR market OR library) when:14d');
    const rssUrl = `https://news.google.com/rss/search?q=${query}&hl=en-US&gl=US&ceid=US:en`;
    const feed = await parseFeedSafe(rssUrl);
    const items = (feed.items || []).slice(0, 6).map(item => ({
      title: (item.title || '').replace(/\s*-\s*[^-]+$/, '').trim(),
      source: item.creator || item.source || 'Naperville Events',
      url: item.link || 'https://events.positivelynaperville.com/',
      summary: (item.contentSnippet || item.content || 'Click headline for event details.').replace(/<[^>]*>/g, '').trim().slice(0, 140)
    })).filter(ev => ev.title);
    console.log(`fetchUpcomingEvents RSS fallback returned ${items.length} items.`);
    return items;
  } catch (err) {
    console.warn('fetchUpcomingEvents RSS fallback error:', err.message);
    return [];
  }
}

function buildEventsSection(eventFeedItems = [], localItems = [], maxItems = 6) {
  const eventKeywords = /\b(event|events|festival|fest|concert|market|skate|show|tour|class|workshop|storytime|exhibit|open house|parade|trivia|bingo|fundraiser|5k|run)\b/i;
  const seen = new Set();
  const combined = [...eventFeedItems, ...localItems];
  const results = [];

  for (const item of combined) {
    if (!item || !item.title || !item.url) continue;
    const key = normalizeUrl(item.url);
    if (seen.has(key)) continue;

    const fromDedicatedFeed = eventFeedItems.includes(item);
    const looksLikeEvent = eventKeywords.test(`${item.title} ${item.summary || ''}`);
    if (!fromDedicatedFeed && !looksLikeEvent) continue;

    seen.add(key);
    results.push({
      title: String(item.title).trim(),
      source: String(item.source || 'Local').trim(),
      url: String(item.url).trim(),
      summary: String(item.summary || '').trim()
    });
    if (results.length >= maxItems) break;
  }

  return results;
}

async function summarizeStory(title, snippet, source) {
  const cleanSnippet = (snippet || '').replace(/<[^>]*>/g, '').trim();
  const fallback = cleanSnippet ? cleanSnippet.slice(0, 160) + '...' : 'Click headline for details.';
  if (!GEMINI_API_KEY) return fallback;

  const prompt = `Write a neutral, original 2-sentence news summary (max 35 words) for a morning briefing. Do not copy phrasing verbatim.\nSource: ${source}\nHeadline: ${title}\nSnippet: ${cleanSnippet.slice(0, 400)}`;

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`, {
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

async function fetchRawBuckets(feedList, previouslyPublished, maxPerSource = 5) {
  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;

  return Promise.all(feedList.map(async (entry) => {
    try {
      const feed = await parseFeedSafe(entry.url);
      console.log(`Loaded ${feed.items?.length || 0} items from ${entry.name}`);

      const freshItems = [];
      for (const item of feed.items || []) {
        if (freshItems.length >= maxPerSource) break;
        const title = item.title?.trim() || '';
        const url = item.link || '';
        if (!title || !url) continue;

        // Skip articles older than 14 days
        const rawDate = item.isoDate || item.pubDate;
        if (rawDate) {
          const pubTime = new Date(rawDate).getTime();
          if (!isNaN(pubTime) && pubTime < cutoffMs) continue;
        }

        // Skip articles already published in previous editions
        if (
          previouslyPublished.has(`url:${normalizeUrl(url)}`) ||
          previouslyPublished.has(`title:${normalizeTitle(title)}`)
        ) {
          continue;
        }

        freshItems.push({
          title,
          source: entry.name,
          url,
          snippet: item.contentSnippet || item.content || ''
        });
      }

      return freshItems;
    } catch (err) {
      console.warn(`Skipped ${entry.name} (${entry.url}):`, err.message);
      return [];
    }
  }));
}

function interleaveBuckets(buckets, limit, maxRounds = 4, globalSeen = new Set()) {
  const picks = [];

  for (let round = 0; round < maxRounds && picks.length < limit; round++) {
    for (const bucket of buckets) {
      const item = bucket[round];
      if (!item || !item.title) continue;

      const urlKey = `url:${normalizeUrl(item.url)}`;
      const titleKey = `title:${normalizeTitle(item.title)}`;
      if (globalSeen.has(urlKey) || globalSeen.has(titleKey)) continue;

      globalSeen.add(urlKey);
      globalSeen.add(titleKey);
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

  let db = { editions: [] };
  if (fs.existsSync('news-data.json')) {
    db = JSON.parse(fs.readFileSync('news-data.json', 'utf8'));
  }

  if (process.env.GITHUB_EVENT_NAME === 'schedule' && (db.editions || []).some(e => e.id === chicagoDate)) {
    console.log(`Skipping backup scheduled run: edition for ${chicagoDate} is already published.`);
    process.exit(0);
  }

  const previouslyPublished = getPreviouslyPublishedSet(db, chicagoDate);
  console.log(`Loaded ${previouslyPublished.size / 2} historical story keys for deduplication.`);

  const [localBuckets, regionalBuckets, nationalBuckets, geminiEvents] = await Promise.all([
    fetchRawBuckets(FEEDS.local, previouslyPublished, 5),
    fetchRawBuckets(FEEDS.regional, previouslyPublished, 5),
    fetchRawBuckets(FEEDS.national, previouslyPublished, 5),
    fetchUpcomingEvents(displayDate)
  ]);

  const todaySeen = new Set();
  const rawLocal = interleaveBuckets(localBuckets, 8, 4, todaySeen);
  const rawRegional = interleaveBuckets(regionalBuckets, 8, 4, todaySeen);
  const rawNational = interleaveBuckets(nationalBuckets, 8, 4, todaySeen);

  const [local, regional, national] = await Promise.all([
    summarizeList(rawLocal),
    summarizeList(rawRegional),
    summarizeList(rawNational)
  ]);

  const editionEvents = geminiEvents.length > 0
    ? geminiEvents.slice(0, 6)
    : buildEventsSection([], local, 6);

  db.editions = db.editions.filter(e => e.id !== chicagoDate);
  db.editions.unshift({
    id: chicagoDate,
    dateLabel: displayDate,
    publishedAt: '6:00 AM CT',
    local,
    regional,
    national,
    events: editionEvents,
  });

  db.editions = db.editions.slice(0, 365);
  db.lastUpdated = now.toISOString();

  const linkChecks = [
    { name: 'Metra BNSF', url: 'https://metra.com/train-lines/bnsf', fallback: 'https://metra.com/' },
    { name: 'Metra Tracker', url: 'https://metra.com/train-tracker', fallback: 'https://metra.com/' }
  ];

  const brokenLinks = [];
  db.links = {};

  for (const link of linkChecks) {
    const result = await verifyLink(link.url, link.fallback);
    if (!result.ok) {
      console.warn(`BROKEN LINK: ${link.name} (${link.url}) -> ${result.status}`);
      brokenLinks.push(`${link.name}: ${link.url} (${result.status})`);
      db.links[link.name] = result.finalUrl;
    } else {
      db.links[link.name] = result.finalUrl;
    }
  }
  fs.writeFileSync('news-data.json', JSON.stringify(db, null, 2));
  console.log(`Successfully updated news-data.json (local: ${local.length}, regional: ${regional.length}, national: ${national.length}, events: ${editionEvents.length})`);
  if (brokenLinks.length > 0) {
    console.warn(`Dashboard link check warning (using fallback URLs):\n${brokenLinks.join('\n')}`);
  }
  process.exit(0);
}

run();
