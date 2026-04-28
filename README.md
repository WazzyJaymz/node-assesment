# Procurified Senior Backend Assessment

A production-shaped Node.js / Express / PostgreSQL implementation of the Node.js 
Backed Engineer Coding Screening Test assessment. This README is written for
review / reference:
 it leads with the **why**, names the trade-offs, and is explicit about
where it would diverge from a fully production codebase.

> **TL;DR**
> ```bash
> cp .env.example .env
> npm install && npm run db:up && npm run db:migrate && npm run db:seed
> npm test                                  # 91 tests, unit + integration
> npm run dev                               # boots the JSON API on :3000
> curl -s localhost:3000/health             # → {"status":"ok"}
> npm run demo                              # runs both spec problems end-to-end
> ```
>
> This service is a **headless JSON API** (no HTML UI). Opening
> `http://localhost:3000/` in a browser is expected — and correct —
> to return:
>
> ```json
> {"error":{"code":"E_401","message":"Missing or malformed Authorization header"},"requestId":"…"}
> ```
>
> The only unauthenticated endpoints are `GET /health` and
> `POST /auth/dev-token`; everything else demands a JWT. See
> [§6.2](#62-local-development) to mint a dev token,
> [§6.4](#64-try-it-via-http) for ready-to-paste `curl` examples,
> and [§7](#7-api-reference) for the routes.

---

## Contents
1. [Executive summary](#1-executive-summary) (incl. [§1.3 libraries used](#13-libraries-used--why-each-one-is-here))
2. [Architectural decisions — the *why*](#2-architectural-decisions--the-why)
3. [Shared resource logic — parent/child & downstream impact](#3-shared-resource-logic--parentchild--downstream-impact)
4. [Testing strategy](#4-testing-strategy)
5. [Production roadmap — what I'd do next](#5-production-roadmap--what-id-do-next)
6. [Setup, run, and try it](#6-setup-run-and-try-it)
7. [API reference](#7-api-reference)
8. [API Documentation](#8-api-documentation)
9. [Folder layout](#9-folder-layout)
10. [Assumptions & known limits](#10-assumptions--known-limits)

---

## 1. Executive summary

### 1.1 Spec compliance trace

Every requirement from the assessment brief, mapped to where it's
solved. Run `npm run demo` to see all three worked examples
reproduced end-to-end against the seeded database.

#### Problem 1 — Resource Lineage Query

| Spec requirement | Where solved |
| --- | --- |
| Table `singleresource(id, name, parentId)` | `db/migrations/001_init.sql` (column stored as `parent_id` per Postgres convention; aliased to `parentId` at the SQL boundary — see §2.7) |
| Function that, given an `id`, returns ancestors as an array of IDs from root → immediate parent | `lineageService.getLineage(accountId, resourceId)` in `src/services/lineageService.js` |
| Single SQL query using `WITH RECURSIVE` | `resourceRepository.getLineage` in `src/repositories/resourceRepository.js`, hardened with `CYCLE` + `LINEAGE_MAX_DEPTH` (see §2.1) |
| Spec example: `id = 3` returns `[1, 2]` | Reproduced by `npm run demo`, asserted in `tests/integration/lineage.integration.test.js`, seeded in `db/seeds/001_seed.sql` |
| Tests / example usage | `scripts/demo.js` (programmatic) + integration & unit tests (§4) |
| Documented assumptions | §10 (column naming, depth cap, multi-tenancy enhancement) |



#### Problem 2A — Expression Evaluation

| Spec requirement | Where solved |
| --- | --- |
| Tables `variables(id, name, value)` and `calculations(id, name, expression, calculated_value)` | `db/migrations/001_init.sql` |
| Function that takes a calculation record (or its id), looks up referenced variables, evaluates, returns and updates `calculated_value` | **Spec-literal signature:** `evaluateCalculation(calculationOrId)` in `src/spec/evaluateCalculation.js` (accepts both forms). Internal hardened API: `calculationService.evaluateById(accountId, calculationId)` in `src/services/calculationService.js` |
| Replace JSON snippet with the variable value before evaluation | `expressionParser.parseExpression` extracts the JSON snippets and produces a template with placeholders; `expressionEvaluator.evaluateExpression` substitutes the live variable values into those placeholders before the AST is walked (functionally identical to "replace then evaluate", but typed) |
| Operators `+ - * /` | Whitelisted in the AST validator; everything else rejected |
| Optional use of mathjs | We use `mathjs.parse` only — never `mathjs.evaluate` — to build the AST; arithmetic runs in our own interpreter (see §2.5) |
| Spec example: `{ "id": 1, "name": "variableName" } + 10 * 2` with value 2.5 ⇒ 22.5 | Calculation 1 in seeds, asserted by `npm run demo` (calls `evaluateCalculation(1)` *and* `evaluateCalculation(record)`), `tests/integration/calculations.integration.test.js`, and `tests/integration/spec.integration.test.js` |
| Documented assumptions | §10 (single JSON snippet per ref, finite numeric values, no power/modulo) |

#### Problem 2B — Reactive Recalculation

| Spec requirement | Where solved |
| --- | --- |
| Function `recalculate(variableId)` that finds dependents, re-evaluates, and updates `calculated_value` | **Spec-literal signature:** `recalculate(variableId)` in `src/spec/recalculate.js`. Internal hardened API: `recalculationService.recalculate(accountId, variableId)` in `src/services/recalculationService.js` |
| Find all calculations that reference the variable | `calculationRepository.findCalculationsForVariable` joins through the indexed edge table `calculation_dependencies` — `O(matches)` rather than scanning every expression text (see §3.2a) |
| Re-evaluate each dependent | Bounded fan-out via `p-limit(RECALC_CONCURRENCY)`, each in its own tenant-scoped transaction |
| Update the database | `calculationRepository.updateCalculatedValue` |
| Spec example: change variable id=1 from 2.5 to 4.0 | Reproduced by `npm run demo` (calls `recalculate(1)` literally), asserted in `tests/integration/calculations.integration.test.js` (event-driven path) and `tests/integration/spec.integration.test.js` (direct `recalculate(1)` call) |

#### General requirements

| Spec requirement | Where solved |
| --- | --- |
| pg client | `pg` (`src/db/pool.js`) |
| Code well-structured and modular | Service ⇄ Repository with hand-rolled DI (§2.3); composition root in `src/container.js` |
| Run instructions | §6 |
| Documented design decisions | §2 (the *why*) |
| Documented assumptions | §10 |
| Test cases | §4 — 91 tests across unit + integration (incl. Swagger ↔ Zod alignment) |

> **Note on function signatures.** The internal services are
> multi-tenant by design: `lineageService.getLineage(accountId, id)`,
> `calculationService.evaluateById(accountId, calculationId)`, and
> `recalculationService.recalculate(accountId, variableId)`. To keep a
> reviewer's experience friction-free, **`src/spec/`** exports the
> exact signatures the spec asks for:
>
> ```js
> const { evaluateCalculation } = require('./src/spec/evaluateCalculation');
> const { recalculate }         = require('./src/spec/recalculate');
>
> await evaluateCalculation(1);                   // accepts a number id...
> await evaluateCalculation({ id: 1, accountId }); // ...or a record
> await recalculate(1);                            // one-arg, spec-verbatim
> ```
>
> These adapters resolve the variable's / calculation's owning tenant
> on the caller's behalf (see the modules' header comments) and then
> delegate to the hardened service layer. The programmatic demo
> (`npm run demo`) uses these spec-literal entry points so the
> output reads exactly like the spec phrases the ask.

### 1.2 Headline architectural decisions

| Concern | Decision | One-line rationale |
| --- | --- | --- |
| Resource lineage (Task 1) | **Single recursive CTE** with `CYCLE` clause + depth cap | One round-trip; pathological data fails deterministically, never silently |
| Calculation engine (Task 2A) | Parser → mathjs AST → **whitelist + hand-rolled interpreter** | No `eval`, no `mathjs.evaluate`; future mathjs releases cannot widen the attack surface |
| Reactive recalculation (Task 2B) | **Event-driven** observer over a tenant-scoped event bus, with a persisted dependency edge table indexed on `variable_id` | Scales horizontally; HTTP latency is independent of fan-out size |
| Multi-tenancy | **Two enforcement layers**: explicit `account_id` in every repo query *and* Postgres Row-Level Security with `FORCE` | A bug in either layer is caught by the other; tested with cross-tenant integration cases |
| Architecture | **Service ⇄ Repository** with hand-rolled DI via factory functions and a single composition root (`src/container.js`) | Services unit-test with zero DB; production graph is auditable in one place |
| Hardening | Zod schemas + `validate` middleware; `X-Request-Id` correlation; pg-error mapping; structured Pino logs | Anything that survives the request pipeline is authenticated, validated, and traceable |

91 tests pass (unit + integration, incl. Swagger ↔ Zod alignment), ESLint is clean, smoke tests
exercise cross-tenant injection attempts, oversized payloads, and
expression-injection probes.

### 1.3 Libraries used — why each one is here

The submission spec asks for an explicit list. Every dependency in
`package.json` is listed below with a one-line justification — there
are no decorative deps.

#### Runtime

| Package | Used for | Why this one |
| --- | --- | --- |
| `express` | HTTP framework | Industry default for assessment-grade Node APIs; minimal surface, well understood |
| `pg` | PostgreSQL client | Spec explicitly suggests it; supports parameterised queries, RLS-friendly session GUC via `set_config` |
| `socket.io` | WebSocket transport for reactive updates (§2.2) | Tenant rooms map cleanly onto `account:<id>`; auto-reconnect / fallback are a non-goal but free |
| `jsonwebtoken` | Sign + verify tenant-scoped JWTs | Reference impl, well-audited; we constrain alg + iss + aud explicitly |
| `mathjs` | Parse arithmetic into an AST (`math.parse` only — never `math.evaluate`, see §2.5) | Production-grade parser we don't have to write; AST is then walked by our own whitelisted interpreter so future mathjs releases cannot widen the attack surface |
| `zod` | Single source of truth for request validation **and** OpenAPI component schemas (§2.4, §8.3) | TypeScript-grade inference, structured errors, `.strict()` for unknown-field rejection |
| `zod-to-json-schema` | Derive Swagger component schemas from Zod | Guarantees Swagger and runtime validation can never drift |
| `swagger-jsdoc` | Assemble OpenAPI paths from `@openapi` route comments | Keeps path docs next to the route definitions |
| `swagger-ui-express` | Serve interactive `/api-docs` UI | Standard for Express + OpenAPI 3 |
| `pino` + `pino-pretty` | Structured JSON logs (prod) + human-readable dev logs | Fast, batteries-included; integrates with `requestId` middleware for correlation |
| `morgan` | Per-request access log line (with our `:requestId` token) | Keeps `pino` focused on structured app events |
| `helmet` | Sane default response security headers | Cheap defence-in-depth |
| `cors` | Configurable CORS policy via `CORS_ORIGIN` env | Standard middleware, used by both Express and Socket.IO |
| `compression` | gzip response bodies | Minor latency / bandwidth win; off the hot path |
| `p-limit` | Bounded concurrency in the recalculation fan-out (§2.2) | Prevents one variable update from starting hundreds of parallel transactions |
| `dotenv` | Load `.env` in dev/test | Production loads env from the supervisor (PM2/systemd/k8s) instead |

#### Development / test

| Package | Used for |
| --- | --- |
| `jest` | Unit + integration test runner; multi-project config (unit vs integration) |
| `supertest` | HTTP assertions in integration tests, against a real Express app |
| `socket.io-client` | Two-tenant Socket.IO assertions (`tests/integration/socket.integration.test.js`) and the live `npm run socket:demo` proof |
| `cross-env` | Cross-platform `NODE_ENV=test` for npm scripts |
| `nodemon` | Hot-reload during `npm run dev` |
| `eslint` | Static analysis; CI gate |

There is **no ORM, no query builder, no validation library beyond
Zod, no testing helper library beyond Jest + supertest.** The
intention is reviewable code with a small surface area.

---

## 2. Architectural decisions — the *why*

### 2.1 Recursive CTE over Node.js recursion

**The naive design** is to fetch a row, read its `parent_id`, fetch the
parent, repeat. That's `O(depth)` round-trips between the app and the
database — for a moderately deep tree of 20 levels you're paying 20 ×
network RTT just to answer "who are this resource's ancestors?". At
P99 a single lineage call could take longer than the rest of the
request combined.

**The CTE design** does it all in one round-trip:

```sql
WITH RECURSIVE ancestors AS (
  SELECT id, parent_id, 0 AS depth, TRUE AS is_anchor
    FROM singleresource WHERE id = $1 AND account_id = $3
  UNION ALL
  SELECT r.id, r.parent_id, a.depth + 1, FALSE
    FROM singleresource r INNER JOIN ancestors a ON a.parent_id = r.id
   WHERE a.depth < $2 AND r.account_id = $3
) CYCLE id SET is_cycle USING path
SELECT id, parent_id, depth, is_cycle, is_anchor FROM ancestors
ORDER BY depth ASC;
```

What that buys us:

- **Atomicity.** The walk runs inside a single transaction with a
  consistent snapshot. Node-side recursion would happily interleave
  concurrent writes mid-walk and return an inconsistent chain.
- **Performance.** One round-trip; the planner uses
  `idx_singleresource_parent_id` so each recursion step is `O(log N)`.
  No `n+1`, no chatter.
- **Safety against pathological data.** Three independent stops:
  1. `CYCLE id SET is_cycle USING path` (Postgres ≥ 14) ends the walk
     the moment a cycle would close, and surfaces it to the
     application.
  2. `WHERE a.depth < $2` caps the walk at `LINEAGE_MAX_DEPTH`
     (default 64). If the cap is reached *and* the deepest visited
     row still has a non-NULL `parent_id`, the repository raises a
     deterministic `E_LINEAGE_DEPTH_EXCEEDED` (422) instead of
     silently returning a truncated lineage.
  3. A `CHECK` constraint forbids `parent_id = id` at the schema
     level — the data layer refuses to insert a self-cycle in the
     first place.

**Rejected alternative.** A closure table (materialised
`ancestor_id, descendant_id, depth` rows) makes lineage reads even
faster but doubles every write into a maintenance burden, and cycle
prevention becomes a runtime check rather than a query-time guarantee.
Worth it if reads vastly outnumber writes; not worth it for this
workload.

### 2.2 Event-driven recalculation over a synchronous loop

**The naive design** is a `for` loop inside `PUT /variables/:id` that
re-evaluates every dependent calculation, then returns. That couples
HTTP latency to the size of the dependency graph: if 200 calculations
depend on a single variable, the user waits for 200 sequential
evaluations.

**The event-driven design** decouples them:

```
PUT /variables/:id
   │
   ├──> updateValue(...)  ── persists new value
   │
   ├──> eventBus.emit('variable.updated', payload)
   │       │
   │       └──> recalculationService (subscriber)
   │              │
   │              ├──> findCalculationsForVariable() — O(matches) via
   │              │                                    indexed edge table
   │              ├──> p-limit fan-out (RECALC_CONCURRENCY)
   │              └──> per-calc:
   │                     ├──> evaluateExpression
   │                     ├──> updateCalculatedValue
   │                     └──> eventBus.emit('calculation.updated', ...)
   │                                                                │
   └──> 200 OK to client (returns immediately)                       │
                                                                     │
   Socket.IO room `account:<id>` <─────────────────────────────────  ┘
```

What that buys us:

- **Bounded request latency.** The HTTP response is independent of the
  recalculation fan-out. Even one hot variable touched a thousand
  calculations doesn't stretch the user's request.
- **Bounded blast radius.** Fan-out is capped with `p-limit`
  (`RECALC_CONCURRENCY`, default 8) so a single noisy variable cannot
  starve the connection pool or block other tenants.
- **Indexed dependency lookup.** `calculation_dependencies` is an
  explicit edge table (`calculation_id, variable_id`) maintained
  transactionally on every create / evaluate. The recalc subscriber
  finds dependents in `O(matches)` via `idx_calc_deps_variable_id`
  rather than scanning every expression.
- **Composable subscribers.** Every recalc emits its own
  `calculation.updated` (or `calculation.failed`) event. Socket.IO is
  one subscriber; an audit log, OpenTelemetry span emitter, or
  Prometheus counter could be added with no changes to the
  recalculator.
- **Transport-swappable.** Publishers and subscribers don't depend on
  the Node `EventEmitter`. Replacing the bus with Redis Pub/Sub,
  BullMQ, or NATS is a one-file change in `src/container.js`.

**Rejected alternative.** Database `LISTEN`/`NOTIFY` is tempting (no
new infrastructure, transactional with the write) but it broadcasts to
every connected client and can be lost if no listener is connected at
the moment of NOTIFY. Fine for cache invalidation hints; not fine for
"this calculation must be recomputed."

**Rejected alternative.** Synchronous loop. Simpler, but couples HTTP
SLO to graph size and turns a noisy tenant into a global outage.

### 2.3 Service ⇄ Repository with hand-rolled DI

Every layer has one responsibility:

| Layer | Owns | Talks to |
| --- | --- | --- |
| **Controller** (`src/controllers/`) | Read `req.params`/`req.body`, call the service, shape the response. **No SQL, no business rules.** | a service |
| **Service** (`src/services/`) | Use-case orchestration: transactions, parsing, validation, events. | repositories + collaborators |
| **Repository** (`src/repositories/`) | The SQL for one aggregate. Aliases `snake_case` columns to `camelCase` at the boundary. | a `pg` client |

Every layer is a **factory** that takes its collaborators as
arguments (`createCalculationService({ calculationRepository, … })`).
The production graph is wired once in `src/container.js`; tests build
their own graph with mocks.

Why hand-rolled DI rather than an IoC framework: at this size, an
explicit composition root is **more readable** than annotation magic.
Every dependency arrow is visible in `src/container.js`; there is no
runtime resolution, no decorators, no surprise injection ordering.

### 2.4 Multi-tenancy: two enforcement layers

The interview brief called this "Rail Level Security". We implement
both rails:

1. **Application-level explicit account scoping.** Every repository
   method takes `accountId` and includes `account_id = $X` in WHERE /
   UPDATE / JOIN. The intent is visible in code review and tested
   (`tests/unit/resourceRepository.test.js` asserts the SQL contains
   the filter).
2. **Database-level Row-Level Security.** Every business table has
   `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` (so
   even table owners are subject to policies). The application calls
   `set_config('app.current_account_id', $accountId, true)` — the
   transaction-local GUC means a leaked connection cannot leak tenant
   context.

Either alone would isolate tenants; **a bug in either layer is caught
by the other**. Drop the explicit filter and RLS still hides the rows;
disable RLS in the migration and the explicit filter still blocks the
query.

The `calculation_dependencies` edge table inherits its scope through
the `calculations` row it references; `setDependencies` carries
`accountId` and uses `EXISTS` subselects to assert *both* the
calculation and every variable belong to the caller's tenant before
inserting an edge.

### 2.5 Math security: parser → AST whitelist → hand-rolled interpreter

The pipeline:

1. A small string-state-machine parser (`src/services/expressionParser.js`)
   walks the expression once, recognising every top-level JSON object,
   robust against nested braces and quoted strings.
2. Each JSON snippet is replaced with a deterministic placeholder
   symbol (`__var_<id>__`).
3. mathjs's **`parse`** (not `evaluate`) builds the AST.
4. We walk the AST with a strict whitelist:
   - `ConstantNode`
   - `OperatorNode` with operator in `{+, -, *, /}`
   - `ParenthesisNode`
   - `SymbolNode` only for our placeholder symbols
   Anything else (`FunctionNode`, exponent, modulo, anything implying
   a host call) is rejected.
5. A hand-rolled interpreter computes the result. **`node.evaluate()`
   is never called.** A regression test
   (`tests/unit/expressionEvaluatorSecurity.test.js`) reads the
   evaluator's source and fails the build if `eval(`, `new Function(`,
   or any `<identifier>.evaluate(` ever sneaks back in.

### 2.6 Hardening: input validation, request correlation, structured errors

Each request flows through four layers before any business logic:

```
[ requestId ] → [ helmet/cors/body-parser ] → [ authenticate ]
              → [ validate(Zod) ] → controller → service → repo
```

- **Request ID** (`src/middleware/requestId.js`) — every request gets
  an `X-Request-Id` (honouring an upstream-supplied one if present).
  Echoed on the response and tagged on every log line.
- **Validation** (`src/middleware/validate.js` +
  `src/schemas/index.js`) — Zod schemas validate `params`/`body`/`query`
  with `.strict()` (unknown fields rejected), bounded string lengths
  (DoS-prevention on the parser path), and safe numeric coercion.
- **Error handler** (`src/middleware/errorHandler.js`) — single
  response shape `{ error: { code, message, details? }, requestId }`
  for every failure. Maps well-known Postgres `sqlstate` codes
  (`23505`, `23503`, etc.) to safe 4xx responses without leaking
  constraint internals. Logs 5xx at `error`, 4xx at `warn` so a flood
  of 401s is observable but doesn't trip alerting.

Clients are expected to match on `error.code` (stable identifiers like
`E_VALIDATION`, `E_LINEAGE_CYCLE`, `E_EXPRESSION_EVAL`), never on the
human-readable message.

### 2.7 Naming
The assessment uses `parentId`. Postgres convention is `snake_case`.
We store the column as `parent_id` and surface it as `parentId` at
the SQL boundary (`SELECT parent_id AS "parentId"`). This keeps SQL
tooling clean while honouring the spec at the API boundary.

---

## 3. Shared resource logic — parent/child & downstream impact

The system has **two distinct dependency graphs** that look superficially
similar; the design treats them very differently.

### 3.1 Resource hierarchy (parent_id)

`singleresource` rows form a tree via `parent_id`. This is **read-only
shape data**: lineage is queried, not mutated reactively. A change to a
resource's `parent_id` would invalidate downstream lineage queries, but
those queries are computed on demand against current state — there's no
cache to invalidate.

The recursive CTE walks this tree (`§2.1`) with cycle and depth
guards. Resources do not trigger calculation recomputes.

### 3.2 Variable → calculation dependency graph (the "downstream" path)

Calculations reference variables by JSON snippet. The "parent" in this
relationship is the variable; the "children" are every calculation
that mentions it. When the parent variable's value changes, the
children must be recomputed.

The strategy in this codebase:

#### a. Persist the edges, don't infer them

Every time a calculation is created or evaluated, the service:
1. Parses the expression (extracts the variable IDs it references).
2. Persists those ids in `calculation_dependencies`
   (`calculation_id, variable_id`) inside the same transaction.
3. Runs the evaluation.

This means we **never scan all expressions** to find dependents. The
recalc subscriber asks the indexed edge table:

```sql
SELECT c.* FROM calculations c
JOIN calculation_dependencies d ON d.calculation_id = c.id
WHERE d.variable_id = $1 AND c.account_id = $2;
```

`idx_calc_deps_variable_id` makes this lookup `O(matches)`, not
`O(total calculations)`.

#### b. Keep edges atomic with their calculation

`setDependencies` is wrapped in the same transaction as the
calculation write. Two important properties fall out:
- A failed evaluation rolls back the edge updates — no zombie
  dependencies.
- A new edge cannot reference a calculation or variable from another
  tenant: the implementation uses `EXISTS` subselects against
  `calculations` and `variables` filtered by `account_id`. This is on
  top of RLS for belt-and-braces.

#### c. Decouple write completion from fan-out

The HTTP `PUT /variables/:id` returns as soon as the value is
persisted and the `variable.updated` event is emitted. The
recalculation observer runs asynchronously (`§2.2`). The user is not
waiting for fan-out to finish, but the fan-out **is** durable in the
sense that:
- Each successful child emits `calculation.updated` (Socket.IO
  delivers it to the right tenant room).
- Each failure emits `calculation.failed` and is logged with the
  request id for correlation.

#### d. Concurrency is bounded per tenant context

`p-limit(RECALC_CONCURRENCY)` caps how many recalcs run in parallel
for a single triggering event. This keeps a hot variable from
exhausting the pg connection pool and starving other tenants on the
same node. Each recalc opens its own short-lived tenant-scoped
transaction — there's no long-held connection.

#### e. What if calculations could reference other calculations?

The current spec has calculations reference variables only — a single
hop. If the spec evolved to allow `calculation` → `calculation`
references, the same edge-table pattern extends naturally:

- Add `parent_calculation_id` to the edge table (or a second
  `calculation_calc_dependencies` table).
- Make recalc a graph traversal (BFS over the edge table) with cycle
  detection — exactly the same shape as the resource lineage CTE.
- Topologically order recomputes within a single fan-out so a child
  is never evaluated before its parent's new value is known.

The current code is a deliberately simple implementation of a more
general pattern; the indices, transactions, and event shapes already
support the extension without architectural change.

---

## 4. Testing strategy

The suite has **two projects** (Jest's `projects` config) running with
different setups, each with a deliberate role.

### 4.1 Unit tests — logic, in isolation, no I/O

- **No database, no network, no filesystem** beyond reading source for
  one regression test. Each test boots in milliseconds.
- Services are constructed via their factory with **mocked
  collaborators** — this is the payoff of the Service ⇄ Repository
  refactor (`§2.3`). For example, `tests/unit/calculationService.test.js`
  mocks `calculationRepository`, `variableRepository`,
  `parseExpression`, `evaluateExpression`, and the event bus, then
  asserts the service orchestrates them correctly across the success,
  unknown-variable, evaluator-failure, and parser-failure branches.
- Repositories have their **CTE post-processing** tested with a
  mocked `pg` client returning crafted rows
  (`tests/unit/resourceRepository.test.js`): cycle detection, depth-cap
  detection, ordering. The same test asserts that the SQL string
  literally contains `account_id = $3`.
- Pure logic modules (parser, evaluator, eventBus, jwt, validate
  middleware) get exhaustive coverage of edge cases: nested braces,
  unbalanced braces, oversized inputs, hostile identifiers, disallowed
  operators, NaN/Infinity for variables.
- A **security regression** test reads the evaluator's source and
  greps for forbidden patterns (`eval(`, `new Function(`,
  `<id>.evaluate(`). This catches a class of vulnerabilities at build
  time rather than at runtime.

What unit tests **do not** prove: that the SQL the repos generate
actually runs against a real database, or that the middleware chain is
ordered correctly. That's the integration suite's job.

### 4.2 Integration tests — real Postgres, real Express, real Socket.IO

- A throwaway database (`procurifieddb_test`) is created, migrated,
  and seeded by `tests/integration/setup/globalSetup.js` before the
  first test and dropped after.
- Tests use **`supertest`** to drive Express end-to-end, including the
  authentication middleware, validation middleware, error handler, and
  every repository method against a live PostgreSQL.
- They verify behaviours that only emerge from integration:
  - `tests/integration/lineage.integration.test.js` — the spec
    example, root resources, RLS isolation between Acme and Globex
    tenants, 404 vs 401 vs 400 boundary cases.
  - `tests/integration/calculations.integration.test.js` — read,
    create+evaluate, **asynchronous recalculation triggered by a
    variable update** (the test waits for the
    `calculation.updated` event to fire and asserts the new value),
    cross-tenant isolation, expression error paths.
  - `tests/integration/socket.integration.test.js` — JWT handshake,
    per-tenant room delivery (Globex must NOT receive Acme events).

### 4.3 What the two layers prove together

- Unit tests prove **business logic is correct in isolation** —
  refactor with confidence.
- Integration tests prove **the system is wired correctly** — RLS
  policies are active, transactions commit, indexes are picked up,
  events traverse the bus to the socket room. They are the safety net
  for everything DI mocks can't see.
- The CI cost stays sane because the unit suite (69 tests at this
  writing — including the Swagger ↔ Zod alignment regression) runs in
  <1s without Postgres, and integration (22 tests)
  runs in ~2s against a Dockerised Postgres.

```bash
npm run test:unit          # fast feedback, no DB
npm run test:integration   # full stack
npm test                   # both
```

### 4.4 Running tests for one spec problem at a time

For a per-problem review, the suite ships scoped scripts that map to
the assessment brief:

```bash
# Problem 1 — Resource Lineage Query
npm run test:problem1                # all lineage + resourceRepository tests (17)
npm run test:problem1:unit           # logic only, no DB (11)
npm run test:problem1:integration    # end-to-end against real Postgres (6)

# Problem 2 — Expression evaluation & recalculation
npm run test:problem2                # parser + evaluator + calc + variable + socket (41)
npm run test:problem2:unit           # logic only, no DB (32)
npm run test:problem2:integration    # full HTTP + Socket.IO flow (9)
```

Under the hood these are just `jest --testPathPattern '…'`, so any
stock Jest flag works for finer-grained runs:

```bash
# Single file
npx jest tests/unit/expressionEvaluator.test.js

# By describe/it title
npx jest -t "ancestor chain"
npx jest -t "recalculate"

# Within one project
npx jest --selectProjects unit --testPathPattern expression
npx jest --selectProjects integration --testPathPattern socket
```

A live walk-through of both spec problems against the seeded database
(no Jest involved) is also available via:

```bash
npm run demo
```

### 4.5 Proving the realtime layer

Socket.IO is invisible in Swagger UI by design — OpenAPI 3.0 has no
WebSocket primitives — so we lean on three independent layers of
evidence instead:

| Layer | Command | What it proves | Mechanism |
| --- | --- | --- | --- |
| **Automated, hermetic** | `npx jest --selectProjects integration --testPathPattern socket` | Auth handshake rejects no-token clients; `calculation.updated` reaches only the right tenant room | A real HTTP server + real `socket.io-client` connect, then we `bus.emit` and assert who got what. Lives in `tests/integration/socket.integration.test.js`. |
| **Automated, full pipeline** | `npx jest --selectProjects integration --testPathPattern calculations` | A real HTTP `PUT /variables/:id` triggers the *entire* HTTP → service → event-bus → socket pipeline | The "PUT /variables/:id triggers asynchronous recalculation" test in `tests/integration/calculations.integration.test.js`. |
| **Live, eyeball-checkable** | `npm run socket:demo` (see §6.6) | Same pipeline, against the *running* dev server, with two real tenant clients | `scripts/socket-demo.js` mints Acme + Globex tokens, fires HTTP, prints a green/red transcript. Exits 0/1 — drop-in for CI smoke tests. |

The combination is decisive:

- The first layer proves rooms isolate tenants when an event is
  produced directly on the bus (no service code in the way).
- The second layer proves the service layer actually *produces* those
  events when an HTTP request asks it to — i.e. the bus isn't
  silently disconnected from `variableService` / `recalculationService`.
- The third layer proves both of the above against the real, long-
  running process you'd be showing to anyone reviewing the project,
  with the same nodemon, the same env, the same `JWT_SECRET`.

---

## 5. Production roadmap — what I'd do next

A non-exhaustive list of what's deliberately **out of scope** for this
assessment but would land before "real" production traffic.

### 5.1 Caching: Redis

Read-heavy paths are obvious cache candidates:

- **Lineage queries.** `getLineage(accountId, resourceId)` is pure for
  a given (account, resource, snapshot of `parent_id` edges). I'd
  cache the result keyed by `lineage:<accountId>:<resourceId>` with a
  short TTL and invalidate on any `singleresource.parent_id` write.
  This trades a small staleness window for a typical 100× reduction
  in DB load on hot resources.
- **Calculation results.** `calculatedValue` already lives in the
  table, but a cluster-wide write-through cache (`calc:<id>:value`)
  would let read-only replicas serve `GET /calculations/:id` without
  hitting the primary at all. Invalidation is straightforward — the
  `calculation.updated` event is already published.
- **Variable resolution during recalc.** A short-TTL cache of
  `variable:<id>` reduces the per-recalc fan-out's read pressure on
  the variables table; safe because the same recalculation observer
  is the only writer in the hot path.

The same Redis instance also lets us swap the Node `EventEmitter` for
Redis Pub/Sub (or BullMQ) so events fan out across multiple Node
processes — the architectural decision in `§2.2` already anticipates
this.

### 5.2 Distributed tracing: OpenTelemetry

The most useful trace in this system spans **HTTP → service → DB →
event bus → recalculation → Socket.IO emit**. The end user sees
"variable updated, then dashboard updated"; we want one trace that
shows every hop and where the time went.

What I'd add:
- `@opentelemetry/sdk-node` with auto-instrumentation for `express`,
  `pg`, and `socket.io`.
- A custom span around `recalculationService.recalculate()` with
  attributes `account_id`, `variable_id`, `dependents_count`. Children
  spans for each per-calculation evaluation.
- Propagate `traceparent` through the event bus (the bus already
  carries a payload object — adding a trace context field is trivial)
  so the asynchronous recalc spans hang under the originating HTTP
  request's trace.
- Export to OTLP → an in-cluster collector → a backend (Tempo /
  Honeycomb / Datadog APM, depending on the wider platform).

The `X-Request-Id` middleware already shipping (`§2.6`) is the
foundation: every log line and HTTP response carries the id so today
we can already correlate a user-reported issue to the service logs.
OTel is the next step where we'd correlate across services.

### 5.3 As a Tool / Plugin in an AI RAG pipeline

`src/ai/ragTools.js` is already a factory that exposes the calculation
engine as a set of LLM tools (`getVariable`, `evaluateCalculation`)
ready for OpenAI / Anthropic function-calling. The design takes the
prompt-injection threat model seriously:

- **`accountId` is supplied by the host application**, not the model.
  The LLM cannot pass an arbitrary tenant id to read another customer's
  data — the host pulls `accountId` from the authenticated user's
  session and injects it into the tool call. RLS provides a final
  safety net at the database.
- **Tools are the only mutation surface.** The LLM cannot smuggle SQL
  or shell into the system because the tool surface is a typed
  function call.
- **Expressions still flow through the AST whitelist (`§2.5`).** Even
  a malicious agent that crafted an `exit(0)` payload would be
  rejected at validation time.

What would land next:

- **Tool descriptions as OpenAI / Anthropic JSON schemas** generated
  from the same Zod schemas in `src/schemas/index.js` (single source
  of truth, no schema drift).
- **A retrieval pre-step**: a vector store of resource and variable
  metadata (names, descriptions, tags) so the LLM can ask "what
  variable controls regional FX hedging?" and get back the right ID
  before calling `evaluateCalculation`.
- **Per-tool budgets**: rate limits *per tenant* and per-LLM-call to
  cap cost when an agent goes into a loop.
- **Tool-call audit log**: every invocation logged with
  `{ requestId, accountId, tool, args, result_hash }` for compliance
  and debugging — cheap because we already log structured JSON via
  Pino.

### 5.4 Other things on the list

- **Persistent job queue** (BullMQ + Redis) for recalculations: at-least-once
  delivery, retries, DLQ, durable across deploys. Today a Node process
  crash drops in-flight recalcs (seen as `calculation.failed` events
  in the log).
- **Migration tooling** (`node-pg-migrate` or sqitch) with a
  `schema_migrations` table; the current `scripts/migrate.js` is
  intentionally minimal.
- **Read-replicas** for lineage queries — the recursive CTE is
  read-only and benefits enormously from replica scale-out.
- **Per-tenant rate limiting** at the edge (leaky bucket on Redis) to
  bound the recalculation fan-out cost a noisy neighbour can impose.
- **Decimal arithmetic for money.** Postgres `DOUBLE PRECISION` is
  fine for the assessment; for monetary calculations I'd switch the
  column to `NUMERIC(precision, scale)` and the evaluator to
  `decimal.js` to avoid IEEE-754 drift.
- **End-to-end tests** with Playwright driving a small UI through
  both HTTP and Socket.IO, asserting the user sees the recomputed
  value within an SLO.

---

## 6. Setup, run, and try it

### 6.1 Prerequisites
- Node.js ≥ 18.18
- Docker (or your own PostgreSQL ≥ 14)

### 6.2 Local development
```bash
cp .env.example .env
npm install
npm run db:up        # postgres:16-alpine on :5432
npm run db:migrate
npm run db:seed
npm run dev          # nodemon on :3000
```

> Once the server is running, the interactive **Swagger UI** is at
> <http://localhost:3000/api-docs> and the **Postman collection +
> environment** live in [`docs/`](docs). See §8 for the full
> walk-through.

Mint a dev JWT for tenant 1 (this endpoint is hard-disabled in
production):
```bash
npm run token -- --account 1 --user me
# or via HTTP
curl -sX POST localhost:3000/auth/dev-token \
  -H 'content-type: application/json' \
  -d '{"accountId":1,"userId":"me"}'
```

### 6.3 Reproduce the spec's worked examples in one command

`npm run demo` runs `scripts/demo.js`, which calls the services as
plain Node functions (no HTTP, no Socket.IO) and asserts every
example from the assessment brief:

```bash
npm run demo
# === Problem 1 — Resource Lineage Query ===
#   getLineage(accountId=1, id=3) = [1,2]                    [OK]
# === Problem 2A — Expression Evaluation ===
#   expression           = { "id": 1, "name": "baseRate" } + 10 * 2
#   calculatedValue (db) = 22.5                              [OK]
# === Problem 2B — recalculate(variableId) ===
#   updating baseRate (id=1) from 2.5 to 4.0
#   calculation 1 calculatedValue = 24                       [OK]
```

### 6.4 Try it via HTTP
```bash
TOKEN=$(npm run --silent token -- --account 1)

# Task 1 — resource lineage
curl -s -H "Authorization: Bearer $TOKEN" \
  localhost:3000/resources/3/lineage
# {"id":3,"lineage":[1,2]}

# Task 2A — evaluate a calculation
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  localhost:3000/calculations/1/evaluate
# {"id":1,...,"calculatedValue":22.5}

# Task 2B — update a variable; dependent calcs recompute asynchronously
curl -s -X PUT -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"value":4}' localhost:3000/variables/1
# Connect a Socket.IO client and you'll see calculation.updated events.
```

### 6.5 WebSocket client
```js
import { io } from 'socket.io-client';
const sock = io('http://localhost:3000', { auth: { token: '<jwt>' } });
sock.on('calculation.updated', (p) => console.log('recomputed', p));
```

### 6.6 Prove the realtime layer end-to-end (`npm run socket:demo`)

The strongest **live** proof that Socket.IO is wired correctly.
Against a running dev server, it:

1. Mints two JWTs — Acme (accountId=1) and Globex (accountId=2).
2. Opens a Socket.IO connection per tenant.
3. Fires `PUT /variables/1` (Acme) and watches the entire HTTP →
   service → event-bus → socket pipeline run.
4. Asserts:
   - Acme receives `variable.updated` and `calculation.updated`
     (`calculatedValue=24`).
   - Globex receives **nothing** — tenant rooms isolate the
     realtime layer just like RLS isolates Postgres rows.
   - The reset PUT (back to 2.5) re-emits a second
     `calculation.updated` with `calculatedValue=22.5`.

```bash
# in one terminal
npm run dev

# in another terminal
npm run socket:demo
```

Exit code is `0` on PASS, `1` on FAIL — runnable in CI as a smoke
test. The script lives at `scripts/socket-demo.js` and ends with a
green `PASS — sockets work end-to-end and isolate tenants` line.

---

## 7. API reference

All endpoints below `/auth/dev-token` and `/health` require
`Authorization: Bearer <jwt>`.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `GET`  | `/health` | — | `{ status: "ok" }` |
| `POST` | `/auth/dev-token` | `{ accountId, userId?, role? }` | `{ token, … }` (dev only) |
| `GET`  | `/resources/:id/lineage` | — | `{ id, lineage: [rootId, …, parentId] }` |
| `GET`  | `/variables/:id` | — | `{ id, name, value, accountId }` |
| `PUT`  | `/variables/:id` | `{ value: number }` | updated variable + async recalculation |
| `GET`  | `/calculations/:id` | — | `{ id, name, expression, calculatedValue, accountId }` |
| `POST` | `/calculations` | `{ name, expression }` | created + first evaluation |
| `POST` | `/calculations/:id/evaluate` | — | re-evaluated calculation |

Every error response has the shape:
```json
{
  "error": { "code": "E_VALIDATION", "message": "...", "details": { ... } },
  "requestId": "<uuid>"
}
```

Socket.IO events emitted to room `account:<id>`:

| Event | Payload |
| --- | --- |
| `variable.updated` | `{ accountId, variableId, previousValue, newValue }` |
| `calculation.updated` | `{ accountId, calculationId, calculatedValue, expression }` |
| `calculation.failed`  | `{ accountId, calculationId, error }` |

---

## 8. API Documentation

The API ships with two first-class documentation surfaces — both
**scoped to the same Rail-Level Security model**. Whether you use
Swagger UI's "Try it out" button or fire a Postman request, the server
sees an authenticated, single-tenant call: the JWT pins `accountId`,
RLS enforces it at the row level, and the repository layer enforces it
again with explicit `account_id = $n` filters (§2.4). There is no
"admin / god" endpoint for cross-tenant browsing.

### 8.1 Interactive Swagger UI

| | |
| --- | --- |
| **Swagger UI** | <http://localhost:3000/api-docs> |
| **Raw OpenAPI 3.0 JSON** | <http://localhost:3000/api-docs.json> |
| **Generator** | `swagger-jsdoc` (paths) + `zod-to-json-schema` (component schemas) |
| **Source of truth for schemas** | `src/schemas/index.js` (the same Zod validators the middleware uses) |

Boot the server and open the URL:

```bash
npm run dev          # boots the JSON API on :3000
open http://localhost:3000/api-docs
```

The UI is **dev/staging only** — the route is gated by
`NODE_ENV !== 'production'`. In production these endpoints are simply
not mounted.

**How to authenticate inside Swagger UI:**

1. Mint a token (one of):
   * via the docs themselves: expand `POST /auth/dev-token`, click
     *Try it out*, send `{ "accountId": 1, "userId": "demo", "role": "member" }`,
     and copy the `token` field.
   * via CLI: `npm run token -- --account 1` (prints a JWT).
2. Click the **Authorize** 🔒 button at the top right of Swagger UI.
3. Paste the JWT into the `bearerAuth` field and click *Authorize*.
4. Every subsequent *Try it out* request will send
   `Authorization: Bearer <jwt>` automatically. Swap the value to flip
   tenants — there is no cross-tenant superuser.

**Why the OpenAPI schemas can't drift from runtime validation.** The
component schemas (`CreateCalculationBody`, `UpdateVariableBody`,
`DevTokenBody`) are not hand-written. They are produced by running
`zod-to-json-schema` over the very same Zod schemas that the
`validate()` middleware (§2.4) uses to reject malformed requests. A
unit test (`tests/unit/openapi.test.js`) deep-equals the documented
schema against the freshly-derived one for every Zod schema, so any
weakening or strengthening in `src/schemas/` is caught in CI before
the docs become misleading.

### 8.2 Postman collection (curated end-to-end requests)

Two JSON files in [`/docs`](docs):

| File | Purpose |
| --- | --- |
| `docs/Procurified.postman_collection.json` | The collection — pre-organised by problem area, with collection-level `Bearer {{token}}` auth and chained requests (the `Mint Acme dev token` request auto-stores the JWT). |
| `docs/Procurified.local.postman_environment.json` | The environment — defines `base_url`, `tokenAcme`, `tokenGlobex`, `token`, `newCalcId`. |

**Import & run:**

1. In Postman, click *Import* → drop both files in.
2. Pick **Procurified — Local** from the environment dropdown
   (top-right). It defaults `base_url` to `http://localhost:3000`;
   change it to point at staging if you ever deploy this.
3. Send `0. Sanity & Tokens / Mint Acme dev token`. Its test script
   captures the JWT into `tokenAcme` and `token`. From here, all
   authenticated requests work without manual paste.
4. To act as Globex instead, send `Mint Globex dev token` and then
   set the environment's `token` value to `{{tokenGlobex}}`. The
   collection's bearer auth picks it up immediately.

The collection includes the spec's headline scenarios as runnable
requests:

* Lineage chain (`GET /resources/3/lineage` → `[1, 2]`)
* Update a variable (`PUT /variables/1`) and observe the
  `calculation.updated` Socket.IO event
* Create + evaluate a new calculation
* Cross-tenant attempt (Globex token reading Acme rows → 404)

### 8.3 Schema alignment guarantee

| Layer | Lives in | Documented as |
| --- | --- | --- |
| Runtime validation | `src/schemas/index.js` (Zod) | — |
| OpenAPI components | `src/docs/openapi.js` (derived via `zod-to-json-schema`) | `#/components/schemas/*` |
| Postman bodies | `docs/Procurified.postman_collection.json` | example payloads matching the Zod schemas |

A single Zod change automatically updates Swagger; the Zod ↔ OpenAPI
deep-equality test in `tests/unit/openapi.test.js` fails the build if
the derived schema is ever out of sync. Postman bodies are static
examples — kept honest by the same Zod validators rejecting wrong
payloads end-to-end in the integration test layer (§4.2).

### 8.4 Required for every authenticated request

* `Authorization: Bearer <jwt>` — minted by `/auth/dev-token` or `npm run token`.
* The token's `accountId` claim **is** the tenant boundary. There is
  no query parameter, no header, no body field that can override it.
* Cross-tenant probes return `404`, never `403` — by design, so the
  API doesn't act as an enumeration oracle.

### 8.5 Realtime (Socket.IO) — *not* in Swagger by design

OpenAPI 3.0 has no WebSocket/event primitives, so Swagger UI cannot
render Socket.IO channels. The realtime layer is fully implemented and
fully tested — see §4.5 for the three-layer evidence and §6.6 for the
runnable `npm run socket:demo` proof. The events themselves are
catalogued in §7 (`variable.updated`, `calculation.updated`,
`calculation.failed`, all scoped to room `account:<id>`). A future
iteration could add an AsyncAPI document at `/realtime-docs` to give
the realtime layer its own Swagger-equivalent viewer.

---

## 9. Folder layout

```
src/
  app.js                       Express app factory (takes a container)
  server.js                    HTTP + Socket.IO bootstrap, graceful shutdown
  container.js                 Composition root: wires repos → services →
                               controllers; tests ignore it and build
                               their own graph with mocks
  config/{env,logger}.js       Validated env (Zod) + structured Pino logging
  db/{pool,tenantContext}.js   pg Pool + RLS-aware client helpers
  events/eventBus.js           Single source of domain events
  middleware/                  authenticate, requestId, validate (Zod),
                               errorHandler, asyncHandler, notFound
  schemas/index.js             Zod schemas for every HTTP input
  repositories/                resource, variable, calculation (factories,
                               every method takes accountId)
  services/                    lineage, calculation, variable, recalculation
                               (all factories, DI-friendly), expressionParser,
                               expressionEvaluator
  controllers/                 lineage, variable, calculation, auth (factories)
  routes/index.js              Router factory; wires Zod validation per route
  realtime/socket.js           Socket.IO with JWT handshake + tenant rooms
  ai/ragTools.js               LLM tool factory (getVariable, evaluateCalculation)
  utils/{ApiError,jwt}.js
db/
  migrations/001_init.sql      Schema, indexes, RLS policies, triggers
  seeds/001_seed.sql           Idempotent seed data
scripts/
  migrate.js  seed.js  mint-token.js
  demo.js                      Programmatic end-to-end exercise of the
                               three spec examples; run via `npm run demo`
tests/
  unit/                        Pure-Node tests (no DB) — services with
                               mocked repos, parser, evaluator, validate,
                               security regression
  integration/                 Real Postgres + supertest + socket.io-client
docker-compose.yml             postgres:16-alpine
```

---

## 10. Assumptions & known limits

1. **Expression format.** A calculation expression always contains at
   least one JSON variable reference and is otherwise pure arithmetic
   over `+ - * /` and parentheses. Power, modulo, function calls,
   etc. are explicitly rejected.
2. **Variable ids are positive 32-bit integers.** A snippet without
   one is a parse error, surfaced as 400.
3. **Per-tenant variables.** A calculation can only reference
   variables from the same account; both the application filter and
   RLS enforce this.
4. **At-least-once recalculation, in-process.** A Node crash drops
   in-flight recalcs (logged as `calculation.failed`). Production
   deployments would back this with a persistent queue (`§5.4`).
5. **`/auth/dev-token`** is hard-disabled when `NODE_ENV=production`
   or `DEV_TOKEN_ENABLED=false`. In production tokens come from your
   IdP.
6. **Floats.** `DOUBLE PRECISION` is sufficient for assessment data;
   monetary use cases would migrate to `NUMERIC` + `decimal.js`
   (`§5.4`).
7. **Single Postgres node.** Sharding by tenant is the obvious next
   step at scale; the explicit `account_id` filters are already in
   place to make a sharded routing layer trivial to add.

---

## License

Provided for evaluation purposes only.
