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

const NON_EVENT_PATTERN = /\b(shooting|shot|killed|killing|murder|homicide|arrest|arrested|charged|crash|collision|fatal|obituary|dies|dead|suspect|police say|sentenced|lawsuit|indicted)\b/i;

function normalizeSource(source = '') {
  return source.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Build a lookup of events published in the last N editions to reduce day-to-day repetition
function getRecentEventHistory(db, todayId, days = 4) {
  const seen = new Set();
  const recentTitles = [];
  const recentEditions = (db.editions || [])
    .filter(e => e.id !== todayId)
    .slice(0, days);

  for (const ed of recentEditions) {
    for (const ev of ed.events || []) {
      if (ev.url) seen.add(`url:${normalizeUrl(ev.url)}`);
      if (ev.title) {
        const key = `title:${normalizeTitle(ev.title)}`;
        if (!seen.has(key)) {
          recentTitles.push(ev.title.trim());
        }
        seen.add(key);
      }
    }
  }
  return { seen, recentTitles: recentTitles.slice(0, 18) };
}

function selectDiverseEvents(candidates = [], recentEventSeen = new Set(), maxItems = 6) {
  const cleaned = [];
  const batchSeen = new Set();

  for (const ev of candidates) {
    if (!ev || !ev.title) continue;
    const title = String(ev.title).trim();
    const summary = String(ev.summary || '').trim();
    if (!title || NON_EVENT_PATTERN.test(`${title} ${summary}`)) continue;

    const url = String(ev.url || 'https://events.positivelynaperville.com/').trim();
    const source = String(ev.source || 'Naperville Community Calendar').trim();
    const titleKey = `title:${normalizeTitle(title)}`;
    const urlKey = `url:${normalizeUrl(url)}`;
    if (batchSeen.has(titleKey) || batchSeen.has(urlKey)) continue;

    batchSeen.add(titleKey);
    batchSeen.add(urlKey);
    cleaned.push({ title, source, url, summary, titleKey, urlKey });
  }

  const picked = [];
  const pickedKeys = new Set();
  const sourceCounts = new Map();

  const tryAdd = (allowRecent, maxPerSource) => {
    for (const ev of cleaned) {
      if (picked.length >= maxItems) break;
      if (pickedKeys.has(ev.titleKey)) continue;

      const isRecent = recentEventSeen.has(ev.titleKey) || recentEventSeen.has(ev.urlKey);
      if (!allowRecent && isRecent) continue;

      const srcKey = normalizeSource(ev.source) || 'other';
      const count = sourceCounts.get(srcKey) || 0;
      if (count >= maxPerSource) continue;

      pickedKeys.add(ev.titleKey);
      sourceCounts.set(srcKey, count + 1);
      picked.push({
        title: ev.title,
        source: ev.source,
        url: ev.url,
        summary: ev.summary
      });
    }
  };

  // Pass 1: fresh events, max 1 per source/venue for maximum diversity
  tryAdd(false, 1);
  // Pass 2: fresh events, allow up to 2 per source if needed
  tryAdd(false, 2);
  // Pass 3: backfill with recent events only if fewer than maxItems fresh events were found
  tryAdd(true, 2);

  return picked;
}

const EVENT_RSS_QUERIES = [
  '"Naperville" (concert OR "live music" OR theater OR symphony OR "North Central College" OR Wentz OR exhibit) when:7d',
  '"Naperville" ("Naperville Public Library" OR "Park District" OR "Naper Settlement" OR "DuPage Children\'s Museum" OR workshop OR storytime) when:7d',
  '"Naperville" (festival OR market OR "Downtown Naperville" OR Riverwalk OR fundraiser OR 5K OR parade OR "things to do") when:7d',
  '"Naperville" ("this weekend" OR "upcoming events" OR "family-friendly" OR trivia OR "open house") when:7d'
];

async function fetchEventsRssFallback(recentEventSeen) {
  const buckets = await Promise.all(EVENT_RSS_QUERIES.map(async (q) => {
    try {
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
      const feed = await parseFeedSafe(rssUrl);
      return (feed.items || []).slice(0, 8).map(item => {
        const rawTitle = (item.title || '').trim();
        const pubMatch = rawTitle.match(/\s+-\s+([^-]+)$/);
        const extractedSource = pubMatch ? pubMatch[1].trim() : '';
        const cleanTitle = rawTitle.replace(/\s+-\s+[^-]+$/, '').trim();
        return {
          title: cleanTitle,
          source: extractedSource || item.creator || item.source || 'Naperville Community',
          url: item.link || 'https://events.positivelynaperville.com/',
          summary: (item.contentSnippet || item.content || 'Click headline for event details.').replace(/<[^>]*>/g, '').trim().slice(0, 140)
        };
      }).filter(ev => ev.title);
    } catch (err) {
      console.warn('fetchEventsRssFallback query error:', err.message);
      return [];
    }
  }));

  // Interleave across the 4 topic buckets before applying diversity selection
  const interleaved = [];
  const maxLen = Math.max(0, ...buckets.map(b => b.length));
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      if (bucket[i]) interleaved.push(bucket[i]);
    }
  }

  const selected = selectDiverseEvents(interleaved, recentEventSeen, 6);
  console.log(`fetchUpcomingEvents RSS fallback returned ${selected.length} diverse items.`);
  return selected;
}

