import fs from 'fs';

const BREVO_API_KEY = process.env.BREVO_API_KEY;
const BREVO_LIST_ID = Number(process.env.BREVO_LIST_ID || 0);
const SENDER_EMAIL = process.env.NEWSLETTER_FROM_EMAIL || 'editor@napervillenugget.com';
const SENDER_NAME = process.env.NEWSLETTER_FROM_NAME || 'The Naperville Nugget';
const REPLY_TO_EMAIL = process.env.NEWSLETTER_REPLY_TO_EMAIL || SENDER_EMAIL;
const SITE_URL = 'https://napervillenugget.com/';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderListHtml(items = [], limit = 4, emptyText = '') {
  const slice = (Array.isArray(items) ? items : []).slice(0, limit);
  if (!slice.length) {
    return emptyText
      ? `<p style="margin:0 0 12px;color:#64748b;font-size:14px;">${escapeHtml(emptyText)}</p>`
      : '';
  }
  return slice.map(item => `
    <div style="margin:0 0 14px;padding-bottom:12px;border-bottom:1px solid #e2e8f0;">
      <a href="${escapeHtml(item.url || SITE_URL)}" style="color:#0f172a;font-weight:700;font-size:15px;text-decoration:none;">${escapeHtml(item.title)}</a>
      <div style="color:#64748b;font-size:12px;margin-top:2px;">${escapeHtml(item.source || 'Naperville')}</div>
      ${item.summary ? `<p style="margin:5px 0 0;color:#334155;font-size:14px;line-height:1.45;">${escapeHtml(item.summary)}</p>` : ''}
    </div>
  `).join('');
}

function buildEmailHtml(edition, links = {}) {
  const bnsfUrl = links['Metra BNSF'] || 'https://metra.com/train-lines/bnsf';
  const trackerUrl = links['Metra Tracker'] || 'https://metra.com/train-tracker';

  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <div style="max-width:600px;margin:24px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
      <div style="background:#0f172a;color:#ffffff;padding:20px 24px;">
        <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#fbbf24;font-weight:700;">Morning Briefing</div>
        <h1 style="margin:4px 0 0;font-size:22px;">The Naperville Nugget</h1>
        <div style="margin-top:6px;font-size:13px;color:#cbd5e1;">${escapeHtml(edition.dateLabel)} • ${escapeHtml(edition.publishedAt || '6:00 AM CT')}</div>
      </div>

      <div style="padding:22px 24px;">
        <div style="background:#fffbeb;border-left:4px solid #d97706;padding:12px 14px;border-radius:6px;margin-bottom:20px;">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#b45309;margin-bottom:8px;">Upcoming Naperville Events (Next 7 Days)</div>
          ${renderListHtml(edition.events, 3, 'Check city, park district, and library calendars for newly posted listings.')}
        </div>

        <h2 style="margin:0 0 12px;font-size:16px;color:#0f172a;border-bottom:2px solid #0f172a;padding-bottom:6px;">Local Naperville</h2>
        ${renderListHtml(edition.local, 4)}

        <div style="text-align:center;margin:22px 0;">
          <a href="${SITE_URL}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:14px;">
            Read Full Briefing (Regional, Global &amp; Sports)
          </a>
        </div>

        <div style="font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;padding-top:14px;">
          Commute links: <a href="${escapeHtml(bnsfUrl)}" style="color:#0f172a;">Metra BNSF</a> • <a href="${escapeHtml(trackerUrl)}" style="color:#0f172a;">Train Tracker</a>
        </div>
      </div>

      <div style="background:#f1f5f9;padding:14px 24px;font-size:12px;color:#64748b;text-align:center;">
        Morning Sponsor slot available • <a href="${SITE_URL}privacy.html" style="color:#475569;">Privacy &amp; Ads</a>
      </div>
    </div>
  </body>
</html>`;
}

async function alreadySentCampaign(campaignName) {
  const res = await fetch('https://api.brevo.com/v3/emailCampaigns?limit=15&sort=desc', {
    signal: AbortSignal.timeout(10000),
    headers: { 'api-key': BREVO_API_KEY }
  });
  if (!res.ok) return false;
  const data = await res.json();
  return (data.campaigns || []).some(
    c => c.name === campaignName && ['sent', 'queued', 'inProcess'].includes(c.status)
  );
}

async function run() {
  if (!BREVO_API_KEY || !BREVO_LIST_ID) {
    console.log('Skipping newsletter send: BREVO_API_KEY or BREVO_LIST_ID not configured.');
    process.exit(0);
  }

  const db = JSON.parse(fs.readFileSync('news-data.json', 'utf8'));
  const edition = db.editions?.[0];
  if (!edition) {
    console.log('Skipping newsletter send: no edition found in news-data.json.');
    process.exit(0);
  }

  const campaignName = `Nugget ${edition.id}`;

  // 0. Prevent duplicate sends when backup cron or manual run fires
  if (await alreadySentCampaign(campaignName)) {
    console.log(`Skipping newsletter send: campaign "${campaignName}" was already sent.`);
    process.exit(0);
  }

  const subject = `The Naperville Nugget — ${edition.dateLabel}`;
  const htmlContent = buildEmailHtml(edition, db.links || {});

  // 1. Create email campaign in Brevo
  const createRes = await fetch('https://api.brevo.com/v3/emailCampaigns', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: {
      'api-key': BREVO_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      name: campaignName,
      subject,
      sender: { name: SENDER_NAME, email: SENDER_EMAIL },
      replyTo: REPLY_TO_EMAIL,
      type: 'classic',
      htmlContent,
      recipients: { listIds: [BREVO_LIST_ID] }
    })
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Brevo create campaign failed (${createRes.status}): ${errText.slice(0, 300)}`);
  }

  const created = await createRes.json();
  const campaignId = created.id;

  // 2. Send immediately
  const sendRes = await fetch(`https://api.brevo.com/v3/emailCampaigns/${campaignId}/sendNow`, {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: { 'api-key': BREVO_API_KEY }
  });

  if (!sendRes.ok) {
    const errText = await sendRes.text().catch(() => '');
    throw new Error(`Brevo sendNow failed (${sendRes.status}): ${errText.slice(0, 300)}`);
  }

  console.log(`Sent newsletter campaign ${campaignId} for ${edition.id}.`);
  process.exit(0);
}

run().catch(err => {
  console.error(err.message);
  process.exit(1);
});
