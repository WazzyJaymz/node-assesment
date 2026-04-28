-- Seed data. Idempotent.
-- With FORCE ROW LEVEL SECURITY on the tenant tables, even the table owner
-- must satisfy the policies. We do that by setting the per-session
-- `app.current_account_id` GUC before each tenant's INSERTs. The `accounts`
-- table is not RLS-enabled, so it is inserted first with no GUC.

INSERT INTO accounts (id, name) VALUES
  (1, 'Acme Corp'),
  (2, 'Globex Inc')
ON CONFLICT (id) DO NOTHING;

-- ----- Acme (account_id = 1) -----
SELECT set_config('app.current_account_id', '1', false);

-- Resource tree (Acme):
--   1 Resource A
--   ├── 2 Resource B
--   │   └── 3 Resource C
--   └── 4 Resource D
INSERT INTO singleresource (id, name, parent_id, account_id) VALUES
  (1, 'Resource A', NULL, 1),
  (2, 'Resource B', 1,    1),
  (3, 'Resource C', 2,    1),
  (4, 'Resource D', 1,    1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO variables (id, name, value, account_id) VALUES
  (1, 'baseRate',    2.5, 1),
  (2, 'multiplier',  10,  1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO calculations (id, name, expression, account_id) VALUES
  (1, 'Simple Sum',
      '{ "id": 1, "name": "baseRate" } + 10 * 2',
      1),
  (2, 'Compound',
      '{ "id": 1, "name": "baseRate" } * { "id": 2, "name": "multiplier" } + 5',
      1)
ON CONFLICT (id) DO NOTHING;

-- ----- Globex (account_id = 2) -----
-- Tenant-isolated rows. Acme tokens must not see these.
SELECT set_config('app.current_account_id', '2', false);

INSERT INTO singleresource (id, name, parent_id, account_id) VALUES
  (100, 'Globex Root',  NULL, 2),
  (101, 'Globex Child', 100,  2)
ON CONFLICT (id) DO NOTHING;

INSERT INTO variables (id, name, value, account_id) VALUES
  (3, 'globexOnly',  99,  2)
ON CONFLICT (id) DO NOTHING;

-- Sync sequences after fixed-id inserts so future SERIAL inserts don't
-- collide. We pin to the known max id from the seed data because querying
-- MAX(id) from RLS-protected tables would only see the current tenant's
-- rows. setval(..., N, true) makes the next nextval() return N+1.
SELECT setval('accounts_id_seq',         2, true);
SELECT setval('singleresource_id_seq', 101, true);
SELECT setval('variables_id_seq',        3, true);
SELECT setval('calculations_id_seq',     2, true);

-- Clear the per-session tenant GUC; subsequent code in the same session
-- must set its own context.
SELECT set_config('app.current_account_id', '', false);
