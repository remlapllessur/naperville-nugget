import fs from 'fs';
import Parser from 'rss-parser';

const parser = new Parser({
  timeout: 5000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (compatible; NapervilleNuggetBot/1.0; +https://napervillenugget.com)'
  }
});
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const FEEDS = {
  local: [
    'https://patch.com/feeds/aol/illinois/naperville',
    'https://www.positivelynaperville.com/feed/',
    'https://news.google.com/rss/search?q=Naperville+IL+when:2d&hl=en-US&gl=US&ceid=US:en'
  ],
  regional: [
    'https://www.wbez.org/rss',
    'https://capitolnewsillinois.com/feed/',
    'https://abc7chicago.com/feed/',
    'https://wgntv.com/feed/'
  ],
  national: [
    'https://feeds.npr.org/1001/rss.xml',
    'https://feeds.bbci.co.uk/news/world/us_and_canada/rss.xml',
    'https://www.cbsnews.com/latest/rss/main',
    'https://feeds.abcnews.com/abcnews/topstories'
  ],
  events: [
    'https://www.positivelynaperville.com/category/events/feed/',
    'https://patch.com/feeds/aol/illinois/naperville/calendar',
    'https://news.google.com/rss/search?q=Naperville+events+this+week+OR+weekend&hl=en-US&gl=US&ceid=US:en'
  ]
};

async function parseFeedSafe(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(6000),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NapervilleNuggetBot/1.0)' }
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
    ? `Write a concise 1-sentence event preview (max 25 words) including date/location if mentioned. Do not copy phrasing verbatim.\nEvent: ${title}\nDetails: ${cleanSnippet.slice(0, 350)}`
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

async function fetchCategory(urls, limit = 8, isEvent = false) {
  const buckets = await Promise.all(urls.map(async (url) => {
    try {
      const feed = await parseFeedSafe(url);
      const fallbackName = feed.title?.split('-')[0]?.split('|')[0]?.trim() || new URL(url).hostname.replace('www.', '');
      return (feed.items || []).slice(0, 4).map(item => {
        let title = item.title?.trim() || '';
        let source = fallbackName;
        if (url.includes('news.google.com') && title.includes(' - ')) {
          const parts = title.split(' - ');
          source = parts.pop().trim();
          title = parts.join(' - ').trim();
        }
        return {
          title,
          source,
          url: item.link,
          snippet: item.contentSnippet || item.content || ''
        };
      });
    } catch (err) {
      console.warn(`Skipped feed ${url}:`, err.message);
      return [];
    }
  }));

  const rawPicks = [];
  const seenTitles = new Set();
  let round = 0;

  while (rawPicks.length < limit && round < 4) {
    for (const bucket of buckets) {
      const item = bucket[round];
      if (!item || !item.title) continue;
      const key = item.title.toLowerCase().slice(0, 55);
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      rawPicks.push(item);
      if (rawPicks.length >= limit) break;
    }
    round++;
  }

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

  const [local, regional, national, events] = await Promise.all([
    fetchCategory(FEEDS.local, 8, false),
    fetchCategory(FEEDS.regional, 8, false),
    fetchCategory(FEEDS.national, 8, false),
    fetchCategory(FEEDS.events, 6, true)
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
  console.log('Successfully updated news-data.json');
  process.exit(0);
}

run();
