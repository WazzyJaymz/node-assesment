#!/usr/bin/env node
'use strict';

/**
 * Mint a JWT for local exploration: `npm run token -- --account 1 --user u1`.
 * This script is for developer convenience; in production tokens come from
 * your IdP / auth service.
 */

require('dotenv').config();
const { signToken } = require('../src/utils/jwt');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const accountId = Number(arg('account', '1'));
const userId = arg('user', 'dev-user');
const role = arg('role', 'member');

const token = signToken({ accountId, userId, role });
console.log(token);
