import { expect, test } from 'vitest';
import type { OperatorComparisonEvidence, PlanOperator, QueryPlan } from '../api/executionPlanApi';
import { matchOperators, missingIndexChange, operatorStructureRows } from './operatorMatching';

type Spec = Partial<PlanOperator> & { children?: number[] };
const objectEvidence = (object: number, options: Partial<OperatorComparisonEvidence> = {}) => ({
  object, index: 20, output: 30, predicate: 40, seek: null, join: null, incomplete: false, ...options,
});

function forest(specs: Spec[], planKey = 'b1/s1/p1') {
  const keys = specs.map((_, index) => `${planKey}/o${index + 1}`);
  const parents = new Map<number, number>();
  specs.forEach((spec, index) => spec.children?.forEach(child => parents.set(child, index)));
  const plan: QueryPlan = { planKey, planIndex: 1, operationType: null, queryVariantId: null, operatorKeys: keys,
    rootOperatorKeys: keys.filter((_, index) => !parents.has(index)) };
  const operators = new Map<string, PlanOperator>(specs.map(({ children, ...spec }, i) => [keys[i], {
    statementId: 1, nodeId: i, operatorKey: keys[i], planKey, category: 'Table Scan',
    physicalOp: 'Table Scan', logicalOp: 'Table Scan', parentOperatorKey: keys[parents.get(i)!] ?? null,
    childOperatorKeys: children?.map(index => keys[index]) ?? [],
    estimateRows: 1, estimatedTotalSubtreeCost: 1, counterCount: 0, actualRows: null,
    actualRowsRead: null, actualExecutions: null, actualRowsPerExecution: null, actualToEstimatedRatio: null,
    reviewCardinality: false, comparisonEvidence: objectEvidence(i + 1), ...spec,
  }]));
  return { plan, operators };
}

function matches(a: Spec[], b: Spec[]) {
  const before = forest(a);
  const after = forest(b);
  return matchOperators(before.plan, before.operators, after.plan, after.operators)!;
}

test('keeps identical or renumbered plans as structural candidates', () => {
  const result = matches([{ nodeId: 4 }, { nodeId: 6 }], [{ nodeId: 22 }, { nodeId: 6 }]);
  expect(result.map(row => [row.status, row.before?.nodeId, row.after?.nodeId])).toEqual([
    ['candidate', 4, 22], ['candidate', 6, 6],
  ]);
  expect(result[0].reason).toContain('OutputList');
});

test('does not infer an operator match from repeated file-local IDs', () => {
  const result = matches([{ nodeId: 1, comparisonEvidence: objectEvidence(1) }],
    [{ nodeId: 1, comparisonEvidence: objectEvidence(9) }]);
  expect(result.map(row => row.status)).toEqual(['before-only', 'after-only']);
  expect(result.every(row => row.before == null || row.after == null)).toBe(true);
  expect(result[0].before?.operatorKey).toBe(result[1].after?.operatorKey);
});

test.each([[2, 2], [1, 2], [2, 1]] as const)('holds all nodes sharing a table and index for %i:%i groups', (l, r) => {
  const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({
    comparisonEvidence: objectEvidence(1, { output: 30 + i }),
  }));
  const result = matches(nodes(l), nodes(r));
  expect(result).toHaveLength(l + r);
  expect(result.every(row => row.status === 'uncertain' && row.reason.includes('여러 노드'))).toBe(true);
});

test('reports scan/seek and index changes without automatically pairing their different predicates', () => {
  const before = forest([{ physicalOp: 'Index Scan', logicalOp: 'Index Scan' }]);
  const after = forest([{ physicalOp: 'Index Seek', logicalOp: 'Index Seek',
    comparisonEvidence: objectEvidence(1, { index: 99, seek: 75 }) }]);
  const rows = matchOperators(before.plan, before.operators, after.plan, after.operators)!;
  expect(rows.map(row => row.status)).toEqual(['uncertain', 'uncertain']);
  const diff = operatorStructureRows([...before.operators.values()][0], [...after.operators.values()][0],
    before.operators, after.operators);
  expect(diff).toContainEqual({ label: 'PhysicalOp 변경', before: 'Index Scan', after: 'Index Seek', change: '변경' });
  expect(diff).toContainEqual({ label: '인덱스', before: '기록 있음', after: '기록 있음', change: '식별 정보 변경' });
  expect(diff).toContainEqual({ label: 'Seek Predicates', before: null, after: '기록 있음', change: '비교 보류 · 미기록' });
});

