import { describe, expect, it } from 'vitest';
import type { MissingIndex, PlanOperator, PlanStatement, QueryPlan } from './api/executionPlanApi';
import { accessRuntime, analyzeIndexes, compareIndexReviews, draftKeyLimit, repeatedCompositions, type IndexHold } from './indexAnalysis';
import { captureSnapshot, withIndexSnapshot } from './project/analysisSnapshot';
import { reportIndexReview } from './report/indexReport';

function proposal(number: number, equality: string[], inequality: string[] = [], include: string[] = [],
  overrides: Partial<MissingIndex> = {}, hold: IndexHold | null = null): MissingIndex {
  return {
    database: '[SYNTHETIC_INDEX_SECRET]', schema: '[dbo]', table: '[원장. 내역]]2026]', estimatedImpact: 87.4,
    equality, inequality, include, review: {
      planKey: 'p1', groupKey: 'g1', suggestionKey: 'proposal' + number, suggestionIndex: number, targetToken: 1,
      columnGroups: [], draft: { holdReason: hold, keyColumns: equality.length + inequality.length,
        includeColumns: include.length, duplicateColumns: 0 },
    }, ...overrides,
  };
}

function op(key: string, type: string, attributes: Partial<PlanOperator> = {}): PlanOperator {
  return { statementId: 1, nodeId: 1, operatorKey: key, statementKey: 's1', planKey: 'p1',
    physicalOp: type, logicalOp: type, category: type, estimateRows: 1, estimatedTotalSubtreeCost: 0.01,
    counterCount: 1, actualRows: '1000', actualExecutions: '1', actualRowsRead: '1000000', actualRowsPerExecution: 1000,
    actualToEstimatedRatio: 1000, reviewCardinality: true, serialRuntime: true, workerCounters: [
      { thread: 0, brickId: null, actualExecutions: '1', actualRows: '1000', actualRowsRead: '1000000',
        actualEndOfScans: '1', actualLogicalReads: '18446744073709551615', actualPhysicalReads: '0' },
    ],
    indexAccess: { targetToken: 1, objectRecorded: true, indexRecorded: true, aliasRecorded: false }, ...attributes };
}

function statement(missingIndexes: MissingIndex[], operators: PlanOperator[] = [], extras: QueryPlan[] = []): PlanStatement {
  const query: QueryPlan = {
    planKey: 'p1', planIndex: 1, operationType: null, queryVariantId: null,
    rootOperatorKeys: operators.filter(op => op.planKey === 'p1').slice(0, 1).map(op => op.operatorKey!),
    operatorKeys: operators.filter(op => op.planKey === 'p1').map(op => op.operatorKey!),
    missingIndexGroups: [{ groupKey: 'g1', groupIndex: 1, impact: 87.4, impactStatus: 'recorded', suggestionCount: missingIndexes.length }],
    completedRuntimeEvidence: true, degreeOfParallelism: 1,
  };
  return { id: 1, statementKey: 's1', batch: 1, xmlStatementId: 1, elementType: 'StmtSimple',
    statementType: 'SELECT', hasStatementText: true, estimatedCost: null, missingIndexes, operators,
    queryPlans: [query, ...extras], warnings: [], diagnostics: [] };
}

