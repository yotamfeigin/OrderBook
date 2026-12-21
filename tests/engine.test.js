'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {OrderBook, Simulation, randomSource} = require('../engine.js');

const limit = (side, price, qty) => ({side, price, qty, type: 'limit'});
const market = (side, qty) => ({side, qty, type: 'market'});

test('price outranks arrival, FIFO survives a partial fill and a middle cancellation', () => {
  const b = new OrderBook();
  b.place(limit('sell', 105, 7));
  b.place(limit('sell', 104, 9));
  b.place(limit('sell', 104, 5));
  b.place(limit('sell', 104, 8));
  assert.equal(b.place(market('buy', 4)).fills[0].makerId, 2);
  assert.equal(b.cancel(3).canceled, 5);
  const r = b.place(limit('buy', 106, 15));
  assert.deepEqual(r.fills.map(f => [f.makerId, f.price, f.qty]),
    [[2, 104, 5], [4, 104, 8], [1, 105, 2]]);
  assert.deepEqual(b.snapshot().asks, [{price: 105, qty: 5, count: 1}]);
  assert.equal(b.volume, 19);
  b.check();
});

test('a crossing sell limit rests only its unmatched quantity at its own limit', () => {
  const b = new OrderBook();
  b.place(limit('buy', 103, 3));
  b.place(limit('buy', 100, 4));
  const r = b.place(limit('sell', 102, 5));
  assert.equal(r.fills[0].price, 103);
  assert.deepEqual([r.remaining, r.canceled, r.resting], [2, 0, true]);
  assert.equal(b.sell.best().price, 102);
  assert.equal(b.cancel(r.id).canceled, 2);
  assert.throws(() => b.cancel(r.id));
  b.check();
});

test('market remainders expire immediately, including on an empty book', () => {
  const b = new OrderBook();
  assert.equal(b.place(market('sell', 12)).canceled, 12);
  b.place(limit('buy', 79, 8));
  const r = b.place(market('sell', 15));
  assert.deepEqual([r.filled, r.remaining, r.canceled], [8, 0, 7]);
  assert.equal(b.open.size, 0);
  b.check();
});

test('bad commands do not mutate the book or consume an ID', () => {
  const b = new OrderBook();
  b.place(limit('buy', 101, 2), 'sim');
  const before = b.snapshot();
  for (const bad of [0, -1, '125', 2.1, null, NaN, Infinity, 999999999999]) {
    assert.throws(() => b.place(market('sell', bad)));
    assert.throws(() => b.place(limit('sell', bad, 1)));
  }
  assert.throws(() => b.place(market('bid', 2)));
  assert.throws(() => b.place({type: 'stop', side: 'buy', qty: 4}));
  assert.throws(() => b.cancel(1));
  assert.deepEqual(b.snapshot(), before);
});

test('snapshots, receipts and public arrays cannot mutate stored fills or makers', () => {
  const b = new OrderBook();
  b.place(limit('sell', 80, 5));
  const r = b.place(market('buy', 1));
  const s = b.snapshot();
  s.orders[0].qty = 200;
  s.trades[0].qty = 200;
  s.history[0] = 200;
  r.fills[0].qty = 200;
  assert.equal(b.snapshot().orders[0].qty, 4);
  assert.equal(b.snapshot().trades[0].qty, 1);
  assert.equal(b.snapshot().history[0], 80);
  b.check();
});

// An intentionally slow oracle: scan all open orders, sort by price and time,
// match a copy of that list. No ladder, aggregated level or FIFO Map.
class Reference {
  constructor() {
    this.open = [];
    this.seq = 0;
    this.volume = 0;
  }
  cancel(id) {
    const i = this.open.findIndex(o => o.id === id);
    this.seq++;
    return this.open.splice(i, 1)[0].qty;
  }
  place({side, price, qty, type}) {
    const id = ++this.seq;
    const direction = side === 'buy' ? 1 : -1;
    const candidates = this.open.filter(o => o.side !== side &&
      (type === 'market' || (o.price - price) * direction <= 0));
    candidates.sort((a, b) => (a.price - b.price) * direction || a.id - b.id);
    const fills = [];
    for (const m of candidates) {
      if (!qty) break;
      const size = Math.min(qty, m.qty);
      fills.push([m.id, m.price, size]);
      qty -= size;
      m.qty -= size;
      this.volume += size;
    }
    this.open = this.open.filter(o => o.qty);
    if (type === 'limit' && qty) this.open.push({id, side, price, qty});
    return fills;
  }
}

test('10,000 deterministic mixed events agree with an independent sorted-array model', () => {
  const b = new OrderBook(), ref = new Reference(), roll = randomSource(9817);
  for (let i = 0; i < 10000; i++) {
    if (ref.open.length && roll(7) === 0) {
      const id = ref.open[roll(ref.open.length)].id;
      assert.equal(b.cancel(id).canceled, ref.cancel(id));
    } else {
      const side = roll(5) < 2 ? 'buy' : 'sell';
      const qty = 1 + roll(50);
      const order = roll(5) ? limit(side, 98 + roll(6), qty) : market(side, qty);
      const r = b.place(order);
      assert.equal(r.filled + r.remaining + r.canceled, qty);
      assert.deepEqual(r.fills.map(f => [f.makerId, f.price, f.qty]), ref.place(order), 'event ' + i);
    }
    b.check();
    assert.equal(b.volume, ref.volume);
    assert.deepEqual([...b.open.values()].map(({id, side, price, qty}) => ({id, side, price, qty})), ref.open);
  }
});

test('seeded replay, clear, step and reset preserve deterministic quotes', () => {
  const sim = new Simulation(), other = new Simulation();
  const {asks, bids, last} = sim.state();
  assert.deepEqual([bids[0].price, asks[0].price, last], [9998, 10002, 10000]);
  assert.equal(sim.command({action: 'order', ...market('buy', 200)}).fills.at(-1).price, 10003);
  sim.command({action: 'reset'});
  for (let i = 0; i < 1000; i++) {
    sim.command({action: 'step'});
    other.command({action: 'step'});
    sim.book.check();
  }
  assert.deepEqual(sim.book.snapshot(), other.book.snapshot());
  assert.equal(sim.state().history.length, 120);
  assert.equal(sim.state().trades.length, 60);
  sim.command({action: 'run', running: true});
  sim.command({action: 'clear'});
  assert.equal(sim.state().running, false);
  assert.deepEqual(sim.book.snapshot(), new OrderBook().snapshot());
});
