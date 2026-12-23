require('dotenv').config();
const axios = require('axios');
const fs = require('fs');
const { sendAlert, setupGlobalErrorHandlers, isTelegramConfigured } = require('./alerts');

// ===== CONFIGURATION =====
const ACCESS_TOKEN = process.env.UPSTOX_ACCESS_TOKEN;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const WATCHLIST = [
  { symbol: 'ADANIPOWER', instrument_key: 'NSE_EQ|INE814H01011' },
];

const RISK_LIMITS = {
  maxAmountPerTrade: 1000,
  maxTradesPerDay: 3,
  maxDailyLossAmount: 200,
};

const LOOKBACK_DAYS = 60;
const LOG_FILE = 'trading-log.txt';
const DAILY_STATE_FILE = 'daily-state.json';

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

// ===== PURE HELPERS (unit-tested) =====
function getISTDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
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

  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const totalMinutes = hour * 60 + minute;

  // NSE regular equity session: 09:15 to 15:30 IST
  return totalMinutes >= 9 * 60 + 15 && totalMinutes <= 15 * 60 + 30;
}

function isPaperTrading(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes('--paper')) return true;
  if (argv.includes('--live')) return false;
  // Safe default: paper mode unless PAPER_TRADING is explicitly set to "false"
  return String(env.PAPER_TRADING).toLowerCase() !== 'false';
}

function calculateSMA(prices, period) {
  if (!Array.isArray(prices) || prices.length < period || period <= 0) return null;
  const slice = prices.slice(-period);
  return slice.reduce((sum, p) => sum + p, 0) / period;
}

function detectSignal(prices, shortPeriod = 9, longPeriod = 21) {
  if (!Array.isArray(prices) || prices.length < longPeriod + 1) {
    return { signal: 'INSUFFICIENT_DATA', shortSMA: null, longSMA: null, currentPrice: null };
  }

  const shortSMA = calculateSMA(prices, shortPeriod);
  const longSMA = calculateSMA(prices, longPeriod);
  const prevShortSMA = calculateSMA(prices.slice(0, -1), shortPeriod);
  const prevLongSMA = calculateSMA(prices.slice(0, -1), longPeriod);
  const currentPrice = prices[prices.length - 1];

  if (prevShortSMA <= prevLongSMA && shortSMA > longSMA) {
    return { signal: 'BUY', shortSMA, longSMA, currentPrice };
  }
  if (prevShortSMA >= prevLongSMA && shortSMA < longSMA) {
    return { signal: 'SELL', shortSMA, longSMA, currentPrice };
  }
  return { signal: 'HOLD', shortSMA, longSMA, currentPrice };
}

function calculateOrderQuantity(price, maxAmount) {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(maxAmount) || maxAmount <= 0) {
    return 0;
  }
  return Math.floor(maxAmount / price);
}

// ===== DAILY STATE TRACKING (resets each IST calendar day; preserves paper positions) =====
function loadDailyState() {
  const today = getISTDateString();
  let previousPaperPositions = {};

  if (fs.existsSync(DAILY_STATE_FILE)) {
    const state = JSON.parse(fs.readFileSync(DAILY_STATE_FILE, 'utf8'));
    if (state.paperPositions && typeof state.paperPositions === 'object') {
      previousPaperPositions = state.paperPositions;
    }
    if (state.date === today) {
      return {
        date: state.date,
        tradesPlacedToday: state.tradesPlacedToday || 0,
        realizedPnLToday: state.realizedPnLToday || 0,
        trades: Array.isArray(state.trades) ? state.trades : [],
        paperPositions: previousPaperPositions,
      };
    }
  }

  return {
    date: today,
    tradesPlacedToday: 0,
    realizedPnLToday: 0,
    trades: [],
    paperPositions: previousPaperPositions,
  };
}

function saveDailyState(state) {
  fs.writeFileSync(DAILY_STATE_FILE, JSON.stringify(state, null, 2));
}

// ===== TELEGRAM NOTIFICATION =====
async function sendTelegramMessage(text) {
  if (!isTelegramConfigured()) {
    log('Telegram notification skipped (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set).');
    return;
  }

  try {
    await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      chat_id: TELEGRAM_CHAT_ID,
      text: text,
    });
  } catch (err) {
    log(`ERROR sending Telegram message: ${err.message}`);
  }
}

