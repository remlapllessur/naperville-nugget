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

const NON_EVENT_PATTERN = /\b(shooting|shot|killed|killing|murder|homicide|arrest|arrested|charged|crash|collision|fatal|obituary|dies|dead|suspect|police say|sentenced|lawsuit|indicted|closed|closing)\b/i;
const PROMO_EVENT_PATTERN = /\b(black friday|gift card|holiday specials?|bonus|order by \d|delivered to your door|pick up .* pizza)\b/i;

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSource(source = '') {
  return source
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function addDaysToIsoDate(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function formatShortDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  }).format(dt);
}

function format12HourTime(hhmm) {
  if (!hhmm) return '';
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return '';
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function toChicagoDateAndTime(isoTimestamp) {
  const dt = new Date(isoTimestamp);
  if (Number.isNaN(dt.getTime())) return null;
  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(dt);
  const timeStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(dt);
  return { dateStr, timeStr };
}

const MONTH_INDEX = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

function resolveMonthDayToIso(monthDayText, todayIso) {
  const match = String(monthDayText || '').match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})\b/i);
  if (!match) return null;
  const month = MONTH_INDEX[match[1].slice(0, 3).toLowerCase()];
  const day = Number(match[2]);
  if (!month || !day) return null;

  const [todayY, todayM] = todayIso.split('-').map(Number);
  let year = todayY;
  // Handle year boundaries (e.g. Dec looking at Jan, or Jan looking back at Nov/Dec)
  if (todayM >= 10 && month <= 3) year = todayY + 1;
  else if (todayM <= 2 && month >= 10) year = todayY - 1;

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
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
    const title = decodeHtmlEntities(ev.title);
    const summary = decodeHtmlEntities(ev.summary || '');
    if (!title || NON_EVENT_PATTERN.test(title) || PROMO_EVENT_PATTERN.test(title)) continue;

    const url = String(ev.url || 'https://events.positivelynaperville.com/').trim();
    const source = decodeHtmlEntities(ev.source || 'Naperville Community Calendar');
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

async function fetchLibraryCalendarEvents(todayIso, endIso) {
  try {
    const res = await fetch('https://napervillepl.librarycalendar.com/events/feed/json', {
      signal: AbortSignal.timeout(9000),
      headers: { 'User-Agent': BROWSER_UA }
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data)) return [];

    const events = [];
    for (const ev of data) {
      if (ev.type !== 'lc_event' || !ev.public || !ev.published || !ev.start_date || !ev.title) continue;
      const dateStr = String(ev.start_date).slice(0, 10);
      if (dateStr < todayIso || dateStr > endIso) continue;
      if (NON_EVENT_PATTERN.test(ev.title)) continue;

      const timeStr = format12HourTime(String(ev.start_date).slice(11, 16));
      const branch = ev.branch && typeof ev.branch === 'object'
        ? Object.values(ev.branch)[0]
        : 'Naperville Public Library';
      const parts = [formatShortDate(dateStr), timeStr, branch].filter(Boolean);

      events.push({
        startDate: dateStr,
        title: decodeHtmlEntities(ev.title),
        source: 'Naperville Public Library',
        url: ev.url || 'https://napervillepl.librarycalendar.com/events/upcoming',
        summary: parts.join(' • ')
      });
    }

    events.sort((a, b) => a.startDate.localeCompare(b.startDate));
    console.log(`Calendar [Naperville Public Library]: ${events.length} upcoming events.`);
    return events;
  } catch (err) {
    console.warn('Calendar [Naperville Public Library] error:', err.message);
    return [];
  }
}

