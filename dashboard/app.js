// Token Radar v3 dashboard — simple by design: one evidence line, one ranked
// board, detail on click. Model proof lives in its own tab, not on the cover.
// Reads window.RADAR from data.js (written by main.ts from the same board).
const R = window.RADAR;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (v) => v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${Math.round(v)}`;
const pct = (v) => `${Math.round(v * 100)}%`;
const ageFmt = (a) => a === null ? '—' : a < 1 ? `${Math.round(a * 365)}d` : `${a.toFixed(1)}y`;
const V = R.validation;

const state = { tab: 'board', q: '', cat: '', chain: '', lane: '', minTvl: 0, capture: 0.002, budget: 150, sort: 'rank', dir: 1 };
// Farm verdict: your farm captures `capture` of the expected value; net/hour decides.
function verdict(r) {
  const ev = r.implied_value_usd * (state.capture / 100);
  const netHr = (ev - r.planCost) / r.planHours;
  if (r.planCost > state.budget) return ['SKIP', 'over budget', netHr];
  if (netHr >= 25 && r.odds >= 0.25) return ['FARM', `$${netHr.toFixed(0)}/hr net`, netHr];
  if (netHr >= 8) return ['WATCH', `$${netHr.toFixed(0)}/hr net`, netHr];
  return ['SKIP', `$${netHr.toFixed(0)}/hr net`, netHr];
}

function header() {
  $('#top').innerHTML = `
  <div class="brand"><h1><span class="dot">●</span> TOKEN RADAR · v3</h1>
    <div class="meta">snapshot ${R.asOf} · model radar-v3</div></div>
  <div class="strip"><b>${R.total}/${R.total}</b> protocols accounted · <b>${R.watchlist}/${R.watchlist}</b> watchlist ·
    blind miss <b>x${V.blindMiss.toFixed(2)}</b> vs starter x${V.blindStarter.toFixed(2)} ·
    odds AUC <b>${V.oddsBlind.auc.toFixed(2)}</b> · proof in the Model tab</div>`;
}

function hero() {
  return `<div class="hero">
    <h2>Pre-token protocols, ranked by fitted value × token odds</h2>
    <p>${R.boardRows} ranked (${R.watchlist} watchlist + ${R.boardRows - R.watchlist} early) ·
    ${R.liveCount} already trade · ${R.asideCount} set aside with a reason.
    Click a row for its farm plan.</p></div>`;
}

function tabs() {
  const t = [['board', 'Board'], ['model', 'Model'], ['live', 'Live token'], ['aside', 'Set aside']];
  return `<div class="tabs">${t.map(([k, label]) =>
    `<button data-tab="${k}" class="${state.tab === k ? 'on' : ''}">${label}</button>`).join('')}</div>`;
}

function controls() {
  const cats = [...new Set(R.rows.map((r) => r.category))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const opt = (v, cur) => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`;
  const laneBtn = (v, label) => `<button data-lane="${v}" class="${state.lane === v ? 'on' : ''}">${label}</button>`;
  return `<div class="controls">
    <input type="search" id="q" placeholder="Search protocol, category or chain" value="${esc(state.q)}">
    <div class="lanes">${laneBtn('', 'All')}${laneBtn('watchlist', 'Watchlist')}${laneBtn('early', 'Early')}</div>
    <span class="shown" id="shown"></span>
    <details class="more"><summary>More filters</summary><div class="more-grid">
      <label>Category<select id="cat"><option value="">All</option>${cats.map((c) => opt(c, state.cat)).join('')}</select></label>
      <label>Chain<select id="chain"><option value="">All</option>${chains.map((c) => opt(c, state.chain)).join('')}</select></label>
      <label>Min TVL ($M)<input type="number" id="minTvl" min="0" value="${state.minTvl}"></label>
      <label>Your capture of EV <span class="val">${state.capture.toFixed(3)}%</span>
        <input type="range" id="capture" min="0.0005" max="0.05" step="0.0005" value="${state.capture}"></label>
      <label>Max plan cost <span class="val">$${state.budget}</span>
        <input type="range" id="budget" min="5" max="200" step="5" value="${state.budget}"></label>
    </div></details></div>`;
}

