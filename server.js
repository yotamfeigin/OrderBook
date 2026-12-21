'use strict';
const {createServer} = require('node:http');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {Simulation} = require('./engine.js');

const files = new Map([
  ['/index.html', 'text/html'], ['/app.js', 'text/javascript'],
  ['/style.css', 'text/css'], ['/engine.js', 'text/javascript'],
  ['/client.js', 'text/javascript']
]);

function createDemo() {
  const sim = new Simulation();
  const clients = new Set();
  const serverId = randomUUID();
  let epoch = randomUUID();
  const encode = () => ({server: serverId, epoch, state: sim.state()});

  function broadcast() {
    const envelope = encode();
    const msg = 'data: ' + JSON.stringify(envelope) + '\n\n';
    for (const client of clients) {
      // A slow reader is cheaper to reconnect than to buffer unbounded snapshots.
      if (!client.write(msg)) client.destroy();
    }
    return envelope;
  }

  const server = createServer(async (req, res) => {
    const json = (status, value) => {
      res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
      res.end(JSON.stringify(value));
    };
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const port = server.address().port;
    const host = req.headers.host;
    if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
      return json(403, {error: 'Use the local address.'});
    }
    if (req.headers.origin && req.headers.origin !== 'http://' + host) {
      return json(403, {error: 'Use the local page.'});
    }
    const [url, search] = req.url.split('?');
    if (req.method === 'GET' && (url === '/' || (url === '/index.html' && !search))) {
      res.writeHead(302, {Location: '/index.html?live=1'});
      return res.end();
    }
    if (req.method === 'GET' && files.has(url)) {
      try {
        const bytes = await readFile(path.join(__dirname, url.slice(1)));
        res.writeHead(200, {'Content-Type': files.get(url) + '; charset=utf-8'});
        return res.end(bytes);
      } catch {
        return json(404, {error: 'Asset not found.'});
      }
    }
    if (req.method === 'GET' && url === '/events') {
      res.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8',
        'Connection': 'keep-alive'});
      clients.add(res);
      res.on('close', () => clients.delete(res));
      res.write('retry: 1000\ndata: ' + JSON.stringify(encode()) + '\n\n');
      return;
    }
    if (req.method === 'POST' && url === '/command') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return json(415, {error: 'Use JSON.'});
      }
      try {
        let raw = '';
        for await (const chunk of req) {
          if (raw.length + chunk.length > 4096) return json(413, {error: 'Command too large.'});
          raw += chunk;
        }
        const payload = JSON.parse(raw);
        if (payload?.epoch !== epoch) return json(409, {error: 'Book reset. Review the new prices.'});
        // No await between validation and broadcast. One event-loop turn per action.
        const result = sim.command(payload.command);
        if (['clear', 'reset'].includes(payload.command.action)) epoch = randomUUID();
        return json(200, {result, ...broadcast()});
      } catch (e) {
        return json(400, {error: e instanceof SyntaxError ? 'Invalid JSON.' : e.message});
      }
    }
    return json(404, {error: 'Unknown route.'});
  });

  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    if (sim.running) {
      sim.command({action: 'step'});
      broadcast();
    } else if (tick % 30 === 0) {
      for (const client of clients) client.write(': ping\n\n');
    }
  }, 500);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  return server;
}

module.exports = {createDemo};
if (require.main === module) {
  const server = createDemo();
  server.on('error', e => {
    console.error('Unable to start local demo:', e.message);
    process.exitCode = 1;
  });
  server.listen(Number(process.env.PORT ?? 4173), '127.0.0.1', () => {
    console.log('NOVA simulation at http://127.0.0.1:' + server.address().port + '/');
  });
}
