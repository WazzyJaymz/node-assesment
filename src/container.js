'use strict';

/**
 * Composition root.
 *
 * One place where the entire dependency graph is wired up. Application
 * code (`app.js`, `server.js`) and tests build their world from here.
 *
 * Why a hand-rolled container instead of an IoC framework
 * --------------------------------------------------------
 *   * The graph is small (a handful of services and repositories) so a
 *     library would add more cognitive load than it removes.
 *   * Plain factory functions keep the dependency arrows visible in
 *     code review - no annotation magic, no string token registries.
 *   * Tests can call any factory with mock dependencies directly. The
 *     container is just one valid composition; another valid one is the
 *     test's own `createCalculationService({ ...mocks })` call.
 *
 * The returned graph is intentionally read-only and includes the
 * collaborators tests sometimes need (the bus, the events catalogue,
 * the transaction helper) so that integration tests can do the same
 * `recalculation.start()` ceremony they used to.
 */

const env = require('./config/env');
const logger = require('./config/logger');

const { withTenantClient, withPrivilegedClient } = require('./db/tenantContext');
const { bus, Events } = require('./events/eventBus');

const { parseExpression } = require('./services/expressionParser');
const { evaluateExpression, ExpressionEvalError } = require('./services/expressionEvaluator');

const { createResourceRepository } = require('./repositories/resourceRepository');
const { createVariableRepository } = require('./repositories/variableRepository');
const { createCalculationRepository } = require('./repositories/calculationRepository');

const { createLineageService } = require('./services/lineageService');
const { createVariableService } = require('./services/variableService');
const { createCalculationService } = require('./services/calculationService');
const { createRecalculationService } = require('./services/recalculationService');

const { createLineageController } = require('./controllers/lineageController');
const { createVariableController } = require('./controllers/variableController');
const { createCalculationController } = require('./controllers/calculationController');
const { createAuthController } = require('./controllers/authController');

const { signToken } = require('./utils/jwt');

let cached;

/**
 * Build the production graph. The container is memoised because every
 * collaborator is stateless or has its own internal singleton (the pg
 * pool, the EventEmitter), so creating it twice would just waste closure
 * allocations and risk subscribing the recalculation observer twice.
 *
 * Pass `{ fresh: true }` (or use `resetContainer()`) to opt out of the
 * cache, which is occasionally useful in tests.
 */
function createContainer({ fresh = false } = {}) {
  if (cached && !fresh) return cached;

  // --- Repositories ---
  const resourceRepository = createResourceRepository({
    maxLineageDepth: env.LINEAGE_MAX_DEPTH,
  });
  const variableRepository = createVariableRepository();
  const calculationRepository = createCalculationRepository();

  // --- Services ---
  const lineageService = createLineageService({
    resourceRepository,
    withTenantClient,
  });

  const variableService = createVariableService({
    variableRepository,
    withTenantClient,
    eventBus: bus,
    events: Events,
  });

  const calculationService = createCalculationService({
    calculationRepository,
    variableRepository,
    withTenantClient,
    parseExpression,
    evaluateExpression,
    ExpressionEvalError,
    eventBus: bus,
    events: Events,
  });

  const recalculationService = createRecalculationService({
    calculationRepository,
    variableRepository,
    withTenantClient,
    parseExpression,
    evaluateExpression,
    ExpressionEvalError,
    eventBus: bus,
    events: Events,
    concurrency: env.RECALC_CONCURRENCY,
    logger,
  });

  // --- Controllers ---
  const controllers = {
    lineage: createLineageController({ lineageService }),
    variable: createVariableController({ variableService }),
    calculation: createCalculationController({ calculationService }),
    auth: createAuthController({ env, signToken }),
  };

  cached = Object.freeze({
    env,
    logger,
    bus,
    Events,
    withTenantClient,
    withPrivilegedClient,
    repositories: { resourceRepository, variableRepository, calculationRepository },
    services: { lineageService, variableService, calculationService, recalculationService },
    controllers,
  });
  return cached;
}

function resetContainer() {
  cached = undefined;
}

module.exports = { createContainer, resetContainer };