function filtered() {
  const q = state.q.toLowerCase();
  const rows = R.rows.filter((r) =>
    (!q || `${r.name} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(q)) &&
    (!state.cat || r.category === state.cat) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.lane || r.lane === state.lane) &&
    r.tvl >= state.minTvl * 1e6);
  const key = state.sort;
  return [...rows].sort((a, b) => {
    const va = key === 'verdict' ? verdict(a)[2] : a[key]; const vb = key === 'verdict' ? verdict(b)[2] : b[key];
    return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * state.dir;
  });
}

function board() {
  const rows = filtered();
  const max = Math.max(...R.rows.map((r) => r.implied_value_usd));
  const th = (label, key, num) => `<th data-sort="${key}" class="${num ? 'num' : ''}">${label}${state.sort === key ? (state.dir > 0 ? ' ↑' : ' ↓') : ''}</th>`;
  const body = rows.map((r) => {
    const [v, why] = verdict(r);
    return `<tr data-slug="${r.slug}">
      <td class="rank">${r.rank}</td>
      <td><span class="name">${esc(r.name)}</span>
        <div class="sub">${esc(r.category)} · ${esc(r.chains.slice(0, 2).join(', '))}${r.lane === 'watchlist' ? ' · <span class="watch">watchlist</span>' : ''}</div></td>
      <td class="num mono">${money(r.tvl)}</td>
      <td class="num mono">${pct(r.odds)}</td>
      <td class="num"><div class="bar"><i style="width:${Math.max(2, (r.implied_value_usd / max) * 100)}%"></i></div>
        <span class="mono">${money(r.implied_value_usd)}</span></td>
      <td><span class="verdict ${v.toLowerCase()}">${v}<small>${why}</small></span></td></tr>`;
  }).join('');
  return `<div class="panel"><table>
    <thead><tr>${th('#', 'rank', 1)}${th('PROTOCOL', 'name')}${th('TVL', 'tvl', 1)}${th('TOKEN ODDS', 'odds', 1)}${th('IMPLIED VALUE', 'implied_value_usd', 1)}${th('FARM?', 'verdict')}</tr></thead>
    <tbody>${body || '<tr><td colspan="6">No protocol matches these filters.</td></tr>'}</tbody></table></div>
    <p class="fine">Implied value = fitted FDV if launched × token odds. Farm verdict assumes your farm
    captures ${state.capture.toFixed(3)}% of it; change that under More filters.</p>`;
}

// Scatter of priced peers (log TVL vs log market cap) with the fitted curve.
function scatter(mark, w = 640, h = 320) {
  const x0 = 6.6, x1 = 11.1, y0 = 5.2, y1 = 11.1, pad = 44;
  const X = (v) => pad + ((v - x0) / (x1 - x0)) * (w - pad - 12);
  const Y = (v) => h - 30 - ((v - y0) / (y1 - y0)) * (h - 52);
  const dots = R.scatter.map(([x, y]) => `<circle cx="${X(x).toFixed(0)}" cy="${Y(y).toFixed(0)}" r="2.4" fill="#4ade80" opacity="0.45"/>`).join('');
  const curveY = (x) => R.curve.a + R.curve.b * x + R.curve.ageCoef * Math.log10(2.5);
  const grid = [7, 8, 9, 10].map((g) => `<text x="${X(g)}" y="${h - 10}" fill="#93a89a" font-size="11" text-anchor="middle">$${g === 9 ? '1B' : g === 8 ? '100M' : g === 7 ? '10M' : '10B'}</text>
    <line x1="${X(g)}" y1="12" x2="${X(g)}" y2="${h - 30}" stroke="#243128"/>`).join('')
    + [6, 8, 10].map((g) => `<text x="${pad - 6}" y="${Y(g) + 4}" fill="#93a89a" font-size="11" text-anchor="end">$${g === 6 ? '1M' : g === 8 ? '100M' : '10B'}</text>`).join('');
  const mk = mark ? `<circle cx="${X(Math.log10(mark.tvl))}" cy="${Y(Math.log10(mark.fdv))}" r="6" fill="none" stroke="#f5c451" stroke-width="2.5"/>
    <text x="${X(Math.log10(mark.tvl)) + 10}" y="${Y(Math.log10(mark.fdv)) - 8}" fill="#f5c451" font-size="12">${esc(mark.name)} FDV ${money(mark.fdv)}</text>` : '';
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Size curve scatter">${grid}${dots}
    <line x1="${X(6.9)}" y1="${Y(curveY(6.9))}" x2="${X(10.6)}" y2="${Y(curveY(10.6))}" stroke="#f5c451" stroke-width="2"/>${mk}</svg>`;
}

function model() {
  const calib = V.calib.map((c) => `<div class="col"><i style="height:${Math.max(4, c.rate * 100)}px"></i>
    <span>${c.bin}<br>${pct(c.rate)} of ${c.n}</span></div>`).join('');
  return `<div class="grid">
    <div class="card"><h3>The size curve</h3>
      <p>Each dot is one of the ${R.pricedPeers} priced peers. The amber line is the Huber fit
      (slope ${R.curve.b.toFixed(2)}): value grows slower than TVL, so a flat 0.25×TVL overvalues giants.</p>
      ${scatter(null)}</div>
    <div>
      <div class="card"><h3>Held-out tests</h3>
        <table><tr><th>Test</th><th class="num">This model</th><th class="num">Starter</th></tr>
        <tr><td>Blind miss, 20 splits</td><td class="num mono">x${V.blindMiss.toFixed(2)}</td><td class="num mono">x${V.blindStarter.toFixed(2)}</td></tr>
        <tr><td>Walk-forward miss</td><td class="num mono">x${V.wfMiss.toFixed(2)}</td><td class="num mono">x${V.wfStarter.toFixed(2)}</td></tr>
        <tr><td>10-fold CV miss</td><td class="num mono">x${V.cvMiss.toFixed(2)}</td><td class="num mono">—</td></tr>
        <tr><td>Odds AUC blind / walk-fwd</td><td class="num mono">${V.oddsBlind.auc.toFixed(2)} / ${V.oddsWf.auc.toFixed(2)}</td><td class="num mono">0.50</td></tr>
        <tr><td>Odds Brier</td><td class="num mono">${V.oddsBlind.brier.toFixed(3)}</td><td class="num mono">${V.oddsBlind.baseBrier.toFixed(3)}</td></tr></table>
        <p>Median miss = typical factor error on protocols the model never saw.</p></div>
      <div class="card" style="margin-top:14px"><h3>Odds calibration</h3>
        <p>Predicted odds vs share that records a token (${R.tokenRecorded} of ${R.total}).</p>
        <div class="calib">${calib}</div></div>
      <div class="card" style="margin-top:14px"><h3>Coverage</h3>
        <table>
        <tr><td>Board (watchlist + early)</td><td class="num mono">${R.boardRows}</td></tr>
        <tr><td>Live token</td><td class="num mono">${R.liveCount}</td></tr>
        <tr><td>Set aside with a reason</td><td class="num mono">${R.asideCount}</td></tr>
        <tr><td><b>Total</b></td><td class="num mono"><b>${R.total} / ${R.total}</b></td></tr></table></div>
    </div></div>`;
}

function laneTable(note, rows, cols) {
  return `<div class="panel"><div class="note">${note}</div><table>
  <thead><tr>${cols.map((c) => `<th class="${c[1] ? 'num' : ''}">${c[0]}</th>`).join('')}</tr></thead>
  <tbody>${rows}</tbody></table></div>`;
}
const live = () => laneTable(`Token already trades, priced by the market. Top ${R.live.length} of ${R.liveCount} by market cap.`,
  R.live.map((r) => `<tr><td class="name">${esc(r.name)}</td><td>${esc(r.category)}</td>
    <td class="num mono">${money(r.tvl)}</td><td class="num mono">${r.mcap ? money(r.mcap) : 'unpriced'}</td></tr>`).join(''),
  [['PROTOCOL'], ['CATEGORY'], ['TVL', 1], ['MARKET CAP', 1]]);
const aside = () => laneTable(`Pre-token, set aside with a reason — never ranked. Largest ${R.aside.length} of ${R.asideCount}.`,
  R.aside.map((r) => `<tr><td class="name">${esc(r.name)}</td><td>${esc(r.category)}</td>
    <td class="num mono">${money(r.tvl)}</td><td class="sub">${esc(r.reason)}</td></tr>`).join(''),
  [['PROTOCOL'], ['CATEGORY'], ['TVL', 1], ['REASON']]);

function detail(r) {
  const [v, why] = verdict(r);
  const ev = r.implied_value_usd * (state.capture / 100);
  const steps = r.farm_steps.map((s, i) => `<tr><td class="rank">${i + 1}</td><td>${esc(s)}</td></tr>`).join('');
  const peers = r.peers.slice(0, 3).map((q) => `<tr><td class="name">${esc(q.name)}</td>
    <td class="num mono">${money(q.tvl)}</td><td class="num mono">${money(q.mcap)}</td>
    <td class="num mono">x${q.mult.toFixed(2)}</td></tr>`).join('');
  $('#detail').innerHTML = `<button class="close" onclick="document.querySelector('#detail').close()">Close</button>
    <div class="eyebrow">#${r.rank} OF ${R.boardRows} · ${r.lane.toUpperCase()}</div>
    <h2>${esc(r.name)}</h2>
    <div class="sub">${esc(r.category)} · ${esc(r.chains.join(', '))} · TVL ${money(r.tvl)} · age ${ageFmt(r.age)} · records no token</div>
    <div class="big3">
      <div><span>Implied value</span><b>${money(r.implied_value_usd)}</b><small>rank range #${r.rankLo}–${r.rankHi}</small></div>
      <div><span>FDV if launched × odds</span><b>${money(r.fdv)} × ${pct(r.odds)}</b><small>category x${r.catMult.toFixed(2)}</small></div>
      <div><span>Farm verdict</span><b class="verdict ${v.toLowerCase()}">${v}</b><small>${why}</small></div>
    </div>
    <h4>Farm plan — ${r.farm_steps.length} steps, costed</h4>
    <table><tbody>${steps}</tbody></table>
    <div class="wf"><span>Plan totals</span><span class="mono">$${r.planCost.toFixed(2)} · ${r.planHours.toFixed(1)} hrs · ${r.planTx} tx</span></div>
    <div class="wf total"><span>Net per hour at ${state.capture.toFixed(3)}% capture (${money(ev)})</span>
      <span class="mono">$${((ev - r.planCost) / r.planHours).toFixed(0)}/hr</span></div>
    <details class="more"><summary>Model detail — size curve and nearest peers</summary>
      ${scatter(r, 800, 280)}
      <table><thead><tr><th>NEAREST PRICED PEER</th><th class="num">TVL</th><th class="num">MARKET CAP</th><th class="num">MCAP/TVL</th></tr></thead>
      <tbody>${peers}</tbody></table>
      <p class="fine">Blind miss x${V.blindMiss.toFixed(2)} vs starter x${V.blindStarter.toFixed(2)};
      walk-forward x${V.wfMiss.toFixed(2)} vs x${V.wfStarter.toFixed(2)}; odds AUC ${V.oddsBlind.auc.toFixed(2)}.
      Plan cost is gas/fees only; capital at risk is the deposit. Exit rule: step 8.</p>
    </details>`;
  $('#detail').showModal();
  $('#detail').scrollTop = 0;
}

function render() {
  header();
  $('#app').innerHTML = hero() + tabs() +
    (state.tab === 'board' ? controls() + board() :
     state.tab === 'model' ? model() : state.tab === 'live' ? live() : aside());
  document.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { state.tab = b.dataset.tab; render(); });
  if (state.tab !== 'board') return;
  $('#shown').textContent = `${filtered().length} shown`;
  const bind = (id, fn) => { const el = $(id); if (el) el.oninput = () => {
    const open = document.querySelector('details.more')?.open;
    fn(el); render();
    if (open) document.querySelector('details.more').open = true;
    const n = $(id); n.focus();
    if (id === '#q') n.setSelectionRange(n.value.length, n.value.length);
  }; };
  bind('#q', (el) => state.q = el.value);
  bind('#cat', (el) => state.cat = el.value);
  bind('#chain', (el) => state.chain = el.value);
  bind('#minTvl', (el) => state.minTvl = Number(el.value) || 0);
  bind('#capture', (el) => state.capture = Number(el.value));
  bind('#budget', (el) => state.budget = Number(el.value));
  document.querySelectorAll('[data-lane]').forEach((b) => b.onclick = () => { state.lane = b.dataset.lane; render(); });
  document.querySelectorAll('th[data-sort]').forEach((th) => th.onclick = () => {
    const k = th.dataset.sort;
    if (state.sort === k) state.dir *= -1; else { state.sort = k; state.dir = k === 'rank' || k === 'name' ? 1 : -1; }
    render();
  });
  document.querySelectorAll('tr[data-slug]').forEach((tr) => tr.onclick = () =>
    detail(R.rows.find((r) => r.slug === tr.dataset.slug)));
}
render();
// Deep links, also how the screenshots are taken: #model, #detail=<slug>
if (location.hash === '#model') { state.tab = 'model'; render(); }
if (location.hash.startsWith('#detail=')) {
  const r = R.rows.find((x) => x.slug === location.hash.slice(8));
  if (r) detail(r);
}
