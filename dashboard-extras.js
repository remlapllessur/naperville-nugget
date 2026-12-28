/* Naperville Nugget clock enhancement. No third-party scripts or API keys. */
(() => {
  // Remove any legacy gas-price card left by an earlier dashboard script.
  document.getElementById('nuggetGas')?.remove();
  const style = document.createElement('style');
  style.textContent = `
    .dashboard-top { grid-template-columns: minmax(160px,.72fr) minmax(0,1.15fr) minmax(0,1fr); }
    .nugget-clock-time { font-size:clamp(1.6rem,2.7vw,2.2rem);font-weight:800;line-height:1.15;font-variant-numeric:tabular-nums;letter-spacing:-.035em; }
    .nugget-clock-date { font-size:.82rem;color:var(--text-muted);margin-top:7px; }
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
})();
