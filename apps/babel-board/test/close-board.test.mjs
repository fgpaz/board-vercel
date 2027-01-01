import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeBoard } from '../src/close-board.mjs';
import { inspect } from 'node:util';

const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); };
const timeout = (promise, ms = 5000) => Promise.race([promise, new Promise((_, reject) => { const t = setTimeout(() => reject(new Error('timeout')), ms); t.unref(); })]);

if (process.argv.includes('--signal-child')) {
  const calls = [];
  const server = http.createServer((req, res) => { calls.push('request'); process.send('request'); setTimeout(() => res.end('ok'), 300); });
  await listen(server);
  const close = closeBoard({ server, files: { close() { calls.push('files'); } }, postLedger: null, backend: { close() { calls.push('backend'); } }, log() {}, exit(code) { process.send({ code, calls }, () => process.disconnect()); } });
  process.on('SIGTERM', close);
  process.send({ port: server.address().port });
} else {
  test('drains a real in-flight request before closing resources', async () => {
    let finish;
    const received = new Promise(resolve => { finish = resolve; });
    let respond;
    const server = http.createServer((req, res) => { respond = () => res.end('ok'); finish(); });
    await listen(server);
    const response = new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: server.address().port, agent: false }, res => { let body = ''; res.on('data', c => body += c); res.on('end', () => resolve(body)); }).on('error', reject));
    await timeout(received);
    const calls = [];
    const close = closeBoard({ server, files: { close() { calls.push('files'); } }, postLedger: { close() { calls.push('ledger'); } }, backend: { close() { calls.push('backend'); } }, exit(code) { calls.push(`exit:${code}`); }, log() {} });
    const closing = close();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [], 'resources must remain open until the request drains');
    respond();
    assert.equal(await timeout(response), 'ok');
    await timeout(closing);
    assert.deepEqual(calls, ['files', 'ledger', 'backend', 'exit:0']);
  });

  test('cuts an open event stream and lets an in-flight write finish', async () => {
    let finish;
    const writing = new Promise(resolve => { finish = resolve; });
    let respond;
    const server = http.createServer((req, res) => {
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); }
      else { respond = () => res.end('saved'); finish(); }
    });
    // As in production, closeBoard exists before the first request arrives.
    const calls = [];
    const close = closeBoard({ server, files: { close() {} }, postLedger: null, backend: { close() {} }, exit(code) { calls.push(code); }, log() {} });
    await listen(server);
    const target = { host: '127.0.0.1', port: server.address().port, agent: false };
    const streamCut = new Promise(resolve => http.get({ ...target, headers: { accept: 'text/event-stream' } }, res => { res.resume(); res.on('error', () => {}); res.on('close', resolve); }));
    const written = new Promise((resolve, reject) => http.request({ ...target, method: 'POST' }, res => { let body = ''; res.on('data', c => body += c); res.on('end', () => resolve(body)); }).on('error', reject).end());
    await timeout(writing);
    const closing = close();
    await timeout(streamCut);
    assert.deepEqual(calls, []);
    respond();
    assert.equal(await timeout(written), 'saved');
    await timeout(closing);
    assert.deepEqual(calls, [0]);
  });

  for (const failing of ['server', 'files', 'ledger', 'backend']) {
    test(`continues cleanup and exits nonzero after ${failing} failure without leaking error`, async () => {
      const calls = [], logs = [], secret = 'SENSITIVE-FAILURE-MARKER';
      const resource = name => ({ close() { calls.push(name); if (name === failing) throw new Error(secret); } });
      const server = http.createServer();
      await listen(server);
      if (failing === 'server') {
        const realClose = server.close.bind(server);
        server.close = callback => realClose(() => callback(new Error(secret)));
      }
      const close = closeBoard({ server, files: resource('files'), postLedger: resource('ledger'), backend: resource('backend'), exit(code) { calls.push(`exit:${code}`); }, log(...args) { logs.push(args); } });
      await timeout(close());
      assert.deepEqual(calls, ['files', 'ledger', 'backend', 'exit:1']);
      assert.ok(logs.length > 0, 'failure must be logged');
      assert.ok(!inspect(logs, { depth: 10 }).includes(secret), 'logs must be sanitized');
    });
  }

  test('two SIGTERMs invoke shutdown once in an isolated child', async () => {
    const child = spawn(process.execPath, [process.argv[1], '--signal-child'], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = ''; child.stderr.on('data', c => stderr += c);
    const exited = once(child, 'exit');
    const messages = []; child.on('message', m => messages.push(m));
    const waitMessage = async predicate => { while (!messages.some(predicate)) await timeout(once(child, 'message')); return messages.find(predicate); };
    try {
      const { port } = await waitMessage(m => m && m.port);
      const response = new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, agent: false }, res => { res.resume(); res.on('end', resolve); }).on('error', reject));
      await waitMessage(m => m === 'request');
      child.kill('SIGTERM'); child.kill('SIGTERM');
      await timeout(response);
      const result = await waitMessage(m => m && Object.hasOwn(m, 'code'));
      assert.equal(result.code, 0);
      assert.deepEqual(result.calls, ['request', 'files', 'backend']);
      const [code, signal] = await timeout(exited);
      assert.equal(signal, null, stderr); assert.equal(code, 0, stderr);
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
  });
}
