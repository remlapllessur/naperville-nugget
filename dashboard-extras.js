/* Naperville Nugget dashboard enhancements. No third-party scripts or API keys. */
(() => {
  const style = document.createElement('style');
  style.textContent = `
    .dashboard-top { grid-template-columns: minmax(160px,.72fr) minmax(0,1.15fr) minmax(0,1fr); }
    .nugget-clock-time { font-size:clamp(1.6rem,2.7vw,2.2rem);font-weight:800;line-height:1.15;font-variant-numeric:tabular-nums;letter-spacing:-.035em; }
    .nugget-clock-date { font-size:.82rem;color:var(--text-muted);margin-top:7px; }
    .nugget-gas { margin-top:14px; }
    .nugget-gas-body { display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap; }
    .nugget-gas-copy {font-size:.86rem;color:var(--text-muted);max-width:660px;}
    .nugget-gas-link {font-size:.83rem;font-weight:700;white-space:nowrap;}
    @media(max-width:900px){.dashboard-top{grid-template-columns:1fr 1fr}.nugget-clock-card{grid-column:1/-1}}
    @media(max-width:600px){.dashboard-top{grid-template-columns:1fr}.nugget-clock-card{grid-column:auto}}
  `;
  document.head.appendChild(style);
  const top = document.querySelector('.dashboard-top');
  if (top && !document.getElementById('nuggetClock')) {
    const card = document.createElement('div');
    card.className = 'dash-card nugget-clock-card';
    card.innerHTML = '<div class="dash-label"><span>Naperville Time</span><span class="live-pill">CENTRAL</span></div><div id="nuggetClock" class="nugget-clock-time" role="timer">--:--:--</div><div id="nuggetClockDate" class="nugget-clock-date"></div>';
    top.prepend(card);
    const clock = card.querySelector('#nuggetClock');
    const date = card.querySelector('#nuggetClockDate');
    const update = () => {
      const now = new Date();
      clock.textContent = new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true}).format(now);
      date.textContent = new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',weekday:'long',month:'long',day:'numeric'}).format(now);
    };
    update();
    setInterval(update,1000);
  }
  const sports = document.getElementById('sportsContent')?.closest('.dash-card');
  if (sports && !document.getElementById('nuggetGas')) {
    const card = document.createElement('section');
    card.id = 'nuggetGas';
    card.className = 'dash-card nugget-gas';
    card.setAttribute('aria-label','Naperville lowest gas prices');
    card.innerHTML = '<div class="dash-label"><span>Lowest Gas Prices in Naperville</span><span class="live-pill">REGULAR</span></div><div class="nugget-gas-body"><p class="nugget-gas-copy">Current station rankings require a verified price feed. Check the latest reported prices and report times on GasBuddy. No unverified prices are displayed here.</p><a class="nugget-gas-link" href="https://<scrubbed-url-domain>/gasprices/illinois/naperville" target="_blank" rel="noopener noreferrer">See 5 cheapest stations ↗</a></div>';
    sports.after(card);
  }
})();
