#!/usr/bin/env node
'use strict';

/**
 * Live, two-tenant proof that Socket.IO realtime is wired correctly.
 *
 * What it does (against an already-running dev server)
 * ----------------------------------------------------
 *   1. Mints two JWTs: one for Acme (accountId=1) and one for Globex
 *      (accountId=2).
 *   2. Opens two Socket.IO connections — one per tenant — and listens on
 *      every event the realtime layer emits (`variable.updated`,
 *      `calculation.updated`, `calculation.failed`).
 *   3. Fires a real HTTP `PUT /variables/1` as Acme, changing baseRate
 *      from 2.5 → 4. The internal pipeline runs:
 *
 *         HTTP PUT
 *           └─► variableService.updateValue
 *                 └─► eventBus.emit(VariableUpdated)
 *                       ├─► recalculationService observer
 *                       │     └─► eventBus.emit(CalculationUpdated)
 *                       └─► socket.js bridge
 *                             └─► io.to('account:1').emit(...)
 *
 *   4. Waits for the events to arrive (with a timeout), then restores
 *      variable 1 to 2.5 so the demo is idempotent.
 *   5. Prints a green/red transcript and exits 0/1.
 *
 * The asserted properties
 * -----------------------
 *   - Acme client SAW `variable.updated` with value=4 (push works).
 *   - Acme client SAW `calculation.updated` with calculatedValue=24
 *     (full HTTP→service→bus→socket pipeline works).
 *   - Globex client SAW NOTHING (rooms isolate tenants — multi-tenancy
 *     extends from REST into the realtime layer).
 *   - Reset (4 → 2.5) re-emits a second `calculation.updated` with
 *     calculatedValue=22.5 (state is restored cleanly).
 *
 * This is the strongest "yes, sockets work" evidence short of the
 * automated integration test (`npm run test:problem2:integration`)
 * because it runs against the same long-lived process you'd be
 * showing to anyone reviewing the project.
 *
 * Usage
 * -----
 *   # in one terminal
 *   npm run dev
 *
 *   # in another terminal
 *   npm run socket:demo
 *   # or with a non-default host:
 *   npm run socket:demo -- --host http://localhost:3000 --timeout 5000
 */

require('dotenv').config();
const { io: Client } = require('socket.io-client');
const { signToken } = require('../src/utils/jwt');

const ACME = 1;
const GLOBEX = 2;

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const HOST = arg('host', 'http://localhost:3000');
const TIMEOUT_MS = Number(arg('timeout', '5000'));

// --- Tiny TTY helpers --------------------------------------------------
const isTty = process.stdout.isTTY;
const c = {
  reset: isTty ? '\x1b[0m' : '',
  bold: isTty ? '\x1b[1m' : '',
  dim: isTty ? '\x1b[2m' : '',
  green: isTty ? '\x1b[32m' : '',
  red: isTty ? '\x1b[31m' : '',
  yellow: isTty ? '\x1b[33m' : '',
  cyan: isTty ? '\x1b[36m' : '',
};

function ok(msg) {
  console.log(`  ${c.green}✓${c.reset} ${msg}`);
}
function fail(msg) {
  console.log(`  ${c.red}✗${c.reset} ${msg}`);
}
function info(msg) {
  console.log(`${c.dim}${msg}${c.reset}`);
}
function header(msg) {
  console.log(`\n${c.bold}${msg}${c.reset}`);
}

// --- Token + transport helpers -----------------------------------------

function mint(accountId, label) {
  return signToken({ accountId, userId: `socket-demo-${label}` });
}

function connect(token, label) {
  const sock = Client(HOST, {
    reconnection: false,
    auth: { token },
    transports: ['websocket'],
    timeout: 4000,
  });
  const inbox = [];
  for (const event of ['variable.updated', 'calculation.updated', 'calculation.failed']) {
    sock.on(event, (payload) => {
      inbox.push({ event, payload, at: Date.now() });
    });
  }
  return new Promise((resolve, reject) => {
    sock.once('connect', () => resolve({ sock, inbox, label }));
    sock.once('connect_error', (err) => reject(err));
  });
}