describe('Missing Index source scope and layouts', () => {
  it('preserves occurrences and treats reversed role orders as same composition with different key order', () => {
    const first = proposal(1, ['A', 'B'], ['C', 'D'], ['I', 'J']);
    const second = proposal(2, ['[B]', '[A]'], ['D', 'C'], ['J', 'I']);
    const third = proposal(3, ['A', 'B'], ['C', 'D'], ['J', 'I']);
    const result = analyzeIndexes([statement([first, second, third])], '16.0');
    expect(result.proposals.map(item => item.raw)).toEqual([first, second, third]);
    expect(result.targets.size).toBe(1);
    expect(result.groups).toBe(1);
    expect(repeatedCompositions(result)).toBe(1);
    expect(result.relationships.map(row => row.kind)).toEqual(['reordered']);
    expect(result.impactRange).toEqual([87.4, 87.4]);
    expect(result.proposals[1].columns).toEqual({ EQUALITY: ['B', 'A'], INEQUALITY: ['D', 'C'], INCLUDE: ['J', 'I'] });
  });

  it.each([
    [{ database: '[OtherDB]' }, 2], [{ schema: '[other]' }, 2], [{ table: '[원장. 내역]]2027]' }, 2],
    [{ schema: '[DBO]' }, 2], [{ table: '원장. 내역]2026' }, 1],
    [{ database: null }, 1], [{ table: '[unclosed' }, 1],
  ] as const)('uses complete ordinal target parts with independent bracket handling: %o', (overrides, count) => {
    const a = proposal(1, ['A']);
    const b = proposal(2, ['A'], [], [], overrides);
    expect(analyzeIndexes([statement([a, b])]).targets.size).toBe(count);
  });

  it.each([
    [proposal(2, ['A', 'B'], [], ['I', 'J']), 'contains'],
    [proposal(2, ['B', 'A'], [], ['I']), 'reordered'],
    [proposal(2, ['A', 'B'], ['C']), 'prefix'],
    [proposal(2, ['A', 'C']), 'overlap'],
    [proposal(2, [], ['A'], ['I']), 'roles'],
  ] as const)('identifies only the relevant relationship %s %s', (b, kind) => {
    const a = proposal(1, ['A', 'B'], [], ['I']);
    const result = analyzeIndexes([statement([a, b])]);
    expect(result.relationships).toHaveLength(1);
    expect(result.relationships[0].kind).toBe(kind);
    if (kind === 'contains') expect(result.relationships[0].rightOnly).toEqual(['J']);
    if (kind === 'prefix') expect(result.relationships[0].rightOnly).toEqual(['C']);
  });

  it('compares eligible layouts only and limits same-target pairs without dropping raw proposals', () => {
    const rows = Array.from({ length: 500 }, (_, i) => proposal(i + 1, ['Shared', 'Key' + i]));
    const crowded = analyzeIndexes([statement(rows)], '16.0');
    expect(crowded.proposals).toHaveLength(500);
    expect(crowded.compositions.size).toBe(500);
    expect(crowded.relationshipCounts.overlap).toBe(5000);
    expect([crowded.possiblePairs, crowded.reviewedPairs, crowded.ineligiblePairs]).toEqual([124750, 5000, 0]);
    expect(crowded.unreviewedPairs).toBe(124750 - 5000);
    expect(crowded.relationships).toHaveLength(500);
    expect(crowded.eligible).toBe(500);
    const spread = analyzeIndexes([statement(rows.map((row, index) => ({ ...row, database: 'D' + index })))]);
    expect(spread.targets.size).toBe(500);
    expect(spread.relationshipTotal).toBe(0);
    expect([spread.possiblePairs, spread.reviewedPairs, spread.ineligiblePairs]).toEqual([124750, 0, 124750]);
    expect(spread.unreviewedPairs).toBe(0);
  });

  it('keeps an explicitly unsupported remote record visible without treating it as a confirmed local target', () => {
    const local = proposal(1, ['A']);
    const remote = proposal(2, ['A'], [], [], {}, 'unsupported-target');
    const result = analyzeIndexes([statement([local, remote])]);
    expect(result.proposals[1].raw).toBe(remote);
    expect(result.proposals[1].target).toBeNull();
    expect(result.proposals[1].compositionKey).toBeNull();
    expect(repeatedCompositions(result)).toBe(0);
  });

  it('counts source appearance and missing records without equating environments', () => {
    const a = analyzeIndexes([statement([proposal(1, ['A']), proposal(2, ['B']),
      proposal(3, ['B'], [], [], {}, 'role-conflict')])]);
    const b = analyzeIndexes([statement([proposal(1, ['[A]']), proposal(2, ['C'])])]);
    expect(compareIndexReviews(a, b)).toEqual({ introduced: 1, noLongerRecorded: 1, similar: 1, heldBefore: 1, heldAfter: 0 });
  });

  it('uses backend hold reasons and continues to group well-formed but version-limited keys', () => {
    const keys = Array.from({ length: 17 }, (_, i) => 'A' + i);
    const i = statement([proposal(1, keys), proposal(2, ['A'], ['A'], [], {}, 'role-conflict')]);
    const old = analyzeIndexes([i], '12.0');
    const modern = analyzeIndexes([i], '13.0');
    expect(old.eligible).toBe(0);
    expect(old.holds).toEqual({ 'column-limit': 1, 'role-conflict': 1 });
    expect(old.compositions.size).toBe(1);
    expect(modern.eligible).toBe(1);
    expect(draftKeyLimit('unrecognized')).toBe(16);
  });

  it('keeps access and proposal tokens inside their QueryPlan even when NodeId is repeated', () => {
    const operators = [op('a', 'Key Lookup'), op('b', 'RID Lookup', { planKey: 'p2' }),
      op('c', 'Index Scan', { indexAccess: { targetToken: null, objectRecorded: true, indexRecorded: true, aliasRecorded: false } })];
    const p2: QueryPlan = { planKey: 'p2', planIndex: 2, operationType: null, queryVariantId: null,
      operatorKeys: ['b'], rootOperatorKeys: ['b'] };
    const input = statement([proposal(1, ['A'])], operators, [p2]);
    const result = analyzeIndexes([input]);
    expect(result.access.map(row => row.related.length)).toEqual([1, 0, 0]);
    expect(result.proposals[0].hasLookup).toBe(true);
    expect(analyzeIndexes([input], null, 'p2').proposals).toHaveLength(0);
    const runtime = accessRuntime(result.access[0]);
    expect(runtime.logical.value).toBe('18446744073709551615');
    expect(runtime.physical.value).toBe('0');
    expect(runtime.returnedPercent).toBe('0.1');
  });

  it('uses previous runtime hold policies and exports only safe summary fields', () => {
    const access = op('a', 'Index Seek', { serialRuntime: false,
      counterCount: 2, workerCounters: [op('a', 'Index Seek').workerCounters![0], op('a', 'Index Seek').workerCounters![0]] });
    const statements = [statement([proposal(1, ['SYNTHETIC_PRIVATE_COLUMN']), proposal(2, [], [], ['B'], {}, 'no-key')], [access])];
    const api = { planInformation: { version: null, build: '16.0', runtimeStatus: 'present' as const }, statements, limitations: [] };
    expect(accessRuntime(analyzeIndexes(statements).access[0]).logical).toMatchObject({ value: null, hold: 'worker-scope' });
    const basic = captureSnapshot(null, api, null, '0.1.0', '2026-01-02T03:04:05.000Z')!;
    const storage = withIndexSnapshot(basic, api);
    expect(storage.plan?.indexReview).toMatchObject({ eligible: 1, suggestions: 2, holds: { 'no-key': 1 } });
    for (const content of [storage, reportIndexReview(api)]) {
      expect(JSON.stringify(content)).not.toMatch(/SYNTHETIC_PRIVATE_COLUMN|SYNTHETIC_INDEX_SECRET|CREATE NONCLUSTERED INDEX|proposal1/);
    }
  });
});