async function fetchUpcomingEvents(displayDate, recentEventHistory = { seen: new Set(), recentTitles: [] }) {
  const { seen: recentEventSeen, recentTitles } = recentEventHistory;
  const avoidBlock = recentTitles.length > 0
    ? `\nDo NOT repeat these recently featured events unless an event is happening today or tomorrow:\n- ${recentTitles.join('\n- ')}\n`
    : '';

  // 1. Try Gemini + Google Search grounding first
  if (GEMINI_API_KEY) {
    const prompt = `Today is ${displayDate}. Find 9 real, verified upcoming public events happening in Naperville, Illinois over the next 7 days.
Diversity requirements:
- Include a varied mix of categories (concerts/live music, library programs, park district/outdoors, theater/North Central College, Naper Settlement or DuPage Children's Museum, Downtown Naperville/Riverwalk, markets, or community fundraisers).
- Use at most 1 event per venue or organizer so the list comes from distinct Naperville sources.
- Do NOT include news stories, crime reports, or past events.${avoidBlock}
Return ONLY a valid JSON array of up to 9 objects with these exact keys:
- "title": string (official event name)
- "source": string (specific organizer or venue name, e.g. "Naperville Public Library", "Wentz Concert Hall", "Naper Settlement")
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
          generationConfig: { temperature: 0.4 }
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
            const diverse = selectDiverseEvents(
              parsed.filter(ev => ev && ev.title && ev.summary),
              recentEventSeen,
              6
            );
            if (diverse.length >= 4) {
              console.log(`fetchUpcomingEvents Gemini returned ${diverse.length} diverse items.`);
              return diverse;
            }
            // Top up with RSS fallback if Gemini returned too few fresh/diverse events
            const fallback = await fetchEventsRssFallback(recentEventSeen);
            return selectDiverseEvents([...diverse, ...fallback], recentEventSeen, 6);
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

  // 2. Fallback: multi-query Google News RSS search for diverse Naperville events
  return fetchEventsRssFallback(recentEventSeen);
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
  const recentEventHistory = getRecentEventHistory(db, chicagoDate, 4);
  console.log(`Loaded ${previouslyPublished.size / 2} historical story keys and ${recentEventHistory.recentTitles.length} recent event titles for deduplication.`);

  const [localBuckets, regionalBuckets, nationalBuckets, geminiEvents] = await Promise.all([
    fetchRawBuckets(FEEDS.local, previouslyPublished, 5),
    fetchRawBuckets(FEEDS.regional, previouslyPublished, 5),
    fetchRawBuckets(FEEDS.national, previouslyPublished, 5),
    fetchUpcomingEvents(displayDate, recentEventHistory)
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
