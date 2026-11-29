/* Token Launch Radar — dashboard logic. Reads window.RADAR from data.js.
   No network: every number on the page comes from the snapshot via data.js.
   The farm steps are rendered here from the same templates main.ts used,
   filled with the same per-row values data.js carries, so the page and
   board.json cannot drift apart. */
(function () {
  'use strict';

  // ---------------------------------------------------------- pure helpers

  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + String(Math.round(n));
  }

  function moneyFull(n) {
    if (n === null || n === undefined) return '—';
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function pctChange(x) {
    if (x === null || x === undefined) return { text: '—', cls: '' };
    var v = Math.round(x * 10) / 10;
    return { text: (v > 0 ? '+' : '') + v.toFixed(1) + '%', cls: v > 0 ? 'pos' : v < 0 ? 'neg' : '' };
  }

  function fmtAge(days) {
    if (days === null || days === undefined) return '—';
    if (days < 365) return days + 'd';
    return (days / 365).toFixed(1) + 'y';
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** The same placeholder fill main.ts uses: {name} {chain} {chain2} {gas} {swap} {lp} {nChains}. */
  function fill(template, ctx) {
    return template
      .split('{name}').join(ctx.name)
      .split('{chain}').join(ctx.chain)
      .split('{chain2}').join(ctx.chain2)
      .split('{gas}').join(ctx.gas)
      .split('{swap}').join(ctx.swap)
      .split('{lp}').join(ctx.lp)
      .split('{nChains}').join(String(ctx.nChains));
  }

  // The gas notes and amount tiers main.ts uses, by the codes data.js
  // carries per row. These tables must match main.ts exactly; the step
  // agreement check (renderSteps vs board.json) catches any drift.
  var GAS_NOTES = [
    'about $3-15 in gas',
    'about $0.01 in fees',
    'about $0.05-0.50 in fees',
    'about $0.10-1.00 in fees',
  ];
  var AMOUNT_TIERS = [
    { swap: '$25-100', lp: '$50-200' },
    { swap: '$100-300', lp: '$200-500' },
    { swap: '$200-500', lp: '$500-1,000' },
  ];

  function chainNames(row) {
    var data = typeof RADAR !== 'undefined' ? RADAR : null;
    if (!data) return [];
    return (row[4] || []).map(function (i) { return data.chains[i] || ''; }).filter(Boolean);
  }

  // A compact row: [rank, slug, name, category, chainIndices, tvl, change7d,
  // ageDays, value, ratio, growth, seasoning, breadth, watchlist, playbook,
  // gasCode, amountTier]
  function rowCtx(row) {
    var chains = chainNames(row);
    var tier = AMOUNT_TIERS[row[16]] || AMOUNT_TIERS[0];
    return {
      name: row[2],
      chain: chains[0] || 'Ethereum',
      chain2: chains[1] || chains[0] || 'Ethereum',
      gas: GAS_NOTES[row[15]] || GAS_NOTES[3],
      swap: tier.swap,
      lp: tier.lp,
      nChains: chains.length,
    };
  }

  function renderSteps(row) {
    var data = typeof RADAR !== 'undefined' ? RADAR : null;
    if (!data) return [];
    var specific = data.playbooks[row[14]] || data.playbooks.generic;
    var ctx = rowCtx(row);
    return specific.concat(data.common).map(function (t) { return fill(t, ctx); });
  }

  function rowBySlug(slug) {
    var data = typeof RADAR !== 'undefined' ? RADAR : null;
    if (!data) return null;
    for (var i = 0; i < data.rows.length; i++) {
      if (data.rows[i][1] === slug) return data.rows[i];
    }
    return null;
  }

  // ---------------------------------------------------------- state + board

  var state = { q: '', cat: '', sort: 'value', watchOnly: false, detail: null };

  function filteredRows() {
    var data = RADAR;
    var q = state.q.trim().toLowerCase();
    var rows = data.rows.filter(function (r) {
      if (state.watchOnly && r[13] !== 1) return false;
      if (state.cat && (r[3] || 'Uncategorised') !== state.cat) return false;
      if (q && r[2].toLowerCase().indexOf(q) === -1 && r[1].toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    var key = state.sort;
    rows.sort(function (a, b) {
      if (key === 'value') return b[8] - a[8];
      if (key === 'tvl') return b[5] - a[5];
      if (key === 'growth') return (b[6] === null ? -Infinity : b[6]) - (a[6] === null ? -Infinity : a[6]);
      if (key === 'age') return (b[7] === null ? -1 : b[7]) - (a[7] === null ? -1 : a[7]);
      if (key === 'name') return a[2] < b[2] ? -1 : 1;
      return a[0] - b[0];
    });
    return rows;
  }

  function renderBoard() {
    var rows = filteredRows();
    var maxValue = RADAR.rows.length ? RADAR.rows[0][8] : 1;
    var html = rows.map(function (r) {
      var chg = pctChange(r[6]);
      var chains = chainNames(r);
      var shown = chains.slice(0, 3).join(', ') + (chains.length > 3 ? ' +' + (chains.length - 3) : '');
      var width = Math.max(2, Math.round((r[8] / maxValue) * 100));
      return '<tr data-slug="' + esc(r[1]) + '"' + (state.detail === r[1] ? ' class="active"' : '') + '>' +
        '<td class="num">' + r[0] + '</td>' +
        '<td class="name">' + esc(r[2]) + (r[13] === 1 ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="slug">' + esc(r[1]) + '</span></td>' +
        '<td>' + esc(r[3] || 'Uncategorised') + '</td>' +
        '<td class="chains">' + esc(shown) + '</td>' +
        '<td class="num">' + money(r[5]) + '</td>' +
        '<td class="num ' + chg.cls + '">' + chg.text + '</td>' +
        '<td class="num">' + fmtAge(r[7]) + '</td>' +
        '<td class="num"><span class="val">' + money(r[8]) + '</span>' +
        '<span class="valbar"><i style="width:' + width + '%"></i></span></td></tr>';
    }).join('');
    document.getElementById('rows').innerHTML = html || '<tr><td colspan="8">No protocols match this filter.</td></tr>';
    document.getElementById('showing').textContent =
      'Showing ' + rows.length + ' of ' + RADAR.rows.length + ' protocols on the board' +
      (state.cat ? ' — category: ' + state.cat : '') +
      (state.watchOnly ? ' — watchlist only' : '');
  }

  function renderStats() {
    var m = RADAR.meta;
    document.getElementById('stats').innerHTML =
      '<div class="stat"><b>' + m.nBoard + '</b><span>protocols on the board</span></div>' +
      '<div class="stat"><b>' + m.nWatchlist + ' / ' + m.nWatchlist + '</b><span>watchlist covered</span></div>' +
      '<div class="stat"><b>' + money(m.totalImpliedUsd) + '</b><span>total implied value</span></div>' +
      '<div class="stat"><b>' + m.globalRatio.toFixed(3) + '</b><span>global median mcap / TVL (' + m.globalN + ' tokens)</span></div>';
    document.getElementById('snapshotLine').textContent =
      'Snapshot: DefiLlama protocols, ' + m.asOf + ' — ' + m.nProtocols + ' protocols at $5M+ TVL; ' + m.nTokenRecorded + ' record a token.';
  }

  function renderCategories() {
    var counts = {};
    RADAR.rows.forEach(function (r) {
      var c = r[3] || 'Uncategorised';
      counts[c] = (counts[c] || 0) + 1;
    });
    var sel = document.getElementById('cat');
    Object.keys(counts).sort().forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c + ' (' + counts[c] + ')';
      sel.appendChild(opt);
    });
  }

  function renderRatios() {
    var html = RADAR.ratios.map(function (r) {
      return '<tr><td>' + esc(r[0]) + '</td><td class="num">' + r[1] + '</td><td class="num">' + r[2].toFixed(3) + '</td></tr>';
    }).join('');
    html += '<tr><td><strong>Global (all token protocols)</strong></td><td class="num">' + RADAR.meta.globalN +
      '</td><td class="num"><strong>' + RADAR.meta.globalRatio.toFixed(3) + '</strong></td></tr>';
    document.querySelector('#ratios tbody').innerHTML = html;
  }

  // ---------------------------------------------------------- detail view

  function renderDetail() {
    var box = document.getElementById('detail');
    var boardWrap = document.getElementById('boardWrap');
    var stats = document.getElementById('stats');
    var controls = document.querySelector('.controls');
    var showing = document.getElementById('showing');
    // The detail view replaces the board chrome, so it starts near the top
    // of the page and fits in one viewport instead of depending on a scroll.
    var boardChrome = !state.detail;
    stats.hidden = !boardChrome;
    controls.hidden = !boardChrome;
    showing.hidden = !boardChrome;
    boardWrap.hidden = !boardChrome;
    if (!state.detail) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    var r = rowBySlug(state.detail);
    if (!r) {
      state.detail = null;
      box.hidden = true;
      return;
    }
    var chains = chainNames(r);
    var chg = pctChange(r[6]);
    var steps = renderSteps(r);
    var ratioEntry = null;
    for (var i = 0; i < RADAR.ratios.length; i++) {
      if (RADAR.ratios[i][0] === (r[3] || 'Uncategorised')) ratioEntry = RADAR.ratios[i];
    }
    var ratioNote = ratioEntry
      ? 'median of ' + ratioEntry[1] + ' token protocols in ' + (r[3] || 'Uncategorised')
      : 'global median across ' + RADAR.meta.globalN + ' token protocols';
    box.innerHTML =
      '<button class="back" type="button" id="backBtn">← Back to the board</button>' +
      '<h2>#' + r[0] + ' — ' + esc(r[2]) + (r[13] === 1 ? '<span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<p class="sub">' + esc(r[3] || 'Uncategorised') + ' · ' + esc(chains.join(', ')) +
      ' · listed ' + (r[7] === null ? 'date unknown' : fmtAge(r[7]) + ' ago') +
      ' · records no token</p>' +
      '<div class="detailGrid"><div>' +
      '<h3>What the launch would be worth</h3>' +
      '<table class="kv"><tbody>' +
      '<tr><th>TVL</th><td class="num">' + moneyFull(r[5]) + '</td></tr>' +
      '<tr><th>Category ratio (mcap / TVL)</th><td class="num">' + r[9].toFixed(3) + ' — ' + esc(ratioNote) + '</td></tr>' +
      '<tr><th>Base value (TVL × ratio)</th><td class="num">' + moneyFull(r[5] * r[9]) + '</td></tr>' +
      '<tr><th>Growth factor (7d ' + chg.text + ')</th><td class="num">× ' + r[10].toFixed(3) + '</td></tr>' +
      '<tr><th>Seasoning factor (' + fmtAge(r[7]) + ' with no token)</th><td class="num">× ' + r[11].toFixed(3) + '</td></tr>' +
      '<tr><th>Breadth factor (' + chains.length + ' chain' + (chains.length === 1 ? '' : 's') + ')</th><td class="num">× ' + r[12].toFixed(3) + '</td></tr>' +
      '<tr><th>Implied value</th><td class="num"><span class="val">' + moneyFull(r[8]) + '</span></td></tr>' +
      '</tbody></table>' +
      '<p class="note">Implied value is this entry\u2019s own claim, worked out from the snapshot by the formula in “How the value is worked out” below — not a prediction of whether or when ' + esc(r[2]) + ' issues a token.</p>' +
      '</div><div>' +
      '<h3>How to farm it</h3>' +
      '<ol class="steps">' + steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '</div></div>';
    box.hidden = false;
    document.getElementById('backBtn').addEventListener('click', function () {
      location.hash = '';
    });
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------- routing

  function readHash() {
    var h = (location.hash || '').replace(/^#\/?/, '');
    var parts = h.split('/');
    if (parts[0] === 'protocol' && parts[1]) {
      state.detail = decodeURIComponent(parts[1]);
    } else if (parts[0] === 'cat' && parts[1]) {
      state.detail = null;
      state.cat = decodeURIComponent(parts[1]);
      state.watchOnly = false;
    } else if (parts[0] === 'watchlist') {
      state.detail = null;
      state.watchOnly = true;
      state.cat = '';
    } else if (parts[0] === 'q' && parts[1]) {
      state.detail = null;
      state.q = decodeURIComponent(parts[1]);
    } else {
      state.detail = null;
    }
    syncControls();
  }

  function syncControls() {
    var q = document.getElementById('q');
    var cat = document.getElementById('cat');
    var sort = document.getElementById('sort');
    var watch = document.getElementById('watchOnly');
    if (q.value !== state.q) q.value = state.q;
    if (cat.value !== state.cat) cat.value = state.cat;
    if (sort.value !== state.sort) sort.value = state.sort;
    watch.checked = state.watchOnly;
  }

  function renderAll() {
    renderBoard();
    renderDetail();
  }

  function init() {
    renderStats();
    renderCategories();
    renderRatios();
    document.getElementById('q').addEventListener('input', function (e) {
      state.q = e.target.value;
      state.detail = null;
      renderBoard();
    });
    document.getElementById('cat').addEventListener('change', function (e) {
      state.cat = e.target.value;
      state.detail = null;
      renderBoard();
    });
    document.getElementById('sort').addEventListener('change', function (e) {
      state.sort = e.target.value;
      renderBoard();
    });
    document.getElementById('watchOnly').addEventListener('change', function (e) {
      state.watchOnly = e.target.checked;
      state.detail = null;
      renderBoard();
    });
    document.getElementById('reset').addEventListener('click', function () {
      state.q = '';
      state.cat = '';
      state.sort = 'value';
      state.watchOnly = false;
      state.detail = null;
      location.hash = '';
      syncControls();
      renderAll();
    });
    document.getElementById('rows').addEventListener('click', function (e) {
      var tr = e.target.closest('tr[data-slug]');
      if (tr) location.hash = '#protocol/' + encodeURIComponent(tr.getAttribute('data-slug'));
    });
    window.addEventListener('hashchange', function () {
      readHash();
      renderAll();
    });
    readHash();
    renderAll();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { money: money, moneyFull: moneyFull, pctChange: pctChange, fmtAge: fmtAge, fill: fill, renderSteps: renderSteps, rowBySlug: rowBySlug };
  }
})();
