'use strict';
// Time only matching and bookkeeping. Build a valid input log before timing.
const {OrderBook, randomSource} = require('./engine.js');
const assert = require('node:assert/strict');

function execute(book, action) {
  return typeof action === 'number' ? book.cancel(action) : book.place(action);
}

function prepare(size) {
  const actions = [], model = new OrderBook(), roll = randomSource(15218);
  let cancels = 0, markets = 0;
  for (let i = 0; i < size; i++) {
    let action;
    if (model.open.size && roll(10) === 0) {
      action = model.open.keys().next().value;
      cancels++;
    } else {
      const side = roll(2) ? 'buy' : 'sell';
      const qty = 1 + roll(99);
      if (roll(5) === 0) {
        action = {side, type: 'market', qty};
        markets++;
      } else {
        action = {side, type: 'limit', price: 9960 + roll(81), qty};
      }
    }
    execute(model, action);
    actions.push(action);
  }
  model.check();
  console.log({limits: size - markets - cancels, markets, cancels,
    fills: model.tradeCount, volume: model.volume});
  return {actions, expected: model.snapshot()};
}

const size = 100000;
console.log(process.version, process.platform, process.arch, 'seed=15218');
const {actions, expected} = prepare(size);
const timings = [];
for (let round = 0; round < 9; round++) {
  const book = new OrderBook();
  const start = process.hrtime.bigint();
  for (const action of actions) execute(book, action);
  const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
  book.check();
  assert.deepEqual(book.snapshot(), expected);
  if (round >= 2) timings.push(elapsed);
}
console.log('Measured runs (ms):', timings.map(t => t.toFixed(2)).join(', '));
const median = timings.toSorted((a, b) => a - b)[3];
console.log('Median (ms):', median.toFixed(2));
console.log('Median throughput (actions/s):', Math.round(size * 1000 / median));
