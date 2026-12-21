'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {createDemo} = require('../server.js');

test('two subscribers see the same orders; stale requests are rejected after a reset',
  {timeout: 8000}, async t => {
    const server = createDemo();
    const abort = new AbortController();
    t.after(() => {
      abort.abort();
      server.closeAllConnections();
      server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + server.address().port;
    async function subscribe() {
      const response = await fetch(root + '/events', {signal: abort.signal});
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      return async () => {
        while (true) {
          while (!buffer.includes('\n\n')) {
            const {value, done} = await reader.read();
            if (done) throw new Error('Unexpected end of event stream.');
            buffer += value;
          }
          const i = buffer.indexOf('\n\n');
          const line = buffer.slice(0, i).split('\n').find(s => s.startsWith('data: '));
          buffer = buffer.slice(i + 2);
          if (line) return JSON.parse(line.slice(6));
        }
      };
    }
    const [a, b] = await Promise.all([subscribe(), subscribe()]);
    const initial = await a();
    assert.deepEqual(initial, await b());
    const post = async (command, epoch = initial.epoch) => fetch(root + '/command', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({epoch, command})
    });
    assert.equal((await post({action: 'bogus'})).status, 400);
    const response = await (await post({action: 'order', type: 'limit', side: 'buy',
      price: 10000, qty: 50})).json();
    const received = await a();
    assert.deepEqual(received, await b());
    assert.deepEqual(received.state, response.state);
    assert.equal(received.state.orders[0].id, response.result.id);
    await post({action: 'reset'});
    const next = await a();
    assert.deepEqual(next, await b());
    assert.notEqual(next.epoch, initial.epoch);
    assert.equal((await post({action: 'cancel', id: response.result.id})).status, 409);
    assert.equal((await fetch(root + '/engine.js')).status, 200);
    assert.equal((await fetch(root + '/server.js')).status, 404);
    assert.equal((await fetch(root + '/events', {headers: {Origin: 'https://example.com'}})).status, 403);
  });
