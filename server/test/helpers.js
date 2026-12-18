/**
 * Test helpers for the Plant (PMS) API. No database: model methods are
 * stubbed per test with t.mock.method, and the routes are mounted on a tiny
 * express app whose "sign-in" reads the user from a test header.
 *
 * Require this file before anything that loads routes/pms.routes.js — the
 * routes take `authenticate` from middleware/auth when they load.
 */
const express = require('express');
const auth = require('../src/middleware/auth');
const ApiError = require('../src/utils/ApiError');

// One fake account per desk (role plant_staff, the desk ticked in modules).
const user = (key, modules, role = 'plant_staff') => ({
  _id: `64b0000000000000000000${key}`,
  name: `Test ${key}`,
  role,
  modules,
  isActive: true,
});
const USERS = {
  admin: user('01', [], 'admin'),
  stores: user('02', ['pms_stores']),
  purchase: user('03', ['pms_purchase']),
  qc: user('04', ['pms_qc']),
  production: user('05', ['pms_production']),
  planning: user('06', ['pms_planning']),
  accounts: user('07', ['pms_accounts']),
  management: user('08', ['pms_management']),
  sales: user('09', ['leads'], 'sales_exec'),
};

// Stand-in for the JWT check: `x-test-user: stores` signs in as the store keeper.
auth.authenticate = (req, _res, next) => {
  const who = USERS[req.headers['x-test-user']];
  if (!who) return next(ApiError.unauthorized('Access token missing'));
  req.user = who;
  return next();
};

const pmsRoutes = require('../src/routes/pms.routes');
const { errorHandler } = require('../src/middleware/error');

/** The plant routes on a bare app, the way app.js mounts them under /api. */
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/pms', pmsRoutes);
  app.use(errorHandler);
  return app;
}

/** Starts the app on a free port; returns request(who, method, path, body, headers) and close(). */
async function startApp() {
  const server = buildApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/pms`;
  const request = async (who, method, path, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json', ...(who ? { 'x-test-user': who } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  };
  const close = () => new Promise((resolve) => server.close(resolve));
  return { request, close };
}

/**
 * What a stubbed Mongoose query returns: chainable (.select/.sort/.lean/…)
 * and awaitable, resolving to `rows`.
 */
function query(rows) {
  const q = {
    then: (ok, fail) => Promise.resolve(rows).then(ok, fail),
    catch: (fail) => Promise.resolve(rows).catch(fail),
  };
  for (const m of ['select', 'sort', 'lean', 'populate', 'limit', 'skip', 'session']) q[m] = () => q;
  return q;
}

module.exports = { USERS, buildApp, startApp, query };
