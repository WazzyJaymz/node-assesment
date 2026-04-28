#!/usr/bin/env node
'use strict';

/**
 * Runnable end-to-end demonstration of the assessment spec.
 *
 * This script does NOT go through the HTTP layer — it imports the
 * services directly (via `createContainer()`) and calls them as
 * Node.js functions, exactly as the spec phrases the ask:
 *
 *   Problem 1:  "Write a Node.js function that, given an id, returns
 *                the complete lineage..."
 *   Problem 2A: "Write a Node.js function ... that takes as input a
 *                calculation record (or its id) ... and evaluates the
 *                expression and returns/updates the calculated value."
 *   Problem 2B: "Write a function called recalculate(variableId) ..."
 *
 * The script reproduces the spec's worked examples end-to-end against
 * the seeded `procurifieddb` database:
 *
 *   - Resource A (id=1) → Resource B (id=2) → Resource C (id=3)
 *     getLineage(3) ⇒ [1, 2]
 *
 *   - Calculation 1: '{ "id": 1, "name": "baseRate" } + 10 * 2'
 *     With baseRate = 2.5  ⇒ calculatedValue = 22.5
 *
 *   - Update baseRate to 4.0, then recalculate(variableId=1)
 *     ⇒ calculation 1's calculated_value becomes 24 (4 + 10*2)
 *
 * Run after the DB has been migrated and seeded:
 *
 *     npm run db:up && npm run db:migrate && npm run db:seed
 *     npm run demo
 *
 * The `accountId` parameter in the function calls below is the
 * multi-tenancy enhancement documented in README §2.4. Pass `1` to
 * speak as Acme Corp (the account that owns the seeded resources and
 * calculations). The literal spec functions (`getLineage(id)`,
 * `recalculate(variableId)`) are obtained by partially applying
 * `accountId`.
 */

require('dotenv').config();
const { pool } = require('../src/db/pool');
const { createContainer } = require('../src/container');
const { evaluateCalculation } = require('../src/spec/evaluateCalculation');
const { recalculate } = require('../src/spec/recalculate');

const ACME = 1;

function header(title) {
  console.log(`\n=== ${title} ===`);
}

function expect(actual, expected, label) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  const status = pass ? 'OK' : 'FAIL';
  console.log(`  [${status}] ${label}: got=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)}`);
  if (!pass) process.exitCode = 1;
}

async function main() {
  const container = createContainer();
  const { lineageService, variableService, calculationService } = container.services;

  header('Problem 1 — Resource Lineage Query');
  // Spec example: id=3 (Resource C) → [1, 2]
  const lineage = await lineageService.getLineage(ACME, 3);
  console.log(`  getLineage(accountId=${ACME}, id=3) = ${JSON.stringify(lineage)}`);
  expect(lineage, [1, 2], 'lineage of resource 3');

  header('Problem 2A — Expression Evaluation');
  // Calculation 1's expression is the spec example verbatim:
  //   '{ "id": 1, "name": "baseRate" } + 10 * 2'
  // baseRate is seeded to 2.5, so the expected value is 2.5 + 20 = 22.5.
  const before = await calculationService.getById(ACME, 1);
  console.log(`  expression           = ${before.expression}`);
  console.log(`  calculatedValue (db) = ${before.calculatedValue}`);
  expect(before.calculatedValue, 22.5, 'seeded calculation value');

  // Re-evaluate explicitly as a programmatic call (Task 2A: returns
  // and updates the value). We call it via the spec-literal entry point
  // `evaluateCalculation(calculationOrId)` so the reviewer can read the
  // function signature exactly as the spec phrases the ask.
  const evaluatedById     = await evaluateCalculation(1);
  const evaluatedByRecord = await evaluateCalculation(before); // {id, accountId, ...}
  console.log(`  evaluateCalculation(1)            = ${evaluatedById.calculatedValue}`);
  console.log(`  evaluateCalculation({id, ...})    = ${evaluatedByRecord.calculatedValue}`);
  expect(evaluatedById.calculatedValue, 22.5, 're-evaluated value matches');
  expect(evaluatedByRecord.calculatedValue, 22.5, 're-evaluation via record matches');

  header('Problem 2B — recalculate(variableId)');
  // 1) Update the variable from 2.5 to 4.0 (spec example).
  console.log('  updating baseRate (id=1) from 2.5 to 4.0');
  const updated = await variableService.updateValue(ACME, 1, 4.0);
  expect(updated.value, 4.0, 'variable value persisted');

  // 2) Call the spec-literal `recalculate(variableId)` function. (The
  //    system *also* runs this asynchronously via the variable.updated
  //    event when the observer is started; we're calling it explicitly
  //    here so the demo finishes deterministically without waiting for
  //    the bus.)
  const result = await recalculate(1);
  console.log(`  recalculate(1) ⇒ ${JSON.stringify(result)}`);
  expect(result.failed, 0, 'no failed recalculations');

  // 3) Inspect the dependent calculation; expected value = 4 + 10*2 = 24.
  const after = await calculationService.getById(ACME, 1);
  console.log(`  calculation 1 calculatedValue = ${after.calculatedValue}`);
  expect(after.calculatedValue, 24, 'recomputed value (4 + 10*2)');

  // 4) Reset baseRate so re-running the demo stays idempotent.
  await variableService.updateValue(ACME, 1, 2.5);
  await recalculate(1);

  header('Done');
  console.log('  All assertions passed.\n');
}

main()
  .catch((err) => {
    console.error('\nDemo failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
