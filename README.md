# OrderBook

A matching engine and interactive depth chart for **NOVA/USD**, a fictional market. Open a limit order, cross the spread, and follow each execution from the queue to the trade tape. Everything runs locally with synthetic data.

## Try it in a minute

Unzip the entire folder and open **index.html** in a modern browser. This starts an independent session in that tab. No Node.js installation, external service or build step is needed.

1. With the market paused, choose **Buy**, **Market**, enter **200** shares and submit. The first 190 shares execute at $100.02 across three orders. The final 10 execute at $100.03, leaving 53 shares at that level. Look at the last four trades.
2. Choose **Guide** and **Start with an empty book**. Add two sell limit orders of 10 shares each at $100.00. Buy 15 shares at market. The earlier sell order completes first, leaving 5 shares on the second. Cancel that remainder.
3. **Reset** restores the opening book. **Step** advances one simulated tick. **Play market** generates one tick every half second. Switch between cumulative depth and the last 120 execution prices.

### Share one book across local tabs

With Node.js 24, run the following from this folder.

```sh
node server.js
```

Visit [127.0.0.1:4173](http://127.0.0.1:4173/) in two tabs and place an order in one. Both see the same book and share the same simulated account. The root route opens `index.html?live=1` to enable this mode. Stop the server with Ctrl+C. To use another port, set the environment variable `PORT` before launching.

## Matching rules

- **Price first.** Buy orders take the cheapest eligible offers. Sell orders take the highest eligible bids. Each fill executes at the resting order's price.
- **Then time.** At a given price, the earliest order trades first. A partially filled order keeps its original place in the queue.
- **Limit orders** leave any remaining quantity resting at their limit. **Market orders** immediately discard any unfilled quantity. The receipt separately reports filled, remaining and canceled quantities.
- **Cancellation** removes only unfilled shares. An unknown, previously canceled or fully filled order is rejected. The UI cannot cancel the simulator's orders.

Prices are integer cents, from 1 to 100,000,000. Quantity is 1 to 1,000,000 whole shares. Book action IDs differ from execution IDs because a single action can produce many fills. The simulation keeps self-matching enabled for experiments.

### Reproduce a partial fill without the UI

```js
const { OrderBook } = require('./engine.js');
const book = new OrderBook();
book.place({ side: 'sell', type: 'limit', price: 10000, qty: 10 });
book.place({ side: 'sell', type: 'limit', price: 10000, qty: 10 });
const receipt = book.place({ side: 'buy', type: 'market', qty: 15 });
console.log(receipt.fills.map(f => [f.makerId, f.qty])); // [[1, 10], [2, 5]]
console.log(book.snapshot().asks); // [{ price: 10000, qty: 5, count: 1 }]
book.cancel(2);
book.check(); // throws on a structural inconsistency
```

## How it works

| Component | Responsibility |
| --- | --- |
| `engine.js` | The same matching engine runs in Node and in the browser. A seeded generator feeds it ordinary orders and cancellations, including the opening trades. |
| `client.js` | Adapts the UI to an in-tab engine or the local server. Ignores old revisions, disables commands while disconnected and resynchronizes on a fresh snapshot. |
| `server.js` | Accepts JSON commands over HTTP. Broadcasts complete snapshots with Server-Sent Events. Resets rotate the session ID so a delayed cancellation cannot affect a reused order number. |
| `app.js`, `style.css`, `index.html` | Order entry, charts, queue depth, tape and open orders. |

Each side stores sorted price keys with the best at the end. A price level contains its total quantity and an insertion-ordered `Map` of resting orders. A second map locates an order by ID. Appending at an existing price and canceling without removing a price level take expected constant time. Adding or deleting an interior level can move O(L) entries for L price levels. A new price uses binary search to locate the insertion point. A sweep visits the filled makers and removes emptied best levels from the end. For a much larger market, a balanced tree would limit the cost of changing the set of prices.

The local server processes each command synchronously once its body has arrived. HTTP POST carries the client commands. SSE is sufficient for the single downstream stream and handles browser reconnections. Full snapshots trade bandwidth for simple recovery on this small book.

## Verify and measure

No package installation required. These commands were run with Node.js 24.

```sh
node --test --test-isolation=none tests/*.test.js
node bench.js
```

The test suite compares each of **10,000 seeded actions** with an independent implementation that scans and sorts a flat order list. It also checks volume, uncrossed prices, queue order, aggregate quantities and ID indexing. Other tests cover market remainders, cancellation, invalid orders, deterministic replay, the browser adapter and two concurrent event streams on an ephemeral loopback port.

The benchmark prepares 100,000 deterministic commands, runs two warm-up passes and reports the median of seven timed passes. Each replay checks the final snapshot against the original. Timing includes matching, receipts and bounded history. It excludes generating inputs, validating the final snapshot, networking and drawing the UI.

| Reference run | Result |
| --- | ---: |
| Node.js 24.24.0, Windows x64, seed 15218 | 100,000 actions |
| Limit / market / cancel | 71,831 / 18,134 / 10,035 |
| Individual executions | 76,723 |
| Median elapsed time | 76.78 ms |
| Approximate in-memory rate | 1.30 million actions/s |

Performance depends on hardware, background load, order flow and depth. These numbers describe the matching loop alone. Run the script for local results.

## Boundaries

Each session lives in memory. The tape retains 60 fills and the chart holds 120 prices. Volume and fill count cover the full session, including any seeded trades. The demo caps user limit submissions once 512 orders are resting across both simulated and manual orders. The engine has a separate 4,096-order guard. All tabs in shared mode control one local simulation. There are no external quotes, brokerage connections, accounts, balance checks, fees or persistence. The server binds only to loopback.