async function http(method, path, body, token) {
  const url = new URL(path, HOST);
  const init = {
    method,
    headers: { Authorization: `Bearer ${token}` },
  };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} on ${method} ${path}`);
    err.body = json;
    throw err;
  }
  return json;
}

function waitFor(predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start >= timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

// --- The demo ----------------------------------------------------------

async function main() {
  header(`Socket.IO realtime proof — host=${HOST}, timeout=${TIMEOUT_MS}ms`);
  info(`Tenants under test: Acme=${ACME}, Globex=${GLOBEX}`);

  // 1. Sanity-check the API is up before opening sockets.
  try {
    await http('GET', '/health', undefined, ''); // /health is public
    info(`/health is reachable.`);
  } catch (err) {
    fail(`Cannot reach ${HOST}/health. Is \`npm run dev\` running?`);
    info(String(err.message));
    process.exit(2);
  }

  const tokenA = mint(ACME, 'acme');
  const tokenB = mint(GLOBEX, 'globex');

  let sockA;
  let sockB;
  try {
    [sockA, sockB] = await Promise.all([
      connect(tokenA, 'acme'),
      connect(tokenB, 'globex'),
    ]);
    info(`Sockets connected: Acme=${sockA.sock.id}, Globex=${sockB.sock.id}`);
  } catch (err) {
    fail(`Socket connection failed: ${err.message}`);
    process.exit(2);
  }

  let exitCode = 0;
  let originalValue = 2.5;
  try {
    // Capture the current Acme baseRate so we can restore it.
    const baseRate = await http('GET', '/variables/1', undefined, tokenA);
    originalValue = Number(baseRate.value);
    info(`Pre-demo: variables/1 (Acme) = ${originalValue}`);

    // 2. Trigger a variable change on Acme and watch the events flow.
    header('Step 1 — Acme PUT /variables/1 with value=4');
    await http('PUT', '/variables/1', { value: 4 }, tokenA);

    try {
      await waitFor(
        () =>
          sockA.inbox.some((e) => e.event === 'variable.updated') &&
          sockA.inbox.some(
            (e) =>
              e.event === 'calculation.updated' &&
              Number(e.payload.calculatedValue) === 24
          ),
        TIMEOUT_MS
      );
    } catch {
      // fall through to assertions
    }

    const acmeVarUpd = sockA.inbox.find((e) => e.event === 'variable.updated');
    const acmeCalcUpd = sockA.inbox.find(
      (e) => e.event === 'calculation.updated' && Number(e.payload.calculatedValue) === 24
    );

    if (acmeVarUpd && Number(acmeVarUpd.payload.newValue) === 4) {
      ok(`Acme received variable.updated { variableId=${acmeVarUpd.payload.variableId}, newValue=4 }`);
    } else {
      fail(`Acme did NOT receive variable.updated within ${TIMEOUT_MS}ms`);
      exitCode = 1;
    }
    if (acmeCalcUpd) {
      ok(`Acme received calculation.updated { calculationId=${acmeCalcUpd.payload.calculationId}, calculatedValue=24 }`);
    } else {
      fail(`Acme did NOT receive calculation.updated with calculatedValue=24`);
      exitCode = 1;
    }

    // Give the bus one extra tick to surface any (illegal) cross-tenant leak.
    await new Promise((r) => setTimeout(r, 250));

    if (sockB.inbox.length === 0) {
      ok(`Globex received nothing — tenant rooms isolate the realtime layer`);
    } else {
      fail(`Globex received ${sockB.inbox.length} event(s) — TENANT LEAK`);
      for (const e of sockB.inbox) {
        info(`     - ${e.event} ${JSON.stringify(e.payload)}`);
      }
      exitCode = 1;
    }

    // 3. Restore variable to its original value and assert recalculation
    //    re-emits.
    header(`Step 2 — Restore variables/1 → ${originalValue}`);
    sockA.inbox.length = 0;
    await http('PUT', '/variables/1', { value: originalValue }, tokenA);

    const expectedReset = originalValue + 10 * 2;
    try {
      await waitFor(
        () =>
          sockA.inbox.some(
            (e) =>
              e.event === 'calculation.updated' &&
              Number(e.payload.calculatedValue) === expectedReset
          ),
        TIMEOUT_MS
      );
    } catch {
      // fall through
    }
    const reset = sockA.inbox.find(
      (e) => e.event === 'calculation.updated' && Number(e.payload.calculatedValue) === expectedReset
    );
    if (reset) {
      ok(`Acme received calculation.updated { calculatedValue=${expectedReset} } after reset`);
    } else {
      fail(`Acme did NOT receive a reset calculation.updated within ${TIMEOUT_MS}ms`);
      exitCode = 1;
    }

    header(exitCode === 0 ? `${c.green}PASS${c.reset} — sockets work end-to-end and isolate tenants` :
      `${c.red}FAIL${c.reset} — see assertions above`);
  } catch (err) {
    fail(`Unexpected error: ${err.message}`);
    if (err.body) info(`     body: ${JSON.stringify(err.body)}`);
    exitCode = 1;
  } finally {
    sockA?.sock.close();
    sockB?.sock.close();
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
