/* NOVA/USD simulator. Pure JS, shared by the browser and the local Node server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NovaExchange = factory();
})(globalThis, function () {
  'use strict';

  const MAX_PRICE = 100_000_000;
  const MAX_QTY = 1_000_000;
  const MAX_OPEN = 4096;
  const MAX_ACTIONS = 1_000_000_000; // caps even lifetime volume below 2^53

  function integer(n, max, label) {
    if (!Number.isSafeInteger(n) || n < 1 || n > max) {
      throw new RangeError(label + ' must be an integer from 1 to ' + max + '.');
    }
  }

  // Worst to best, so removing the best level never shifts the rest.
  // JS Maps iterate in insertion order. Their first entry is the oldest maker.
  class Ladder {
    constructor(side) {
      this.side = side;
      this.levels = new Map();
      this.prices = [];
    }

    position(price) {
      let low = 0;
      let high = this.prices.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const worse = this.side === 'buy'
          ? this.prices[mid] < price : this.prices[mid] > price;
        if (worse) low = mid + 1;
        else high = mid;
      }
      return low;
    }

    best() {
      return this.levels.get(this.prices[this.prices.length - 1]);
    }

    add(order) {
      if (!this.levels.has(order.price)) {
        this.prices.splice(this.position(order.price), 0, order.price);
        this.levels.set(order.price, {price: order.price, qty: 0, queue: new Map()});
      }
      const level = this.levels.get(order.price);
      level.queue.set(order.id, order);
      level.qty += order.qty;
    }

    reduce(order, qty) {
      const level = this.levels.get(order.price);
      level.qty -= qty;
      order.qty -= qty;
      if (!order.qty) level.queue.delete(order.id);
      if (!level.qty) {
        this.levels.delete(order.price);
        if (order.price === this.prices[this.prices.length - 1]) this.prices.pop();
        else this.prices.splice(this.position(order.price), 1);
      }
    }

    depth() {
      return this.prices.slice().reverse().map(price => {
        const level = this.levels.get(price);
        return {price, qty: level.qty, count: level.queue.size};
      });
    }
  }

  class OrderBook {
    constructor() {
      this.buy = new Ladder('buy');
      this.sell = new Ladder('sell');
      this.open = new Map();
      this.seq = 0;
      this.volume = 0;
      this.tradeCount = 0;
      this.reference = null;
      this.history = [];
      this.trades = [];
    }

    next() {
      if (this.seq >= MAX_ACTIONS) throw new RangeError('Session limit reached. Reset the book.');
      return ++this.seq;
    }

    place({side, type, price, qty}, owner = 'user') {
      if (side !== 'buy' && side !== 'sell') throw new TypeError('Choose buy or sell.');
      if (type !== 'market' && type !== 'limit') throw new TypeError('Choose market or limit.');
      integer(qty, MAX_QTY, 'Quantity');
      if (type === 'limit') integer(price, MAX_PRICE, 'Limit price in cents');
      if (type === 'limit' && this.open.size >= MAX_OPEN) {
        throw new RangeError('Open order limit reached. Cancel a resting order first.');
      }

      const id = this.next();
      const original = qty;
      const opposite = side === 'buy' ? this.sell : this.buy;
      const fills = [];
      while (qty) {
        const level = opposite.best();
        if (!level) break;
        if (type === 'limit' && (side === 'buy' ? price < level.price : price > level.price)) break;

        const maker = level.queue.values().next().value;
        const done = Math.min(qty, maker.qty);
        opposite.reduce(maker, done);
        if (!maker.qty) this.open.delete(maker.id);
        qty -= done;

        const fill = {seq: ++this.tradeCount, side, price: level.price, qty: done,
          makerId: maker.id, takerId: id};
        fills.push(fill);
        this.volume += done;
        if (this.reference === null) this.reference = fill.price;
        this.history.push(fill.price);
        if (this.history.length > 120) this.history.shift();
        this.trades.unshift({...fill});
        if (this.trades.length > 60) this.trades.pop();
      }

      const remaining = type === 'limit' ? qty : 0;
      if (remaining) {
        const order = {id, side, price, original, qty: remaining, owner};
        this[side].add(order);
        this.open.set(id, order);
      }
      return {id, filled: original - qty, remaining, canceled: qty - remaining,
        resting: remaining > 0, fills};
    }

    cancel(id, owner = 'user') {
      integer(id, MAX_ACTIONS, 'Order ID');
      const order = this.open.get(id);
      if (!order || order.owner !== owner) throw new Error('This order is no longer open.');
      this.next();
      const canceled = order.qty;
      this[order.side].reduce(order, canceled);
      this.open.delete(id);
      return {id, canceled};
    }

    snapshot() {
      return {
        seq: this.seq, bids: this.buy.depth(), asks: this.sell.depth(),
        orders: [...this.open.values()].filter(o => o.owner === 'user').map(o => ({...o})),
        trades: this.trades.map(trade => ({...trade})), history: this.history.slice(),
        tradeCount: this.tradeCount, volume: this.volume,
        last: this.history.length ? this.history[this.history.length - 1] : null,
        reference: this.reference
      };
    }

    // Expensive structural checks for tests and debugging, off the matching path.
    check() {
      const seen = new Set();
      const assert = truth => { if (!truth) throw new Error('Order book invariant failed.'); };
      for (const side of [this.buy, this.sell]) {
        assert(side.levels.size === side.prices.length);
        side.prices.forEach((price, i) => {
          assert(side.position(price) === i);
          const level = side.levels.get(price);
          assert(level.price === price && level.qty > 0 && level.queue.size);
          let sum = 0, previous = 0;
          for (const [id, o] of level.queue) {
            assert(previous < id && id === o.id && !seen.has(id));
            assert(o.side === side.side && o.price === price && this.open.get(id) === o);
            assert(o.qty > 0 && o.qty <= o.original);
            seen.add(id);
            previous = id;
            sum += o.qty;
          }
          assert(sum === level.qty);
        });
      }
      assert(seen.size === this.open.size);
      if (this.buy.best() && this.sell.best()) assert(this.buy.best().price < this.sell.best().price);
      return true;
    }
  }

  function randomSource(seed) {
    let x = seed >>> 0;
    return n => {
      x = (Math.imul(1664525, x) + 1013904223) >>> 0;
      return Math.floor(x / 4294967296 * n);
    };
  }

  // This layer only issues ordinary exchange operations. No fabricated fills.
  class Simulation {
    constructor(seed = 409) {
      this.seed = seed;
      this.revision = 0;
      this.reset(true);
    }

    reset(seedDepth) {
      this.running = false;
      this.book = new OrderBook();
      this.random = randomSource(this.seed);
      this.center = 10000;
      if (!seedDepth) return;
      let price = 9957;
      for (let i = 0; i < 120; i++) {
        price += this.random(11) - 5 + Math.round((10000 - price) / (120 - i));
        if (i === 119) price = this.center;
        const side = this.random(2) ? 'buy' : 'sell';
        const qty = 3 + this.random(64);
        this.book.place({side, qty, type: 'limit', price}, 'sim');
        this.book.place({side: side === 'buy' ? 'sell' : 'buy', qty, type: 'market'}, 'sim');
      }
      this.replenish();
    }

    replenish() {
      // Remove stale simulated quotes. Never relocate the user's resting orders.
      for (const o of this.book.open.values()) {
        if (o.owner !== 'sim') continue;
        const distance = (o.price - this.center) * (o.side === 'buy' ? -1 : 1);
        if (distance < 2 || distance > 17 || this.random(75) === 0) {
          this.book.cancel(o.id, 'sim');
        }
      }
      for (let i = 2; i <= 17; i++) {
        for (const side of ['buy', 'sell']) {
          const price = this.center + (side === 'buy' ? -i : i);
          if (this.book[side].levels.has(price)) continue;
          const orders = 1 + this.random(3);
          for (let j = 0; j < orders; j++) {
            const qty = 8 + this.random(85);
            this.book.place({side, qty, type: 'limit', price}, 'sim');
          }
        }
      }
    }

    step() {
      this.center = Math.max(9800, Math.min(10200, this.center + this.random(5) - 2));
      this.replenish();
      const side = this.random(2) ? 'buy' : 'sell';
      return this.book.place({side, type: 'market', qty: 2 + this.random(55)}, 'sim');
    }

    command(cmd) {
      if (!cmd || typeof cmd !== 'object') throw new TypeError('Expected a command.');
      let result = {};
      switch (cmd.action) {
        case 'order':
          if (cmd.type === 'limit' && this.book.open.size >= 512) {
            throw new RangeError('Demo capacity reached. Cancel a resting order first.');
          }
          result = this.book.place(cmd);
          break;
        case 'cancel': result = this.book.cancel(cmd.id); break;
        case 'clear': this.reset(false); break;
        case 'reset': this.reset(true); break;
        case 'step': result = this.step(); break;
        case 'run':
          if (typeof cmd.running !== 'boolean') throw new TypeError('Expected a boolean.');
          this.running = cmd.running;
          break;
        default: throw new TypeError('Unknown command.');
      }
      this.revision++;
      return result;
    }

    state() {
      return {...this.book.snapshot(), running: this.running, revision: this.revision};
    }
  }

  return {OrderBook, Simulation, randomSource};
});
