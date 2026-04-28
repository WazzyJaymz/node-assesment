-- =====================================================================
-- Procurified backend assessment - initial schema
-- =====================================================================
-- Design notes (see README.md for the full architectural rationale):
--   * snake_case is used per Postgres convention. The assessment spec
--     refers to `parentId`; this is mapped to `parent_id`. The API layer
--     and JSON payloads continue to use `parentId` to honour the spec.
--   * Multi-tenancy: every business table carries `account_id`. Postgres
--     Row-Level Security (RLS) policies enforce tenant isolation at the
--     database boundary as defence-in-depth on top of application
--     scoping. The application sets `app.current_account_id` per
--     request via `set_config(...)`.
--   * `calculation_dependencies` is an explicit dependency edge table
--     populated by the calculation service. It allows
--     `recalculate(variableId)` to find affected rows in O(log N) via
--     an index on `variable_id` rather than scanning every expression.
-- =====================================================================

CREATE TABLE IF NOT EXISTS accounts (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(255) NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS singleresource (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(255) NOT NULL,
  parent_id   INTEGER      REFERENCES singleresource(id) ON DELETE SET NULL,
  account_id  INTEGER      NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  -- A resource cannot be its own parent.
  CONSTRAINT singleresource_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

-- Index used by the recursive CTE to walk parents efficiently.
CREATE INDEX IF NOT EXISTS idx_singleresource_parent_id ON singleresource(parent_id);
CREATE INDEX IF NOT EXISTS idx_singleresource_account_id ON singleresource(account_id);

CREATE TABLE IF NOT EXISTS variables (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(255) NOT NULL,
  value       DOUBLE PRECISION NOT NULL,
  account_id  INTEGER      NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT variables_name_per_account UNIQUE (account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_variables_account_id ON variables(account_id);

CREATE TABLE IF NOT EXISTS calculations (
  id                SERIAL PRIMARY KEY,
  name              VARCHAR(255) NOT NULL,
  expression        TEXT NOT NULL,
  calculated_value  DOUBLE PRECISION,
  account_id        INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_calculations_account_id ON calculations(account_id);

-- Edge table: which variables a calculation depends on.
-- Maintained transactionally whenever an expression is created or updated.
CREATE TABLE IF NOT EXISTS calculation_dependencies (
  calculation_id INTEGER NOT NULL REFERENCES calculations(id) ON DELETE CASCADE,
  variable_id    INTEGER NOT NULL REFERENCES variables(id)    ON DELETE CASCADE,
  PRIMARY KEY (calculation_id, variable_id)
);

CREATE INDEX IF NOT EXISTS idx_calc_deps_variable_id ON calculation_dependencies(variable_id);

-- ---------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------
-- The application opens a connection, sets `app.current_account_id`
-- (a session-local GUC), and then runs queries. The policies below
-- ensure even an attacker bypassing a repository filter cannot read
-- another tenant's rows.
-- ---------------------------------------------------------------------

-- ENABLE turns RLS on; FORCE makes the policies apply to table owners too.
-- Without FORCE, the application role (which owns these tables in dev/test
-- because it ran the migrations) would silently bypass RLS and tenants
-- could read each other's rows. FORCE closes that gap.
ALTER TABLE singleresource           ENABLE ROW LEVEL SECURITY;
ALTER TABLE singleresource           FORCE  ROW LEVEL SECURITY;
ALTER TABLE variables                ENABLE ROW LEVEL SECURITY;
ALTER TABLE variables                FORCE  ROW LEVEL SECURITY;
ALTER TABLE calculations             ENABLE ROW LEVEL SECURITY;
ALTER TABLE calculations             FORCE  ROW LEVEL SECURITY;
ALTER TABLE calculation_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE calculation_dependencies FORCE  ROW LEVEL SECURITY;

-- Helper: read the current tenant from the GUC, returning NULL if unset.
CREATE OR REPLACE FUNCTION app_current_account_id() RETURNS INTEGER AS $$
DECLARE
  v TEXT;
BEGIN
  v := current_setting('app.current_account_id', true);
  IF v IS NULL OR v = '' THEN
    RETURN NULL;
  END IF;
  RETURN v::INTEGER;
END;
$$ LANGUAGE plpgsql STABLE;

DROP POLICY IF EXISTS singleresource_tenant_isolation ON singleresource;
CREATE POLICY singleresource_tenant_isolation ON singleresource
  USING (account_id = app_current_account_id())
  WITH CHECK (account_id = app_current_account_id());

DROP POLICY IF EXISTS variables_tenant_isolation ON variables;
CREATE POLICY variables_tenant_isolation ON variables
  USING (account_id = app_current_account_id())
  WITH CHECK (account_id = app_current_account_id());

DROP POLICY IF EXISTS calculations_tenant_isolation ON calculations;
CREATE POLICY calculations_tenant_isolation ON calculations
  USING (account_id = app_current_account_id())
  WITH CHECK (account_id = app_current_account_id());

DROP POLICY IF EXISTS calc_deps_tenant_isolation ON calculation_dependencies;
CREATE POLICY calc_deps_tenant_isolation ON calculation_dependencies
  USING (
    EXISTS (
      SELECT 1 FROM calculations c
      WHERE c.id = calculation_dependencies.calculation_id
        AND c.account_id = app_current_account_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM calculations c
      WHERE c.id = calculation_dependencies.calculation_id
        AND c.account_id = app_current_account_id()
    )
  );

-- updated_at trigger
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS variables_set_updated_at ON variables;
CREATE TRIGGER variables_set_updated_at
  BEFORE UPDATE ON variables
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS calculations_set_updated_at ON calculations;
CREATE TRIGGER calculations_set_updated_at
  BEFORE UPDATE ON calculations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
