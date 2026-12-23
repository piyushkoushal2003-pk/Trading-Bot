const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateSMA,
  detectSignal,
  calculateOrderQuantity,
  getISTDateString,
  isNSEMarketOpen,
  isPaperTrading,
} = require('../bot');

test('calculateSMA returns null when fewer prices than period', () => {
  assert.equal(calculateSMA([10, 20], 3), null);
  assert.equal(calculateSMA([], 9), null);
  assert.equal(calculateSMA([10, 20, 30], 0), null);
});

test('calculateSMA computes simple moving average of trailing window', () => {
  assert.equal(calculateSMA([1, 2, 3, 4, 5], 3), 4);
  assert.equal(calculateSMA([10, 20, 30, 40], 4), 25);
});

test('detectSignal returns INSUFFICIENT_DATA when history is too short', () => {
  const result = detectSignal(Array(21).fill(100), 9, 21);
  assert.equal(result.signal, 'INSUFFICIENT_DATA');
});

test('detectSignal identifies bullish BUY crossover', () => {
  // Flat at 100, dips to 90 so shortSMA <= longSMA, then jumps sharply to cross above
  const prices = [
    ...Array(20).fill(100),
    90,
    90,
    90,
    90,
    90,
    90,
    90,
    90,
    90,
    250,
  ];
  const result = detectSignal(prices, 9, 21);
  assert.equal(result.signal, 'BUY');
  assert.ok(result.shortSMA > result.longSMA);
});

test('detectSignal identifies bearish SELL crossover', () => {
  // Flat at 100, rallies to 110 so shortSMA >= longSMA, then drops sharply to cross below
  const prices = [
    ...Array(20).fill(100),
    110,
    110,
    110,
    110,
    110,
    110,
    110,
    110,
    110,
    10,
  ];
  const result = detectSignal(prices, 9, 21);
  assert.equal(result.signal, 'SELL');
  assert.ok(result.shortSMA < result.longSMA);
});

test('detectSignal returns HOLD for flat price series', () => {
  const result = detectSignal(Array(30).fill(150), 9, 21);
  assert.equal(result.signal, 'HOLD');
  assert.equal(result.shortSMA, 150);
  assert.equal(result.longSMA, 150);
});

test('calculateOrderQuantity floors quantity and rejects invalid inputs', () => {
  assert.equal(calculateOrderQuantity(250, 1000), 4);
  assert.equal(calculateOrderQuantity(333, 1000), 3);
  assert.equal(calculateOrderQuantity(1200, 1000), 0);
  assert.equal(calculateOrderQuantity(0, 1000), 0);
  assert.equal(calculateOrderQuantity(-10, 1000), 0);
});

test('getISTDateString rolls over using Asia/Kolkata timezone', () => {
  // 2026-09-18T20:00:00Z is 2026-09-19 01:30 IST
  assert.equal(getISTDateString(new Date('2026-09-18T20:00:00Z')), '2026-09-19');
  // 2026-09-18T10:00:00Z is 2026-09-18 15:30 IST
  assert.equal(getISTDateString(new Date('2026-09-18T10:00:00Z')), '2026-09-18');
});

test('isNSEMarketOpen checks Mon-Fri 09:15-15:30 IST', () => {
  // Wednesday 2026-09-16 05:00 UTC = 10:30 IST (open)
  assert.equal(isNSEMarketOpen(new Date('2026-09-16T05:00:00Z')), true);
  // Wednesday 2026-09-16 03:30 UTC = 09:00 IST (closed - pre-open)
  assert.equal(isNSEMarketOpen(new Date('2026-09-16T03:30:00Z')), false);
  // Wednesday 2026-09-16 10:05 UTC = 15:35 IST (closed - post-market)
  assert.equal(isNSEMarketOpen(new Date('2026-09-16T10:05:00Z')), false);
  // Sunday 2026-09-20 05:00 UTC = 10:30 IST (closed - weekend)
  assert.equal(isNSEMarketOpen(new Date('2026-09-20T05:00:00Z')), false);
});

test('isPaperTrading defaults safely to true and respects flags/env', () => {
  assert.equal(isPaperTrading([], {}), true);
  assert.equal(isPaperTrading([], { PAPER_TRADING: 'true' }), true);
  assert.equal(isPaperTrading([], { PAPER_TRADING: 'false' }), false);
  assert.equal(isPaperTrading(['--paper'], { PAPER_TRADING: 'false' }), true);
  assert.equal(isPaperTrading(['--live'], { PAPER_TRADING: 'true' }), false);
});
