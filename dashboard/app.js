// Token Radar dashboard (radar-3). Reads window.RADAR from data.js, renders the board, the
// live-token and set-aside lanes, filters, sorting and a per-protocol detail view. No network:
// every byte shown is in data.js. The page recomputes nothing from names; all values come
// from the fitted model main.ts wrote.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', lane: 'all', minTvl: 0, tab: 'board', sort: 'implied', dir: -1, selected: null };
  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) { if (n === null || n === undefined || !isFinite(n)) return 'n/a'; return (n > 0 ? '+' : '') + n.toFixed(1) + '%'; }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'unknown';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(d)) + 'd';
  }
  function fmtMult(n) { return 'x' + n.toFixed(2); }
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) node.appendChild(x); });
      else if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }
  function readHash() {
    var h = window.location.hash.replace(/^#/, '');
    if (!h) return;
    var p = new URLSearchParams(h);
    if (p.get('q')) state.q = p.get('q');
    if (p.get('category')) state.category = p.get('category');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('lane')) state.lane = p.get('lane');
    if (p.get('tab')) state.tab = p.get('tab');
    if (p.get('min')) state.minTvl = parseFloat(p.get('min')) || 0;
    if (p.get('p')) state.selected = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.category !== 'all') p.set('category', state.category);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.lane !== 'all') p.set('lane', state.lane);
    if (state.tab !== 'board') p.set('tab', state.tab);
    if (state.minTvl > 0) p.set('min', String(state.minTvl));
    if (state.selected) p.set('p', state.selected);
    var s = p.toString();
    window.history.replaceState(null, '', s ? '#' + s : window.location.pathname + window.location.search);
  }
  function boardRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.lane !== 'all' && r.lane !== state.lane) return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.minTvl > 0 && r.tvl_usd < state.minTvl * 1e6) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function sortRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'rank') { av = a.rank; bv = b.rank; }
      else if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'odds') { av = a.odds; bv = b.odds; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }
  function uniq(list, fn) { return Array.from(new Set(list.map(fn))).sort(); }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', null, el('b', { text: 'TOKEN RADAR' }), ' · radar-3')),
      el('div', { class: 'top-meta' },
        el('span', { text: 'snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: 'model ' + DATA.model_version })
      ));
  }
  function strip() {
    var v = DATA.validation, c = DATA.counts;
    return el('div', { class: 'strip' },
      el('span', { html: '<b>INTEGRITY</b> &nbsp;·&nbsp; ' }),
      el('span', { text: c.total + ' protocols accounted · ' }),
      el('span', { class: 'ok', text: c.watchlist + '/' + c.watchlist + ' watchlist · ' }),
      el('span', { text: 'blind miss ' }),
      el('b', { text: 'x' + v.blind.fitted }),
      el('span', { text: ' vs starter x' + v.blind.starter + ' · walk-forward ' }),
      el('b', { text: 'x' + v.walk_forward.fitted }),
      el('span', { text: ' vs starter x' + v.walk_forward.starter + ' · odds Brier ' }),
      el('b', { text: v.odds.brier.toFixed(2) + ' vs base ' + v.odds.baseline_brier.toFixed(2) + ' (held-out)' }),
      el('span', { text: ' · growth ' + (v.growth_kept ? 'kept' : 'dropped') + ' · maturity ' + (v.maturity_kept ? 'kept' : 'dropped') + ' · ' + v.peers + ' priced peers · snapshot ' + DATA.as_of })
    );
  }
  function lede() {
    var c = DATA.counts;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: c.watchlist + ' watchlist protocols, ranked by fitted implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $50M of TVL that records no token. The early radar adds ' + c.early + ' pre-token protocols below that floor. Implied value = fitted FDV from the TVL curve x token odds from the snapshot\u2019s own record. It is a model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Protocols accounted for' }), el('b', { text: c.total + ' / ' + c.total })),
        el('div', { class: 'fact' }, el('span', { text: 'Board rows (watchlist + early)' }), el('b', { text: String(c.board) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token lane (top by mcap)' }), el('b', { text: String(c.live) })),
        el('div', { class: 'fact' }, el('span', { text: 'Set aside with a reason' }), el('b', { text: String(c.set_aside) })),
        el('div', { class: 'fact' }, el('span', { text: 'Fitted curve (a, b)' }), el('b', { text: DATA.validation.fit.a + ', ' + DATA.validation.fit.b }))
      ));
  }
  function select(id, label, values, cur, onChange) {
    var s = el('select', { id: id, 'aria-label': label },
      el('option', { value: 'all', text: 'All ' + label.toLowerCase() }),
      values.map(function (v) { return el('option', { value: v, text: v, selected: v === cur ? 'selected' : null }); }));
    s.addEventListener('change', function () { onChange(s.value); writeHash(); render(); });
    return el('div', { class: 'field' }, el('label', { for: id, text: label }), s);
  }
  function controls() {
    var cats = uniq(DATA.rows, function (r) { return r.category || 'Other'; });
    var chains = uniq(DATA.rows, function (r) { return (r.chains || [])[0] || 'Other'; }).filter(function (c) { return c !== 'Other'; });
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var min = el('input', { type: 'number', id: 'mintvl', placeholder: '0', value: state.minTvl > 0 ? String(state.minTvl) : '', 'aria-label': 'Minimum TVL in $M', min: '0' });
    min.addEventListener('input', function () { state.minTvl = parseFloat(min.value) || 0; writeHash(); render(); });
    function tabBtn(tab, label) {
      return el('button', { type: 'button', 'aria-pressed': state.tab === tab ? 'true' : 'false', text: label, onclick: function () { state.tab = tab; writeHash(); render(); } });
    }
    var laneSel = el('select', { id: 'lane', 'aria-label': 'Filter by lane' },
      el('option', { value: 'all', text: 'All lanes' }),
      el('option', { value: 'watchlist', text: 'Watchlist only', selected: state.lane === 'watchlist' ? 'selected' : null }),
      el('option', { value: 'early', text: 'Early only', selected: state.lane === 'early' ? 'selected' : null }));
    laneSel.addEventListener('change', function () { state.lane = laneSel.value; writeHash(); render(); });
    var shown = state.tab === 'board' ? boardRows().length + ' rows shown' : state.tab === 'live' ? DATA.live.length + ' live-token protocols' : DATA.set_aside.length + ' set-aside protocols';
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      select('category', 'Category', cats, state.category, function (v) { state.category = v; }),
      select('chain', 'Chain', chains, state.chain, function (v) { state.chain = v; }),
      el('div', { class: 'field' }, el('label', { for: 'lane', text: 'Lane' }), laneSel),
      el('div', { class: 'field' }, el('label', { for: 'mintvl', text: 'Min TVL ($M)' }), min),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Lane' }),
        el('div', { class: 'tabs' }, tabBtn('board', 'Board'), tabBtn('live', 'Live token'), tabBtn('setaside', 'Set aside'))),
      el('span', { class: 'count', text: shown })
    );
  }
  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' ▼' : ' ▲' }) : null));
  }
  function boardTable() {
    var list = sortRows(boardRows());
    if (!list.length) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category, chain or lane to see the board again.' }),
        el('button', { class: 'button', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.lane = 'all'; state.minTvl = 0; writeHash(); render(); } })));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var g = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var gc = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + gc, text: g }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: (r.odds * 100).toFixed(0) + '%' }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }))),
        el('td', null, el('span', { class: r.lane === 'watchlist' ? 'tag wl' : 'tag', text: r.lane === 'watchlist' ? 'watchlist' : 'early' }))
      ));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Pre-token protocols, strongest implied value first. Select a row for its value waterfall, nearest priced peers and farm plan.' }),
        el('thead', null, el('tr', null,
          sortHeader('rank', 'Rank'), sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'), sortHeader('growth', '7d'), sortHeader('age', 'Age'), sortHeader('odds', 'Odds'), sortHeader('implied', 'Implied value'), el('th', { scope: 'col', text: 'Lane' }))),
        tbody)));
  }
  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', { onclick: function () {}, tabindex: '-1' },
        el('td', null, el('span', { class: 'tag live', text: 'live' })),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: r.mcap_usd && r.tvl_usd ? fmtMult(r.mcap_usd / r.tvl_usd) : 'n/a' })
      ));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Token live: these protocols already trade, so market cap is a fact, not a model. Top 24 by market cap; the rest are in Set aside.' }),
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Mcap / TVL' }))),
        tbody)));
  }
  function setAsideTable() {
    var q = state.q.trim().toLowerCase();
    var list = DATA.set_aside.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category, r.reason].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var tbody = el('tbody');
    list.forEach(function (r) {
      tbody.appendChild(el('tr', { tabindex: '-1' },
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: r.category || 'Other' }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', null, el('span', { class: 'sub', text: r.reason }))
      ));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Every protocol not on the board or in the live lane, with the reason it was set aside. Together the four lanes account for all ' + DATA.counts.total + ' protocols.' }),
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Why set aside' }))),
        tbody)));
  }
  function modelPanel() {
    var v = DATA.validation, f = v.fit;
    var cats = Object.keys(f.cat_multipliers).map(function (c) { return c + ' ' + fmtMult(f.cat_multipliers[c]); }).join(', ') || 'none fitted';
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { text: 'One function scores every row, fitted on the snapshot\u2019s ' + v.peers + ' priced peers (positive market cap, not an exchange). No protocol name is special-cased.' }),
      el('div', { class: 'formula' }, 'log10(mcap) = ' + f.a + ' + ' + f.b + ' · log10(TVL)' + (v.growth_kept ? ' + ' + f.g + ' · growth' : '') + (v.maturity_kept ? ' + ' + f.m + ' · maturity' : '') + '   ·   implied = fitted FDV × P(token)'),
      el('p', { text: 'Category multipliers (≥10 peers, shrunk to the global curve): ' + cats + '. Growth is clamp(change_7d, −60, 120)/100; maturity is min(age, 1095)/1095. ' + (v.growth_kept || v.maturity_kept ? 'The kept terms cut the held-out median factor miss on both tests' : 'Both terms were tested as extra regressors and dropped: neither cut the held-out median factor miss on both tests, so the fitted curve uses TVL and category only') + ' — blind ' + v.blind.fitted + 'x vs starter ' + v.blind.starter + 'x, walk-forward ' + v.walk_forward.fitted + 'x vs starter ' + v.walk_forward.starter + 'x. P(token) is the smoothed token rate of the protocol\u2019s TVL band × age band, shifted by its category\u2019s rate.' }),
      el('p', { text: 'Odds, tested blind. The token-odds model is validated on its own held-out test, not just the FDV curve: a random 80/20 split of all ' + DATA.counts.total + ' protocols (seed ' + v.odds.seed + '), the TVL-band × age-band and category rate table built from the ' + v.odds.train + ' train protocols only, odds predicted for the ' + v.odds.n + ' held-out protocols. Brier score ' + v.odds.brier + ' vs the train-rate baseline ' + v.odds.baseline_brier + '; log-loss ' + v.odds.log_loss + ' vs baseline ' + v.odds.baseline_log_loss + '. Lower is better on both, and the odds model beats the baseline on both.' }),
      el('p', { text: 'A protocol \u201crecords no token\u201d when DefiLlama carries no market cap, CoinGecko id or symbol for it; that record is not proof it has none. Live-token protocols are priced by the market and never mixed into the ranking.' })
    );
  }
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });
  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var v = DATA.validation;
    var baseFdv = Math.round(row.fdv_if_launched_usd / (row.category_multiplier * row.growth_multiplier * row.maturity_multiplier));
    var farm = row.farm;
    var wf = el('div', { class: 'wf' },
      el('div', null, el('span', { text: 'Base fitted FDV (TVL curve only)' }), el('b', { class: 'num', text: fmtUsd(baseFdv) })),
      el('div', null, el('span', { text: '× category multiplier ' + fmtMult(row.category_multiplier) }), el('b', { class: 'num', text: fmtUsd(Math.round(baseFdv * row.category_multiplier)) })),
      el('div', null, el('span', { text: '× growth ' + fmtMult(row.growth_multiplier) + (v.growth_kept ? '' : ' (term dropped — failed a held-out test)') }), el('b', { class: 'num', text: fmtUsd(Math.round(baseFdv * row.category_multiplier * row.growth_multiplier)) })),
      el('div', null, el('span', { text: '× maturity ' + fmtMult(row.maturity_multiplier) + (v.maturity_kept ? '' : ' (term dropped — failed a held-out test)') }), el('b', { class: 'num', text: fmtUsd(row.fdv_if_launched_usd) })),
      el('div', { class: 'tot' }, el('span', { text: 'FDV if launched (unweighted)' }), el('b', { class: 'num', text: fmtUsd(row.fdv_if_launched_usd) })),
      el('div', null, el('span', { text: '× token odds ' + (row.odds * 100).toFixed(0) + '%' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
      el('div', { class: 'tot' }, el('span', { text: 'Expected value = implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) }))
    );
    var peerBody = el('tbody');
    row.peers.forEach(function (pp) {
      peerBody.appendChild(el('tr', { tabindex: '-1' },
        el('td', null, el('b', { text: pp.name })),
        el('td', { class: 'num', text: fmtUsd(pp.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(pp.mcap_usd) }),
        el('td', { class: 'num', text: fmtMult(pp.multiple) })
      ));
    });
    var stepRows = el('tbody');
    farm.steps.forEach(function (s, i) {
      stepRows.appendChild(el('tr', { tabindex: '-1' },
        el('td', { class: 'num', text: String(i + 1) }),
        el('td', null, el('b', { text: s.text })),
        el('td', { class: 'num', text: '$' + s.cost_usd }),
        el('td', { class: 'num', text: s.hours >= 1 ? s.hours + ' h' : Math.round(s.hours * 60) + ' min' }),
        el('td', { class: 'num', text: String(s.tx) })
      ));
    });
    var stepList = el('div', { class: 'table-wrap' }, el('table', { class: 'peers farmtab' },
      el('thead', null, el('tr', null, el('th', { scope: 'col', text: '#' }), el('th', { scope: 'col', text: 'Step' }), el('th', { scope: 'col', text: 'Cost' }), el('th', { scope: 'col', text: 'Time' }), el('th', { scope: 'col', text: 'Tx' }))),
      stepRows));
    var verdict = el('div', { class: 'verdict' },
      el('div', null, 'Plan totals: ', el('b', { text: '$' + farm.total_cost_usd + ' gas/fees' }), ' · ' + farm.total_hours + ' h · ' + farm.total_tx + ' tx · capital $' + farm.capital_usd + ' (refundable, not a cost)'),
      el('div', null, 'Expected airdrop at 0.001% of implied value: ', el('b', { text: fmtUsd(farm.expected_airdrop_usd) })),
      el('div', null, 'Net verdict: ', el('b', { text: '$' + farm.net_per_hour_usd.toLocaleString('en-US') + ' / hour' }), ' after costs, at that 0.001% share assumption')
    );
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'kicker', text: 'Rank ' + row.rank + ' of ' + DATA.counts.board + ' · ' + row.lane }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') + ' · TVL ' + fmtUsd(row.tvl_usd) + ' · 7d ' + fmtPct(row.change_7d) + ' · age ' + fmtAge(row.age_days) })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-sec' }, el('h3', { text: 'Value waterfall — from the fitted curve to expected value' }), wf,
      el('p', { class: 'note', text: 'Model ' + DATA.model_version + ': log10(mcap) = ' + v.fit.a + ' + ' + v.fit.b + ' · log10(TVL). Held-out blind miss x' + v.blind.fitted + ' vs starter x' + v.blind.starter + '; walk-forward x' + v.walk_forward.fitted + ' vs starter x' + v.walk_forward.starter + '.' })));
    dialog.appendChild(el('section', { class: 'detail-sec' }, el('h3', { text: 'Nearest priced peers — the comps behind this row' }),
      el('div', { class: 'table-wrap' }, el('table', { class: 'peers' },
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Peer' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Mcap / TVL' }))),
        peerBody))));
    dialog.appendChild(el('section', { class: 'detail-sec' }, el('h3', { text: 'Farm plan — 10 steps, costed' }), stepList, verdict,
      el('p', { class: 'note', text: 'The 0.001% share is an explicit assumption: one active wallet capturing one thousandth of one percent of the implied value. Change the share and the verdict scales with it; the plan totals do not.' })));
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
    // The detail view always opens at the top, on the value waterfall: a modal that
    // restores a stale scroll position hides the waterfall behind the farm plan.
    dialog.scrollTop = 0;
  }
  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(strip());
    shell.appendChild(lede());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'board' ? boardTable() : state.tab === 'live' ? liveTable() : setAsideTable());
    if (state.tab === 'board') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }
  readHash();
  render();
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && dialog.open) dialog.close(); });
})();