test('uses ordered child object anchors and identifies a supported join type change', () => {
  const join = { physicalOp: 'Hash Match', logicalOp: 'Inner Join', children: [1, 2],
    comparisonEvidence: objectEvidence(1, { object: null, join: 50 }) };
  const before = forest([join, {}, {}]);
  const after = forest([{ ...join, physicalOp: 'Merge Join', logicalOp: 'Left Outer Join', nodeId: 91 }, {}, {}]);
  const row = matchOperators(before.plan, before.operators, after.plan, after.operators)![0];
  expect(row.status).toBe('candidate');
  expect(row.reason).toContain('하위 개체 구조');
  expect(operatorStructureRows(row.before!, row.after!, before.operators, after.operators))
    .toContainEqual({ label: 'LogicalOp 변경', before: 'Inner Join', after: 'Left Outer Join', change: '변경' });
  const reordered = forest([{ ...join, children: [2, 1] }, {}, {}]);
  expect(matchOperators(before.plan, before.operators, reordered.plan, reordered.operators)![0].status).toBe('before-only');
});

test('holds incomplete identity, missing predicates, and uncorroborated parent context changes', () => {
  const bad = matches([{ comparisonEvidence: objectEvidence(1, { object: null, incomplete: true }) }],
    [{ comparisonEvidence: objectEvidence(1, { output: null }) }]);
  expect(bad.map(row => row.status)).toEqual(['uncertain', 'uncertain']);
  expect(matches([{}], [{ comparisonEvidence: objectEvidence(1, { predicate: null }) }])
    .map(row => row.status)).toEqual(['uncertain', 'uncertain']);

  const node = { comparisonEvidence: objectEvidence(1, { predicate: null }) };
  const wrapper = { physicalOp: 'Sort', logicalOp: 'Sort', children: [1],
    comparisonEvidence: objectEvidence(1, { object: null, predicate: null }) };
  const moved = matches([node], [wrapper, node]);
  expect(moved[0]).toMatchObject({ status: 'uncertain', reason: expect.stringContaining('문맥') });
});

test.each([
  [{ output: 31 }, 'OutputList XML이 다릅니다.'],
  [{ predicate: 41 }, '조건 XML의 기록 여부 또는 내용이 다릅니다.'],
] as const)('holds a unique access group when recorded comparison evidence changes', (change, reason) => {
  const result = matches([{}], [{ comparisonEvidence: objectEvidence(1, change) }]);
  expect(result).toHaveLength(2);
  expect(result.every(row => row.status === 'uncertain' && row.reason === reason)).toBe(true);
});

test('preserves plan membership and analyzes past the graph display limit', () => {
  const before = forest(Array.from({ length: 501 }, () => ({})));
  const after = forest(Array.from({ length: 501 }, (_, i) => ({ nodeId: 700 - i })), 'b1/s1/p2');
  const afterOperators = new Map([...after.operators, ...before.operators]);
  const result = matchOperators(before.plan, before.operators, after.plan, afterOperators)!;
  expect(result).toHaveLength(501);
  expect(result.every(row => row.status === 'candidate' && row.after?.planKey === 'b1/s1/p2')).toBe(true);
  expect(matchOperators(before.plan, before.operators, { ...after.plan, operatorKeys: before.plan.operatorKeys }, afterOperators)).toBeNull();
});

test('compares recorded missing-index suggestions even when the counts stay the same', () => {
  const orders = { database: '[Db]', schema: '[dbo]', table: '[Orders]', estimatedImpact: 9,
    equality: ['[Id]'], inequality: [], include: [] };
  const people = { ...orders, table: '[People]' };
  expect(missingIndexChange([orders, people], [people, orders])).toBe('기록된 항목 일치');
  expect(missingIndexChange([orders], [{ ...orders, include: ['[Status]'] }])).toBe('기록된 항목 내용 변경');
  expect(missingIndexChange([orders, orders], [orders, people])).toBe('기록된 항목 내용 변경');
  expect(missingIndexChange([orders], [])).toBe('기록된 항목 수 변경');
});
