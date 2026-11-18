import { expect, test } from 'vitest';
import type { PlanOperator, QueryPlan } from '../api/executionPlanApi';
import { layoutPlanGraph, nodeHeight, nodeWidth, preparePlanGraph } from './executionPlanGraphLayout';

type Row = [key: string, parent: string | null, children: string[]];
function fixture(rows: Row[], rootOperatorKeys: string[], planKey = 'p1') {
  const operators = new Map<string, PlanOperator>(rows.map(([key, parent, children]) => [key, {
    statementId: 1, nodeId: 0, operatorKey: key, planKey, parentOperatorKey: parent, childOperatorKeys: children,
    physicalOp: 'Index Seek', logicalOp: 'Index Seek', category: 'Index Seek', estimateRows: 2,
    estimatedTotalSubtreeCost: null, counterCount: 0, actualRows: null, actualExecutions: null, actualRowsRead: null,
    actualRowsPerExecution: null, actualToEstimatedRatio: null, reviewCardinality: false,
  }]));
  const plan: QueryPlan = { planKey, planIndex: 1, operationType: null, queryVariantId: null,
    rootOperatorKeys, operatorKeys: rows.map(([key]) => key) };
  return { plan, operators };
}

function position(plan: QueryPlan, operators: ReadonlyMap<string, PlanOperator>) {
  const data = preparePlanGraph(plan, operators);
  if (data.kind === 'invalid') throw new Error(data.reason);
  return layoutPlanGraph(data);
}

test('lays out one root without an edge', () => {
  const { plan, operators } = fixture([['root', null, []]], ['root']);
  const placed = position(plan, operators);
  expect(placed.edges).toEqual([]);
  expect(placed.nodes[0]).toMatchObject({ key: 'root', x: 0, y: 0 });
  expect([placed.width, placed.height]).toEqual([nodeWidth, nodeHeight]);
});

test('keeps root and sibling XML order and only draws explicit parent-child edges', () => {
  const { plan, operators } = fixture([
    ['standalone', null, []], ['first', 'root', []], ['root', null, ['last', 'first']],
    ['leaf', 'last', []], ['last', 'root', ['leaf']],
  ], ['root', 'standalone']);
  const placed = position(plan, operators);
  expect(placed.nodes.map(n => n.key)).toEqual(['root', 'last', 'leaf', 'first', 'standalone']);
  const [root, last, leaf, first, standalone] = placed.nodes;
  expect(last.y + nodeHeight).toBeLessThan(first.y);
  expect(root.y).toBe((last.y + first.y) / 2);
  expect(root.y + nodeHeight).toBeLessThan(standalone.y);
  expect(leaf.x).toBeGreaterThan(last.x + nodeWidth);
  expect(placed.edges.map(e => e.child)).toEqual(['last', 'leaf', 'first']);
  expect(placed.nodes.map(n => n.operator.nodeId)).toEqual([0, 0, 0, 0, 0]);
});

test('uses only the selected plan and rejects a reference into a different plan', () => {
  const left = fixture([['a', null, []]], ['a']);
  const right = fixture([['b', null, []]], ['b'], 'p2');
  const operators = new Map([...left.operators, ...right.operators]);
  expect(position(left.plan, operators).nodes.map(n => n.key)).toEqual(['a']);
  expect(position(right.plan, operators).nodes.map(n => n.key)).toEqual(['b']);
  expect(preparePlanGraph({ ...left.plan, operatorKeys: ['a', 'b'] }, operators).kind).toBe('invalid');
});

test.each([
  ['missing parent', [['a', null, ['b']], ['b', 'missing', []]], ['a']],
  ['missing child', [['a', null, ['missing']]], ['a']],
  ['nonreciprocal parent', [['a', null, []], ['b', 'a', []]], ['a']],
  ['cycle without roots', [['a', 'b', ['b']], ['b', 'a', ['a']]], []],
  ['cycle beside a valid root', [['root', null, []], ['a', 'a', ['a']]], ['root']],
  ['duplicate root', [['a', null, []]], ['a', 'a']],
] as [string, Row[], string[]][])('rejects %s', (_label, rows, roots) => {
  const { plan, operators } = fixture(rows, roots);
  expect(preparePlanGraph(plan, operators)).toMatchObject({ kind: 'invalid' });
});

test('handles a plan with no operators', () => {
  const { plan, operators } = fixture([], []);
  expect(position(plan, operators)).toEqual({ nodes: [], edges: [], width: 0, height: 0 });
});
