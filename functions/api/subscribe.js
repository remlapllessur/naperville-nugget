export async function onRequestPost(context) {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  };

  try {
    const contentType = context.request.headers.get('content-type') || '';
    let email = '';

    if (contentType.includes('application/json')) {
      const body = await context.request.json();
      email = String(body?.email || '').trim().toLowerCase();
    } else {
      const form = await context.request.formData();
      email = String(form.get('email') || '').trim().toLowerCase();
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return new Response(JSON.stringify({ error: 'Please enter a valid email address.' }), {
        status: 400,
        headers: corsHeaders
      });
    }

    const apiKey = context.env.BREVO_API_KEY;
    const listId = Number(context.env.BREVO_LIST_ID || 0);
    if (!apiKey || !listId) {
      return new Response(JSON.stringify({ error: 'Newsletter signup is not configured.' }), {
        status: 500,
        headers: corsHeaders
      });
    }

    const res = await fetch('https://api.brevo.com/v3/contacts', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        email,
        listIds: [listId],
        updateEnabled: true
      })
    });

    if (!res.ok && res.status !== 204) {
      const errText = await res.text().catch(() => '');
      return new Response(JSON.stringify({ error: `Subscription failed (${res.status}).` }), {
        status: 502,
        headers: corsHeaders
      });
    }

    return new Response(JSON.stringify({ ok: true, message: 'Subscribed! Check your inbox for the next 6:00 AM CT briefing.' }), {
      status: 200,
      headers: corsHeaders
    });
  } catch {
    return new Response(JSON.stringify({ error: 'Unable to process subscription right now.' }), {
      status: 500,
      headers: corsHeaders
    });
  }
}
