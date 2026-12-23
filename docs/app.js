const STARTING_CAPITAL = 10000;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Deterministic pseudo-random generator so demos are reproducible
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateTradingDays(count, startDateStr = '2026-06-01') {
  const days = [];
  const cursor = new Date(`${startDateStr}T00:00:00Z`);
  while (days.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      days.push(cursor.toISOString().slice(0, 10));
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

function generateRegime(regime) {
  const dates = generateTradingDays(120);
  const rand = mulberry32(
    regime === 'breakout' ? 101 : regime === 'recovery' ? 202 : regime === 'rangebound' ? 303 : 404
  );

  let price = regime === 'recovery' ? 245 : regime === 'rangebound' ? 180 : 150;
  const candles = [];

  for (let i = 0; i < dates.length; i++) {
    let drift = 0;
    let vol = 0.018;

    if (regime === 'breakout') {
      if (i < 25) drift = -0.0025;
      else if (i < 65) drift = 0.0085;
      else if (i < 88) drift = -0.0065;
      else drift = 0.006;
      vol = 0.016;
    } else if (regime === 'recovery') {
      if (i < 42) drift = -0.0075;
      else if (i < 58) drift = 0.0005;
      else drift = 0.0085;
      vol = 0.018;
    } else if (regime === 'rangebound') {
      drift = Math.sin(i / 6) * 0.009;
      vol = 0.014;
    } else {
      drift = Math.sin(i / 8) * 0.015 + (i > 70 ? 0.003 : -0.001);
      vol = 0.032;
    }

    const shock = (rand() - 0.5) * 2 * vol;
    price = Math.max(40, price * (1 + drift + shock));
    candles.push({ date: dates[i], close: Number(price.toFixed(2)) });
  }

  return candles;
}

// Mirrors bot.js pure helpers
function calculateSMA(prices, period) {
  if (!Array.isArray(prices) || prices.length < period || period <= 0) return null;
  const slice = prices.slice(-period);
  return slice.reduce((sum, p) => sum + p, 0) / period;
}

function isNSEMarketOpen(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type) => parts.find((p) => p.type === type)?.value;
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;

  const totalMinutes = Number(get('hour')) * 60 + Number(get('minute'));
  return totalMinutes >= 9 * 60 + 15 && totalMinutes <= 15 * 60 + 30;
}

function runBacktest(candles, config) {
  const { shortPeriod, longPeriod, maxAmountPerTrade, maxTradesPerDay, maxDailyLossAmount } = config;
  const prices = [];
  const points = [];
  const events = [];

  let cash = STARTING_CAPITAL;
  let heldQty = 0;
  let avgPrice = 0;
  let peakEquity = STARTING_CAPITAL;
  let maxDrawdownPct = 0;
  let closedTrades = 0;
  let winningTrades = 0;
  let guardBlocks = 0;
  let executedOrders = 0;
  let latestSignal = 'HOLD';

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    prices.push(candle.close);

    const shortSMA = calculateSMA(prices, shortPeriod);
    const longSMA = calculateSMA(prices, longPeriod);
    const prevPrices = prices.slice(0, -1);
    const prevShort = calculateSMA(prevPrices, shortPeriod);
    const prevLong = calculateSMA(prevPrices, longPeriod);

    let signal = 'HOLD';
    let tradesToday = 0;
    let realizedToday = 0;

    if (prevShort !== null && prevLong !== null && shortSMA !== null && longSMA !== null) {
      if (prevShort <= prevLong && shortSMA > longSMA) signal = 'BUY';
      else if (prevShort >= prevLong && shortSMA < longSMA) signal = 'SELL';
    }

    if (signal === 'BUY' || signal === 'SELL') {
      latestSignal = signal;
    } else if (i === candles.length - 1) {
      latestSignal = 'HOLD';
    }

    let marker = null;

    if (signal === 'BUY') {
      const qty = Math.floor(Math.min(maxAmountPerTrade, cash) / candle.close);
      if (tradesToday >= maxTradesPerDay || realizedToday <= -maxDailyLossAmount) {
        guardBlocks++;
        events.push({ date: candle.date, action: 'SKIP', qty: 0, price: candle.close, pnl: null, note: 'Daily risk guard' });
      } else if (qty < 1) {
        guardBlocks++;
        events.push({ date: candle.date, action: 'SKIP', qty: 0, price: candle.close, pnl: null, note: 'Trade size < 1 share' });
      } else {
        const totalCost = heldQty * avgPrice + qty * candle.close;
        heldQty += qty;
        avgPrice = totalCost / heldQty;
        cash -= qty * candle.close;
        tradesToday++;
        executedOrders++;
        marker = 'BUY';
        events.push({ date: candle.date, action: 'BUY', qty, price: candle.close, pnl: null, note: `SMA ${shortPeriod} > ${longPeriod}` });
      }
    } else if (signal === 'SELL') {
      if (heldQty < 1) {
        guardBlocks++;
        events.push({ date: candle.date, action: 'SKIP', qty: 0, price: candle.close, pnl: null, note: 'No holdings to sell' });
      } else {
        const pnl = (candle.close - avgPrice) * heldQty;
        cash += heldQty * candle.close;
        realizedToday += pnl;
        closedTrades++;
        if (pnl > 0) winningTrades++;
        executedOrders++;
        marker = 'SELL';
        events.push({
          date: candle.date,
          action: 'SELL',
          qty: heldQty,
          price: candle.close,
          pnl,
          note: realizedToday <= -maxDailyLossAmount ? 'Loss limit hit' : `SMA ${shortPeriod} < ${longPeriod}`,
        });
        heldQty = 0;
        avgPrice = 0;
      }
    }

    const equity = cash + heldQty * candle.close;
    if (equity > peakEquity) peakEquity = equity;
    const ddPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    points.push({
      date: candle.date,
      close: candle.close,
      shortSMA,
      longSMA,
      signal,
      marker,
      equity,
    });
  }

  const finalEquity = points[points.length - 1]?.equity ?? STARTING_CAPITAL;
  const netPnl = finalEquity - STARTING_CAPITAL;
  const returnPct = (netPnl / STARTING_CAPITAL) * 100;

  return {
    points,
    events,
    summary: {
      finalEquity,
      netPnl,
      returnPct,
      heldQty,
      closedTrades,
      winRate: closedTrades > 0 ? (winningTrades / closedTrades) * 100 : null,
      executedOrders,
      guardBlocks,
      maxDrawdownPct,
      latestSignal,
      latestPrice: points[points.length - 1]?.close ?? 0,
    },
  };
}