// ===== HISTORICAL PRICES (Upstox v2: /historical-candle/:key/:interval/:to/:from) =====
async function getHistoricalPrices(instrumentKey) {
  try {
    const now = new Date();
    const toDate = getISTDateString(now);
    const fromDate = getISTDateString(new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000));
    const encodedKey = encodeURIComponent(instrumentKey);
    const url = `https://api.upstox.com/v2/historical-candle/${encodedKey}/day/${toDate}/${fromDate}`;
    const res = await axios.get(url, { headers: { Accept: 'application/json' } });
    const candles = res.data?.data?.candles || [];
    return candles.map((c) => c[4]).reverse();
  } catch (err) {
    const details = err.response ? JSON.stringify(err.response.data) : err.message;
    log(`ERROR fetching historical data for ${instrumentKey}: ${details}`);
    await sendAlert('bot.js - price fetch', `Failed to get prices for ${instrumentKey}: ${details}`);
    return null;
  }
}

// ===== CHECK CURRENT HOLDINGS (so we never sell what we don't own) =====
async function getHolding(instrumentKey) {
  try {
    const res = await axios.get('https://api.upstox.com/v2/portfolio/long-term-holdings', {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, Accept: 'application/json' },
    });
    const holding = res.data?.data?.find((h) => h.instrument_token === instrumentKey);
    return holding
      ? { quantity: holding.quantity || 0, averagePrice: holding.average_price || 0, error: false }
      : { quantity: 0, averagePrice: 0, error: false };
  } catch (err) {
    const details = err.response ? JSON.stringify(err.response.data) : err.message;
    log(`ERROR fetching holdings: ${details}`);
    await sendAlert('bot.js - holdings fetch', `Failed to fetch holdings for ${instrumentKey}: ${details}`);
    return { quantity: 0, averagePrice: 0, error: true }; // Fail safe: never sell blindly
  }
}

// ===== PLACE ORDER (simulated in paper mode) =====
async function placeOrder(instrumentKey, quantity, transactionType, paperMode) {
  if (paperMode) {
    log(`[PAPER MODE] Simulated ${transactionType} order: ${quantity} x ${instrumentKey}`);
    return { status: 'paper', data: { order_id: `PAPER-${Date.now()}` } };
  }

  try {
    const res = await axios.post(
      'https://api.upstox.com/v2/order/place',
      {
        quantity: quantity,
        product: 'D',
        validity: 'DAY',
        price: 0,
        instrument_token: instrumentKey,
        order_type: 'MARKET',
        transaction_type: transactionType,
        disclosed_quantity: 0,
        trigger_price: 0,
        is_amo: false,
      },
      {
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      }
    );
    return res.data;
  } catch (err) {
    const details = err.response ? JSON.stringify(err.response.data) : err.message;
    log(`ERROR placing order: ${details}`);
    await sendAlert(
      'bot.js - order placement',
      `Order FAILED for ${instrumentKey} (${transactionType} x${quantity}): ${details}`
    );
    return null;
  }
}

