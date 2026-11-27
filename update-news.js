import fs from 'fs';
import Parser from 'rss-parser';

const parser = new Parser({ timeout: 10000 });
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Curated RSS Sources (Safe, public feeds)
const FEEDS = {
  local: [
    'https://patch.com/feeds/aol/illinois/naperville',
    'https://www.dailyherald.com/rss/feed/?feed=news_dupage',
    'https://www.naperville.il.us/rss/'
  ],
  regional: [
    'https://www.wbez.org/rss',
    'https://capitolnewsillinois.com/feed/'
  ],
  national: [
    'https://feeds.npr.org/1001/rss.xml',
    'https://moxie.foxnews.com/google-publisher/latest.xml'
  ]
};

async function summarizeStory(title, snippet, source) {
  if (!GEMINI_API_KEY) return snippet?.slice(0, 180) + '...' || 'Click headline for full coverage.';
  
  const prompt = `Write a neutral, original 2-sentence news summary (max 35 words) for a morning briefing. Do not copy phrasing verbatim.
Source: ${source}
Headline: ${title}
Snippet: ${snippet || ''}`;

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
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || snippet?.slice(0, 180) + '...';
  } catch {
    return snippet?.slice(0, 180) + '...' || 'Click headline for full coverage.';
  }
}

async function fetchCategory(urls, limit = 7) {
  const collected = [];
  const seenTitles = new Set();

  for (const url of urls) {
    try {
      const feed = await parser.parseURL(url);
      const sourceName = feed.title?.split('-')[0]?.trim() || new URL(url).hostname.replace('www.', '');
      for (const item of feed.items.slice(0, 5)) {
        const cleanTitle = item.title?.trim();
        if (!cleanTitle || seenTitles.has(cleanTitle.toLowerCase())) continue;
        seenTitles.add(cleanTitle.toLowerCase());

        const summary = await summarizeStory(cleanTitle, item.contentSnippet || item.content, sourceName);
        collected.push({
          title: cleanTitle,
          source: sourceName,
          url: item.link,
          summary
        });
        if (collected.length >= limit) break;
      }
    } catch (err) {
      console.warn(`Skipped feed ${url}:`, err.message);
    }
    if (collected.length >= limit) break;
  }
  return collected;
}

async function run() {
  // Format today's date in Central Time (America/Chicago)
  const now = new Date();
  const chicagoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now);
  const displayDate = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  }).format(now);

  console.log(`Building edition for ${displayDate} (${chicagoDate})...`);

  const [local, regional, national] = await Promise.all([
    fetchCategory(FEEDS.local, 7),
    fetchCategory(FEEDS.regional, 7),
    fetchCategory(FEEDS.national, 7)
  ]);

  // Load existing archive
  let db = { editions: [] };
  if (fs.existsSync('news-data.json')) {
    db = JSON.parse(fs.readFileSync('news-data.json', 'utf8'));
  }

  // Remove duplicate entry if re-run on same day, then prepend today's edition
  db.editions = db.editions.filter(e => e.id !== chicagoDate);
  db.editions.unshift({
    id: chicagoDate,
    dateLabel: displayDate,
    publishedAt: '6:00 AM CT',
    local,
    regional,
    national
  });

  // Keep up to 365 days in news-data.json (homepage automatically renders top 5, archive renders the rest)
  db.editions = db.editions.slice(0, 365);
  db.lastUpdated = now.toISOString();

  fs.writeFileSync('news-data.json', JSON.stringify(db, null, 2));
  console.log('Successfully updated news-data.json');
}

run();