async function fetchParkDistrictCalendarEvents(todayIso, endIso) {
  try {
    const [startY, startM] = todayIso.split('-').map(Number);
    const [endY, endM] = endIso.split('-').map(Number);
    const monthsToFetch = [{ year: startY, month: startM }];
    if (endY !== startY || endM !== startM) {
      monthsToFetch.push({ year: endY, month: endM });
    }

    const pages = await Promise.all(monthsToFetch.map(async ({ year, month }) => {
      const url = `https://www.napervilleparks.org/calendar/month/${month}/${year}/`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(9000),
        headers: { 'User-Agent': BROWSER_UA }
      });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      return { year, month, html: await res.text() };
    }));

    const events = [];
    for (const { year, month, html } of pages) {
      const chunks = html.split(/<div class="event-box">/i).slice(1);
      for (const chunk of chunks) {
        const td = chunk.split(/<\/td>/i)[0];
        const dayMatch = td.match(/<span class="cal_num">(\d+)<\/span>/i);
        if (!dayMatch) continue;
        const day = Number(dayMatch[1]);
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (dateStr < todayIso || dateStr > endIso) continue;

        for (const a of td.matchAll(/<a[^>]+href="(\/calendar\/events\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
          const timeMatch = a[2].match(/<strong>([\s\S]*?)<\/strong>/i);
          const timeStr = timeMatch ? decodeHtmlEntities(timeMatch[1].replace(/:\s*$/, '')) : '';
          const title = decodeHtmlEntities(
            a[2].replace(/<strong>[\s\S]*?<\/strong>/i, '').replace(/<[^>]+>/g, ' ')
          );
          if (!title || NON_EVENT_PATTERN.test(title)) continue;

          const parts = [formatShortDate(dateStr), timeStr, 'Naperville Park District'].filter(Boolean);
          events.push({
            startDate: dateStr,
            title,
            source: 'Naperville Park District',
            url: `https://www.napervilleparks.org${a[1]}`,
            summary: parts.join(' • ')
          });
        }
      }
    }

    events.sort((a, b) => a.startDate.localeCompare(b.startDate));
    console.log(`Calendar [Naperville Park District]: ${events.length} upcoming events.`);
    return events;
  } catch (err) {
    console.warn('Calendar [Naperville Park District] error:', err.message);
    return [];
  }
}

