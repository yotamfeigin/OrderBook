/* global NovaExchange */
(function (root) {
  'use strict';

  function connect(listener) {
    let closed = false;
    const live = (location.hostname === '127.0.0.1' || location.hostname === 'localhost')
      && (location.protocol === 'http:' || location.protocol === 'https:')
      && new URLSearchParams(location.search).get('live') === '1';

    if (!live) {
      const sim = new NovaExchange.Simulation();
      const render = () => { if (!closed) listener(sim.state(), 'local'); };
      const timer = setInterval(() => {
        if (sim.running) {
          sim.command({action: 'step'});
          render();
        }
      }, 500);
      queueMicrotask(render);
      return {
        async send(command) {
          if (closed) throw new Error('Disconnected.');
          const result = sim.command(command);
          render();
          return result;
        },
        close() {
          closed = true;
          clearInterval(timer);
        }
      };
    }

    const events = new EventSource('/events');
    let epoch = null;
    let server = null;
    let revision = -1;
    let snapshot;
    let connected = false;
    function receive(message, fromStream, requestedEpoch) {
      if (closed) return;
      if (server !== message.server) {
        if (!fromStream) return; // stale HTTP response after a server restart
        server = message.server;
        revision = -1;
      }
      if (!fromStream && requestedEpoch !== epoch) return;
      const refresh = !connected && fromStream;
      if (fromStream) connected = true;
      if (message.state.revision < revision || (!refresh && message.state.revision === revision)) return;
      epoch = message.epoch;
      revision = message.state.revision;
      snapshot = message.state;
      listener(snapshot, connected ? 'live' : 'connecting');
    }

    events.onmessage = event => receive(JSON.parse(event.data), true);
    events.onerror = () => {
      connected = false;
      if (!closed && snapshot) listener(snapshot, 'connecting');
    };
    return {
      async send(command) {
        if (closed || !connected) throw new Error('Waiting for the local server.');
        const requestedEpoch = epoch;
        const response = await fetch('/command', {
          method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({epoch, command})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        receive(data, false, requestedEpoch);
        return data.result;
      },
      close() {
        closed = true;
        events.close();
      }
    };
  }
  root.OrderBookClient = {connect};
})(globalThis);
