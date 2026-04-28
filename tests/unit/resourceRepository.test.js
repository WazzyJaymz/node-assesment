'use strict';

/**
 * Unit tests for the resource repository's recursive-CTE handling.
 * Postgres' actual recursion is exercised by the integration tests; here
 * we simulate the rows the CTE would produce and verify the JS-side
 * post-processing: cycle detection, depth-cap detection, ordering, and
 * the not-found path.
 */

const { createResourceRepository } = require('../../src/repositories/resourceRepository');

function buildClient(rows) {
  const client = {
    query: jest.fn(async (_sql, _params) => ({ rows })),
  };
  return client;
}

describe('resourceRepository.getLineage', () => {
  test('returns lineage ordered root → immediate parent (excluding the anchor)', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 64 });
    // A → B → C; querying C should return [A, B].
    const client = buildClient([
      { id: 3, parentId: 2, depth: 0, isCycle: false, isAnchor: true },
      { id: 2, parentId: 1, depth: 1, isCycle: false, isAnchor: false },
      { id: 1, parentId: null, depth: 2, isCycle: false, isAnchor: false },
    ]);

    const result = await repo.getLineage(client, 1, 3);

    expect(result.found).toBe(true);
    expect(result.lineage).toEqual([1, 2]);
  });

  test('returns found=true with empty lineage for a root resource', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 64 });
    const client = buildClient([
      { id: 1, parentId: null, depth: 0, isCycle: false, isAnchor: true },
    ]);

    const result = await repo.getLineage(client, 1, 1);
    expect(result).toEqual({ found: true, lineage: [] });
  });

  test('returns found=false when the resource is not visible to the calling tenant', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 64 });
    const client = buildClient([]);
    const result = await repo.getLineage(client, 1, 9999);
    expect(result).toEqual({ found: false, lineage: [] });
  });

  test('throws E_LINEAGE_CYCLE when the CTE flags a cycle', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 64 });
    const client = buildClient([
      { id: 3, parentId: 2, depth: 0, isCycle: false, isAnchor: true },
      { id: 2, parentId: 3, depth: 1, isCycle: false, isAnchor: false },
      { id: 3, parentId: 2, depth: 2, isCycle: true, isAnchor: false },
    ]);

    await expect(repo.getLineage(client, 1, 3)).rejects.toMatchObject({
      status: 422,
      code: 'E_LINEAGE_CYCLE',
    });
  });

  test('throws E_LINEAGE_DEPTH_EXCEEDED when the chain hits the cap with a parent still set', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 3 });
    const client = buildClient([
      { id: 4, parentId: 3, depth: 0, isCycle: false, isAnchor: true },
      { id: 3, parentId: 2, depth: 1, isCycle: false, isAnchor: false },
      { id: 2, parentId: 1, depth: 2, isCycle: false, isAnchor: false },
      { id: 1, parentId: 99, depth: 3, isCycle: false, isAnchor: false },
    ]);

    await expect(repo.getLineage(client, 1, 4)).rejects.toMatchObject({
      status: 422,
      code: 'E_LINEAGE_DEPTH_EXCEEDED',
      details: expect.objectContaining({ resourceId: 4, maxLineageDepth: 3 }),
    });
  });

  test('refuses to be constructed with an invalid depth cap', () => {
    expect(() => createResourceRepository({ maxLineageDepth: 0 })).toThrow();
    expect(() => createResourceRepository({ maxLineageDepth: -1 })).toThrow();
    expect(() => createResourceRepository({ maxLineageDepth: 1.5 })).toThrow();
  });

  test('passes [resourceId, maxDepth, accountId] to the SQL query', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 17 });
    const client = buildClient([
      { id: 1, parentId: null, depth: 0, isCycle: false, isAnchor: true },
    ]);
    await repo.getLineage(client, 42, 1);
    expect(client.query).toHaveBeenCalledWith(expect.any(String), [1, 17, 42]);
  });

  test('account_id filters appear explicitly in the generated SQL (defence-in-depth)', async () => {
    const repo = createResourceRepository({ maxLineageDepth: 17 });
    const client = buildClient([
      { id: 1, parentId: null, depth: 0, isCycle: false, isAnchor: true },
    ]);
    await repo.getLineage(client, 42, 1);

    const [sqlArg] = client.query.mock.calls[0];
    // Both anchor and recursive step must filter by account_id.
    expect(sqlArg).toMatch(/account_id\s*=\s*\$3/i);
    // Two occurrences: anchor and recursive step.
    const matches = sqlArg.match(/account_id\s*=\s*\$3/gi) || [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});