async function fetchDowntownNapervilleEvents(todayIso, endIso) {
  try {
    const res = await fetch('https://downtownnaperville.com/events/', {
      signal: AbortSignal.timeout(9000),
      headers: { 'User-Agent': BROWSER_UA }
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const html = await res.text();

    const events = [];
    for (const m of html.matchAll(/<a[^>]+href="(https:\/\/downtownnaperville\.com\/events\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const startMatch = m[2].match(/<span class="date-start">([^<]+)<\/span>/i);
      const endMatch = m[2].match(/<span class="date-end">([^<]+)<\/span>/i);
      const nameMatch = m[2].match(/<span class="name[^"]*">([\s\S]*?)<\/span>/i);
      if (!nameMatch || !startMatch) continue;

      const title = decodeHtmlEntities(nameMatch[1].replace(/<[^>]+>/g, ''));
      if (!title || NON_EVENT_PATTERN.test(title) || PROMO_EVENT_PATTERN.test(title)) continue;

      const startRaw = decodeHtmlEntities(startMatch[1]);
      const endRaw = endMatch ? decodeHtmlEntities(endMatch[1]).replace(/^[-–—]\s*/, '') : '';
      const evStart = resolveMonthDayToIso(startRaw, todayIso);
      const evEnd = endRaw ? (resolveMonthDayToIso(endRaw, todayIso) || evStart) : evStart;
      if (!evStart || !evEnd) continue;
      if (evEnd < todayIso || evStart > endIso) continue;

      const dateLabel = endRaw && evEnd !== evStart
        ? `${startRaw} – ${endRaw}`
        : formatShortDate(evStart);

      events.push({
        startDate: evStart < todayIso ? todayIso : evStart,
        isOngoing: evStart < todayIso,
        title,
        source: 'Downtown Naperville',
        url: m[1],
        summary: `${dateLabel} • Downtown Naperville`
      });
    }

    events.sort((a, b) => Number(a.isOngoing) - Number(b.isOngoing) || a.startDate.localeCompare(b.startDate));
    console.log(`Calendar [Downtown Naperville]: ${events.length} upcoming events.`);
    return events;
  } catch (err) {
    console.warn('Calendar [Downtown Naperville] error:', err.message);
    return [];
  }
}

async function fetchPatchCalendarEvents(todayIso, endIso) {
  try {
    const res = await fetch('https://patch.com/illinois/naperville/calendar', {
      signal: AbortSignal.timeout(9000),
      headers: { 'User-Agent': BROWSER_UA }
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const html = await res.text();
    const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!nextMatch) return [];

    const nextData = JSON.parse(nextMatch[1]);
    const buckets = nextData?.props?.pageProps?.mainContent?.nativeEvents?.events || {};
    const rawEvents = Object.values(buckets).flat();

    const events = [];
    for (const ev of rawEvents) {
      if (!ev || !ev.title || ev.promoted) continue;
      const city = String(ev.address?.city || '').trim();
      if (!/^naperville$/i.test(city)) continue;

      const title = decodeHtmlEntities(ev.title);
      if (!title || NON_EVENT_PATTERN.test(title) || PROMO_EVENT_PATTERN.test(title)) continue;

      const localDt = toChicagoDateAndTime(ev.displayDate);
      if (!localDt) continue;
      if (localDt.dateStr < todayIso || localDt.dateStr > endIso) continue;

      const venue = decodeHtmlEntities(ev.address?.name || '').trim() || 'Naperville Community';
      const url = ev.canonicalUrl
        ? (ev.canonicalUrl.startsWith('http') ? ev.canonicalUrl : `https://patch.com${ev.canonicalUrl}`)
        : 'https://patch.com/illinois/naperville/calendar';
      const parts = [formatShortDate(localDt.dateStr), localDt.timeStr, venue].filter(Boolean);

      events.push({
        startDate: localDt.dateStr,
        title,
        source: venue,
        url,
        summary: parts.join(' • ')
      });
    }

    events.sort((a, b) => a.startDate.localeCompare(b.startDate));
    console.log(`Calendar [Naperville Patch]: ${events.length} upcoming events.`);
    return events;
  } catch (err) {
    console.warn('Calendar [Naperville Patch] error:', err.message);
    return [];
  }
}

async function fetchDuPageChildrensMuseumEvents(todayIso, endIso) {
  try {
    const url = `https://dupagechildrens.org/wp-json/tribe/events/v1/events?per_page=10&start_date=${todayIso}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': BROWSER_UA }
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const data = await res.json();
    const rawEvents = Array.isArray(data?.events) ? data.events : [];

    const events = [];
    for (const ev of rawEvents) {
      if (!ev || !ev.title || !ev.start_date) continue;
      const dateStr = String(ev.start_date).slice(0, 10);
      if (dateStr < todayIso || dateStr > endIso) continue;

      const title = decodeHtmlEntities(ev.title);
      if (!title || NON_EVENT_PATTERN.test(title)) continue;
      const timeStr = format12HourTime(String(ev.start_date).slice(11, 16));
      const parts = [formatShortDate(dateStr), timeStr, "DuPage Children's Museum"].filter(Boolean);

      events.push({
        startDate: dateStr,
        title,
        source: "DuPage Children's Museum",
        url: ev.url || 'https://dupagechildrens.org/events/',
        summary: parts.join(' • ')
      });
    }

    console.log(`Calendar [DuPage Children's Museum]: ${events.length} upcoming events.`);
    return events;
  } catch (err) {
    console.warn("Calendar [DuPage Children's Museum] error:", err.message);
    return [];
  }
}

async function fetchUpcomingEvents(todayIso, recentEventHistory = { seen: new Set(), recentTitles: [] }) {
  const { seen: recentEventSeen } = recentEventHistory;
  const endIso = addDaysToIsoDate(todayIso, 10);

  const buckets = await Promise.all([
    fetchPatchCalendarEvents(todayIso, endIso),
    fetchParkDistrictCalendarEvents(todayIso, endIso),
    fetchDowntownNapervilleEvents(todayIso, endIso),
    fetchLibraryCalendarEvents(todayIso, endIso),
    fetchDuPageChildrensMuseumEvents(todayIso, endIso)
  ]);

  // Interleave across calendars so no single venue dominates the shortlist
  const interleaved = [];
  const maxLen = Math.max(0, ...buckets.map(b => b.length));
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      if (bucket[i]) interleaved.push(bucket[i]);
    }
  }

  const selected = selectDiverseEvents(interleaved, recentEventSeen, 6);
  console.log(`fetchUpcomingEvents selected ${selected.length} verified Naperville calendar events.`);
  return selected;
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

  const [localBuckets, regionalBuckets, nationalBuckets, calendarEvents] = await Promise.all([
    fetchRawBuckets(FEEDS.local, previouslyPublished, 5),
    fetchRawBuckets(FEEDS.regional, previouslyPublished, 5),
    fetchRawBuckets(FEEDS.national, previouslyPublished, 5),
    fetchUpcomingEvents(chicagoDate, recentEventHistory)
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

  const editionEvents = calendarEvents.length > 0
    ? calendarEvents.slice(0, 6)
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