function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function formatINR(value) {
  const sign = value < 0 ? '-' : '';
  return `${sign}₹${Math.abs(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function renderPriceChart(points, shortPeriod, longPeriod) {
  const svg = document.getElementById('priceChart');
  const tooltip = document.getElementById('chartTooltip');
  svg.innerHTML = '';

  const width = 960;
  const height = 360;
  const pad = { top: 22, right: 20, bottom: 30, left: 60 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const values = [];
  points.forEach((p) => {
    values.push(p.close);
    if (p.shortSMA !== null) values.push(p.shortSMA);
    if (p.longSMA !== null) values.push(p.longSMA);
  });

  const minVal = Math.min(...values) * 0.97;
  const maxVal = Math.max(...values) * 1.03;
  const range = Math.max(1, maxVal - minVal);

  const xAt = (i) => pad.left + (i / Math.max(1, points.length - 1)) * plotW;
  const yAt = (v) => pad.top + (1 - (v - minVal) / range) * plotH;

  // Grid lines & Y labels
  for (let s = 0; s <= 4; s++) {
    const val = minVal + (range * s) / 4;
    const y = yAt(val);
    svg.appendChild(el('line', { x1: pad.left, y1: y, x2: width - pad.right, y2: y, stroke: '#1e293b', 'stroke-dasharray': '4 4' }));
    const label = el('text', { x: pad.left - 8, y: y + 4, fill: '#93a1b8', 'font-size': 11, 'text-anchor': 'end', 'font-family': 'monospace' });
    label.textContent = `₹${val.toFixed(0)}`;
    svg.appendChild(label);
  }

  // X labels
  const step = Math.max(1, Math.floor(points.length / 6));
  for (let i = 0; i < points.length; i += step) {
    const label = el('text', { x: xAt(i), y: height - 9, fill: '#93a1b8', 'font-size': 11, 'text-anchor': 'middle', 'font-family': 'monospace' });
    label.textContent = points[i].date.slice(5);
    svg.appendChild(label);
  }

  // Price area
  const pricePts = points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.close).toFixed(1)}`);
  const defs = el('defs');
  const grad = el('linearGradient', { id: 'priceFill', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.appendChild(el('stop', { offset: '0%', 'stop-color': '#38bdf8', 'stop-opacity': '0.18' }));
  grad.appendChild(el('stop', { offset: '100%', 'stop-color': '#38bdf8', 'stop-opacity': '0' }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  const areaPath = `M ${xAt(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${pricePts.join(' L ')} L ${xAt(points.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;
  svg.appendChild(el('path', { d: areaPath, fill: 'url(#priceFill)' }));
  svg.appendChild(el('polyline', { fill: 'none', stroke: '#e2e8f0', 'stroke-width': 2, points: pricePts.join(' ') }));

  const buildLine = (key, color) => {
    const segments = [];
    points.forEach((p, i) => {
      if (p[key] !== null) segments.push(`${xAt(i).toFixed(1)},${yAt(p[key]).toFixed(1)}`);
    });
    if (segments.length > 1) {
      svg.appendChild(el('polyline', { fill: 'none', stroke: color, 'stroke-width': 2, points: segments.join(' ') }));
    }
  };

  buildLine('shortSMA', '#38bdf8');
  buildLine('longSMA', '#f59e0b');

  // Crossover markers
  points.forEach((p, i) => {
    if (!p.marker) return;
    const x = xAt(i);
    const y = yAt(p.close);
    if (p.marker === 'BUY') {
      svg.appendChild(el('polygon', {
        points: `${x},${y - 12} ${x - 6},${y - 2} ${x + 6},${y - 2}`,
        fill: '#22c55e',
        stroke: '#061019',
        'stroke-width': 1,
      }));
    } else {
      svg.appendChild(el('polygon', {
        points: `${x},${y + 12} ${x - 6},${y + 2} ${x + 6},${y + 2}`,
        fill: '#f43f5e',
        stroke: '#061019',
        'stroke-width': 1,
      }));
    }
  });

  // Hover crosshair
  const crosshair = el('line', { x1: 0, y1: pad.top, x2: 0, y2: pad.top + plotH, stroke: '#64748b', 'stroke-dasharray': '3 3', visibility: 'hidden' });
  const dot = el('circle', { r: 4.5, fill: '#e2e8f0', stroke: '#0b0f17', 'stroke-width': 1.5, visibility: 'hidden' });
  svg.appendChild(crosshair);
  svg.appendChild(dot);

  const overlay = el('rect', { x: pad.left, y: pad.top, width: plotW, height: plotH, fill: 'transparent', cursor: 'crosshair' });
  svg.appendChild(overlay);

  overlay.addEventListener('mousemove', (e) => {
    const rect = svg.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    const idx = Math.max(0, Math.min(points.length - 1, Math.round(((relX - pad.left) / plotW) * (points.length - 1))));
    const p = points[idx];
    const x = xAt(idx);
    const y = yAt(p.close);

    crosshair.setAttribute('x1', x);
    crosshair.setAttribute('x2', x);
    crosshair.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x);
    dot.setAttribute('cy', y);
    dot.setAttribute('visibility', 'visible');

    tooltip.hidden = false;
    tooltip.innerHTML = [
      `<div><strong>${p.date}</strong></div>`,
      `<div>Close: ${formatINR(p.close)}</div>`,
      `<div>SMA ${shortPeriod}: ${p.shortSMA !== null ? formatINR(p.shortSMA) : '—'}</div>`,
      `<div>SMA ${longPeriod}: ${p.longSMA !== null ? formatINR(p.longSMA) : '—'}</div>`,
      `<div>Equity: ${formatINR(p.equity)}</div>`,
      `<div>Signal: <strong class="${p.marker === 'BUY' ? 'pos' : p.marker === 'SELL' ? 'neg' : ''}">${p.marker || p.signal}</strong></div>`,
    ].join('');
  });

  overlay.addEventListener('mouseleave', () => {
    crosshair.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tooltip.hidden = true;
  });
}

function renderEquityChart(points) {
  const svg = document.getElementById('equityChart');
  svg.innerHTML = '';

  const width = 960;
  const height = 150;
  const pad = { top: 14, right: 20, bottom: 24, left: 60 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const equities = points.map((p) => p.equity);
  const minEq = Math.min(STARTING_CAPITAL, ...equities) * 0.99;
  const maxEq = Math.max(STARTING_CAPITAL, ...equities) * 1.01;
  const range = Math.max(10, maxEq - minEq);

  const xAt = (i) => pad.left + (i / Math.max(1, points.length - 1)) * plotW;
  const yAt = (v) => pad.top + (1 - (v - minEq) / range) * plotH;

  // Baseline at starting capital
  const baseY = yAt(STARTING_CAPITAL);
  svg.appendChild(el('line', { x1: pad.left, y1: baseY, x2: width - pad.right, y2: baseY, stroke: '#334155', 'stroke-dasharray': '4 4' }));

  const lastEq = equities[equities.length - 1] ?? STARTING_CAPITAL;
  const color = lastEq >= STARTING_CAPITAL ? '#22c55e' : '#f43f5e';
  const pts = points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.equity).toFixed(1)}`).join(' ');
  svg.appendChild(el('polyline', { fill: 'none', stroke: color, 'stroke-width': 2, points: pts }));

  const topLabel = el('text', { x: pad.left - 8, y: pad.top + 8, fill: '#93a1b8', 'font-size': 10, 'text-anchor': 'end', 'font-family': 'monospace' });
  topLabel.textContent = `₹${maxEq.toFixed(0)}`;
  svg.appendChild(topLabel);

  const botLabel = el('text', { x: pad.left - 8, y: pad.top + plotH, fill: '#93a1b8', 'font-size': 10, 'text-anchor': 'end', 'font-family': 'monospace' });
  botLabel.textContent = `₹${minEq.toFixed(0)}`;
  svg.appendChild(botLabel);

  document.getElementById('equityRange').textContent = `Low ${formatINR(Math.min(...equities))} · High ${formatINR(Math.max(...equities))}`;
}

function renderLedger(events) {
  const tbody = document.getElementById('tradeLedger');
  tbody.innerHTML = '';
  document.getElementById('ledgerCount').textContent = `${events.length} event${events.length === 1 ? '' : 's'}`;

  if (events.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'muted';
    td.textContent = 'No crossover signals triggered for these parameters.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  events.slice().reverse().forEach((ev) => {
    const tr = document.createElement('tr');
    const badgeClass = ev.action === 'BUY' ? 'pill-buy' : ev.action === 'SELL' ? 'pill-sell' : 'pill-skip';
    const pnlText = ev.pnl === null ? '—' : formatINR(ev.pnl);
    const pnlClass = ev.pnl === null ? 'muted' : ev.pnl >= 0 ? 'pos' : 'neg';

    tr.innerHTML = `
      <td>${ev.date}</td>
      <td><span class="${badgeClass}">${ev.action}</span></td>
      <td>${ev.qty || '—'}</td>
      <td>${formatINR(ev.price)}</td>
      <td class="${pnlClass}">${pnlText}</td>
      <td class="muted">${ev.note}</td>
    `;
    tbody.appendChild(tr);
  });
}

function updateMarketPill() {
  const pill = document.getElementById('marketStatus');
  const text = document.getElementById('marketStatusText');
  const open = isNSEMarketOpen();
  const istTime = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  pill.classList.toggle('open', open);
  pill.classList.toggle('closed', !open);
  text.textContent = `NSE ${open ? 'Open' : 'Closed'} · ${istTime} IST`;
}

function readConfig() {
  return {
    regime: document.getElementById('regimeSelect').value,
    shortPeriod: Number(document.getElementById('shortSma').value),
    longPeriod: Number(document.getElementById('longSma').value),
    maxAmountPerTrade: Number(document.getElementById('maxAmount').value) || 1000,
    maxTradesPerDay: Number(document.getElementById('maxTrades').value) || 3,
    maxDailyLossAmount: Number(document.getElementById('maxLoss').value) || 200,
  };
}

function refresh() {
  const cfg = readConfig();
  document.getElementById('shortVal').textContent = cfg.shortPeriod;
  document.getElementById('longVal').textContent = cfg.longPeriod;
  document.getElementById('legendShort').textContent = `SMA ${cfg.shortPeriod}`;
  document.getElementById('legendLong').textContent = `SMA ${cfg.longPeriod}`;

  const msg = document.getElementById('validationMsg');
  if (cfg.shortPeriod >= cfg.longPeriod) {
    msg.hidden = false;
    msg.textContent = 'Short SMA period must be smaller than Long SMA period.';
    return;
  }
  msg.hidden = true;

  const candles = generateRegime(cfg.regime);
  const { points, events, summary } = runBacktest(candles, cfg);

  const pnlEl = document.getElementById('kpiPnl');
  pnlEl.textContent = formatINR(summary.netPnl);
  pnlEl.className = `kpi-value ${summary.netPnl >= 0 ? 'pos' : 'neg'}`;

  document.getElementById('kpiReturn').textContent = `${summary.returnPct >= 0 ? '+' : ''}${summary.returnPct.toFixed(2)}% on ₹10,000`;
  document.getElementById('kpiEquity').textContent = formatINR(summary.finalEquity);
  document.getElementById('kpiPosition').textContent = `Position: ${summary.heldQty} share${summary.heldQty === 1 ? '' : 's'}`;
  document.getElementById('kpiWinRate').textContent = summary.winRate === null ? '—' : `${summary.winRate.toFixed(0)}%`;
  document.getElementById('kpiClosed').textContent = `${summary.closedTrades} closed round-trip${summary.closedTrades === 1 ? '' : 's'}`;
  document.getElementById('kpiOrders').textContent = String(summary.executedOrders);
  document.getElementById('kpiGuards').textContent = `${summary.guardBlocks} guard block${summary.guardBlocks === 1 ? '' : 's'}`;
  document.getElementById('kpiDrawdown').textContent = `-${summary.maxDrawdownPct.toFixed(2)}%`;

  const sigEl = document.getElementById('kpiSignal');
  sigEl.textContent = summary.latestSignal;
  sigEl.className = `kpi-value ${summary.latestSignal === 'BUY' ? 'pos' : summary.latestSignal === 'SELL' ? 'neg' : ''}`;
  document.getElementById('kpiLatestPrice').textContent = `Last close: ${formatINR(summary.latestPrice)}`;

  renderPriceChart(points, cfg.shortPeriod, cfg.longPeriod);
  renderEquityChart(points);
  renderLedger(events);
}

function resetDefaults() {
  document.getElementById('regimeSelect').value = 'breakout';
  document.getElementById('shortSma').value = 9;
  document.getElementById('longSma').value = 21;
  document.getElementById('maxAmount').value = 1000;
  document.getElementById('maxTrades').value = 3;
  document.getElementById('maxLoss').value = 200;
  refresh();
}

['regimeSelect', 'shortSma', 'longSma', 'maxAmount', 'maxTrades', 'maxLoss'].forEach((id) => {
  document.getElementById(id).addEventListener('input', refresh);
  document.getElementById(id).addEventListener('change', refresh);
});
document.getElementById('resetBtn').addEventListener('click', resetDefaults);

updateMarketPill();
setInterval(updateMarketPill, 30000);
refresh();
