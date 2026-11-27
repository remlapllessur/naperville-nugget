import fs from 'fs';
import Parser from 'rss-parser';

const parser = new Parser({
  timeout: 12000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (compatible; NapervilleNuggetBot/1.0; +https://napervillenugget.com)'
  }
});
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Diverse, public RSS feeds across Local, Regional/State, and National/Global
const FEEDS = {
  local: [
    'https://patch.com/feeds/aol/illinois/naperville',
    'https://www.positivelynaperville.com/feed/',
    'https://www.naperville.il.us/Rss.aspx',
    'https://news.google.com/rss/search?q=Naperville+IL+when:2d&hl=en-US&gl=US&ceid=US:en'
  ],
  regional: [
    'https://www.wbez.org/rss',
    'https://capitolnewsillinois.com/feed/',
    'https://chicago.suntimes.com/rss/index.xml',
    'https://abc7chicago.com/feed/',
    'https://wgntv.com/feed/'
  ],
  national: [
    'https://feeds.npr.org/1001/rss.xml',
    'https://feeds.bbci.co.uk/news/world/us_and_canada/rss.xml',
    'https://www.cbsnews.com/latest/rss/main',
    'https://feeds.abcnews.com/abcnews/topstories'
  ]
};

async function summarizeStory(title, snippet, source) {
  const cleanSnippet = (snippet || '').replace(/<[^>]*>/g, '').trim();
  if (!GEMINI_API_KEY) return cleanSnippet.slice(0, 180) + '...' || 'Click headline for full coverage.';

  const prompt = `Write a neutral, original 2-sentence news summary (max 35 words) for a morning briefing. Do not copy phrasing verbatim.
Source: ${source}
Headline: ${title}
Snippet: ${cleanSnippet}`;

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 90 }
      })
    });
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || cleanSnippet.slice(0, 180) + '...';
  } catch {
    return cleanSnippet.slice(0, 180) + '...' || 'Click headline for full coverage.';
  }
}

async function fetchCategory(urls, limit = 8) {
  // Fetch all feeds in parallel, then interleave them round-robin for source diversity
  const buckets = await Promise.all(urls.map(async (url) => {
    try {
      const feed = await parser.parseURL(url);
      const fallbackName = feed.title?.split('-')[0]?.split('|')[0]?.trim() || new URL(url).hostname.replace('www.', '');
      return (feed.items || []).slice(0, 4).map(item => {
        // Google News RSS includes the real publisher at the end of the title ("Headline - Daily Herald")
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

  const summarized = [];
  for (const item of rawPicks) {
    const summary = await summarizeStory(item.title, item.snippet, item.source);
    summarized.push({
      title: item.title,
      source: item.source,
      url: item.url,
      summary
    });
  }
  return summarized;
}

async function run() {
  const now = new Date();
  const chicagoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now);
  const displayDate = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  }).format(now);

  console.log(`Building edition for ${displayDate} (${chicagoDate})...`);

  const [local, regional, national] = await Promise.all([
    fetchCategory(FEEDS.local, 8),
    fetchCategory(FEEDS.regional, 8),
    fetchCategory(FEEDS.national, 8)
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
    national
  });

  db.editions = db.editions.slice(0, 365);
  db.lastUpdated = now.toISOString();

  fs.writeFileSync('news-data.json', JSON.stringify(db, null, 2));
  console.log('Successfully updated news-data.json');
}

run();
