'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Load the unchanged browser scripts in isolated global scopes. This exercises
// the adapter without pulling in DOM emulation, a browser driver or a bundler.
function browser(url, extra = {}) {
  const scope = vm.createContext({
    queueMicrotask, URLSearchParams, location: new URL(url),
    clearInterval, setInterval, ...extra
  });
  for (const file of ['engine.js', 'client.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), scope);
  }
  return scope.OrderBookClient;
}

test('opening index.html runs a private session, needs no network, and closes cleanly', async () => {
  let mode, snapshot, timer;
  const api = browser('file:///some/folder/index.html', {
    setInterval(fn) { timer = fn; return 123; },
    clearInterval(handle) { assert.equal(handle, 123); timer = null; }
  }).connect((s, m) => { snapshot = s; mode = m; });
  await Promise.resolve();
  assert.equal(mode, 'local');
  const receipt = await api.send({action: 'order', side: 'buy', type: 'market', qty: 200});
  assert.equal(receipt.filled, 200);
  assert.equal(snapshot.last, 10003);
  assert.equal(snapshot.asks[0].qty, 53);
  await api.send({action: 'clear'});
  assert.equal(snapshot.trades.length, 0);
  await api.send({action: 'run', running: true});
  timer();
  assert.ok(snapshot.trades.length);
  api.close();
  assert.equal(timer, null);
  await assert.rejects(api.send({action: 'step'}));
});

test('live adapter ignores out-of-order revisions and recovers after reconnect', async () => {
  let stream, snapshot, mode, closes = 0;
  const api = browser('http://127.0.0.1:4173/index.html?live=1', {
    EventSource: class MockStream {
      constructor() { stream = this; }
      close() { closes++; }
    },
    fetch: async (url, options) => {
      const payload = JSON.parse(options.body);
      assert.equal(url, '/command');
      assert.equal(payload.epoch, 'a');
      return {ok: true, json: async () => ({
        result: {id: 41}, state: {revision: 3}, epoch: 'a', server: 'instance'
      })};
    }
  }).connect((s, m) => { snapshot = s; mode = m; });
  const emit = (epoch, revision, server = 'instance') =>
    stream.onmessage({data: JSON.stringify({epoch, server, state: {revision}})});
  await assert.rejects(api.send({action: 'reset'}));
  emit('a', 1);
  assert.equal(mode, 'live');
  const result = await api.send({action: 'step'});
  assert.equal(result.id, 41);
  emit('a', 2);
  assert.equal(snapshot.revision, 3);
  stream.onerror();
  assert.equal(mode, 'connecting');
  await assert.rejects(api.send({action: 'step'}));
  emit('a', 3);
  assert.equal(mode, 'live');
  emit('b', 4);
  emit('a', 3);
  assert.equal(snapshot.revision, 4);
  emit('c', 0, 'new-instance');
  assert.equal(snapshot.revision, 0);
  api.close();
  assert.equal(closes, 1);
});