// ===== MAIN STRATEGY LOOP =====
async function runStrategy() {
  const args = process.argv.slice(2);
  const paperMode = isPaperTrading(args, process.env);
  const forceRun = args.includes('--force');
  const marketOpen = isNSEMarketOpen();
  const modeLabel = paperMode ? 'PAPER TRADING' : 'LIVE TRADING';

  log(`--- Bot run started [${modeLabel}] (IST date: ${getISTDateString()}, marketOpen: ${marketOpen}) ---`);

  if (!paperMode && !ACCESS_TOKEN) {
    log('ERROR: UPSTOX_ACCESS_TOKEN is required for live trading. Run `npm run token` first.');
    return;
  }

  if (!paperMode && !marketOpen && !forceRun) {
    log('Market is currently closed (outside Mon-Fri 09:15-15:30 IST). Skipping live run. Pass --force to override.');
    return;
  }

  const state = loadDailyState();
  const summary = [];

  // HARD STOP: daily loss limit check, before anything else
  if (state.realizedPnLToday <= -RISK_LIMITS.maxDailyLossAmount) {
    const msg = `[${modeLabel}] Daily loss limit of Rs.${RISK_LIMITS.maxDailyLossAmount} reached (today's P&L: Rs.${state.realizedPnLToday.toFixed(2)}). Bot is pausing for the rest of today.`;
    log(msg);
    await sendTelegramMessage(msg);
    return;
  }

  for (const stock of WATCHLIST) {
    log(`Checking ${stock.symbol}...`);

    if (state.tradesPlacedToday >= RISK_LIMITS.maxTradesPerDay) {
      log('Max trades for today reached. Stopping.');
      break;
    }

    const prices = await getHistoricalPrices(stock.instrument_key);
    if (!prices) {
      log(`Could not fetch prices for ${stock.symbol}, skipping.`);
      continue;
    }

    const { signal, shortSMA, longSMA, currentPrice } = detectSignal(prices, 9, 21);
    if (signal === 'INSUFFICIENT_DATA') {
      log(`Not enough data for ${stock.symbol} (${prices.length} candles), skipping.`);
      continue;
    }

    log(`${stock.symbol}: Price=${currentPrice}, SMA9=${shortSMA.toFixed(2)}, SMA21=${longSMA.toFixed(2)}, Signal=${signal}`);

    if (signal === 'BUY') {
      const quantity = calculateOrderQuantity(currentPrice, RISK_LIMITS.maxAmountPerTrade);
      if (quantity < 1) {
        log(`${stock.symbol}: Price too high for max trade amount, skipping.`);
        continue;
      }

      log(`BUY SIGNAL for ${stock.symbol} at ~Rs.${currentPrice}, quantity=${quantity}`);
      const result = await placeOrder(stock.instrument_key, quantity, 'BUY', paperMode);
      if (result) {
        state.tradesPlacedToday++;
        state.trades.push({
          symbol: stock.symbol,
          type: 'BUY',
          quantity,
          price: currentPrice,
          mode: paperMode ? 'paper' : 'live',
          time: new Date().toISOString(),
        });

        if (paperMode) {
          const existing = state.paperPositions[stock.instrument_key] || { quantity: 0, avgPrice: 0 };
          const totalQty = existing.quantity + quantity;
          const totalCost = existing.quantity * existing.avgPrice + quantity * currentPrice;
          state.paperPositions[stock.instrument_key] = {
            quantity: totalQty,
            avgPrice: totalCost / totalQty,
          };
        }

        summary.push(`${paperMode ? '[PAPER] ' : ''}BOUGHT ${quantity} ${stock.symbol} @ ~Rs.${currentPrice}`);
      }
    } else if (signal === 'SELL') {
      const holding = paperMode
        ? {
            quantity: state.paperPositions[stock.instrument_key]?.quantity || 0,
            averagePrice: state.paperPositions[stock.instrument_key]?.avgPrice || 0,
          }
        : await getHolding(stock.instrument_key);

      if (holding.quantity < 1) {
        log(`${stock.symbol}: Sell signal triggered, but no holdings to sell. Skipping.`);
        summary.push(`${stock.symbol}: Sell signal seen, but nothing held - no action taken.`);
        continue;
      }

      log(`SELL SIGNAL for ${stock.symbol}, selling ${holding.quantity} shares at ~Rs.${currentPrice}`);
      const result = await placeOrder(stock.instrument_key, holding.quantity, 'SELL', paperMode);
      if (result) {
        const sameDayBuy = state.trades.find((t) => t.symbol === stock.symbol && t.type === 'BUY');
        const buyPrice = holding.averagePrice > 0
          ? holding.averagePrice
          : sameDayBuy
            ? sameDayBuy.price
            : null;

        let pnlNote = '';
        let pnl = 0;
        if (buyPrice !== null) {
          pnl = (currentPrice - buyPrice) * holding.quantity;
          state.realizedPnLToday += pnl;
          pnlNote = `est. P&L: Rs.${pnl.toFixed(2)}`;
        } else {
          log(`WARNING: No buy/average price found for ${stock.symbol}; P&L marked unknown.`);
          pnlNote = 'P&L: unknown (no cost basis)';
        }

        if (paperMode) {
          delete state.paperPositions[stock.instrument_key];
        }

        state.tradesPlacedToday++;
        state.trades.push({
          symbol: stock.symbol,
          type: 'SELL',
          quantity: holding.quantity,
          price: currentPrice,
          mode: paperMode ? 'paper' : 'live',
          time: new Date().toISOString(),
        });

        summary.push(`${paperMode ? '[PAPER] ' : ''}SOLD ${holding.quantity} ${stock.symbol} @ ~Rs.${currentPrice} (${pnlNote})`);
      }
    } else {
      log(`${stock.symbol}: No crossover signal today.`);
    }
  }

  saveDailyState(state);

  const message =
    summary.length > 0
      ? `Trading Bot Update [${modeLabel}]:\n${summary.join('\n')}\n\nToday's realized P&L so far: Rs.${state.realizedPnLToday.toFixed(2)}`
      : `Trading Bot Update [${modeLabel}]: No trades today. Checked ${WATCHLIST.length} stock(s), no signals triggered.`;

  await sendTelegramMessage(message);
  log('--- Bot run finished ---');
}

if (require.main === module) {
  setupGlobalErrorHandlers('bot.js');
  runStrategy();
}

module.exports = {
  calculateSMA,
  detectSignal,
  calculateOrderQuantity,
  getISTDateString,
  isNSEMarketOpen,
  isPaperTrading,
  runStrategy,
};
