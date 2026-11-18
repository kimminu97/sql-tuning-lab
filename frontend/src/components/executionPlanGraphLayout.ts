import type { PlanOperator, QueryPlan } from '../api/executionPlanApi';

export const nodeWidth = 224;
export const nodeHeight = 132;
const columnGap = 64;
const rowGap = 28;

interface GraphNode {
  key: string;
  operator: PlanOperator;
  parent: string | null;
  children: readonly string[];
}

interface Graph {
  nodes: GraphNode[];
}

export type GraphData = ({ kind: 'ready' } & Graph) | { kind: 'invalid'; reason: string };

export function preparePlanGraph(plan: QueryPlan, operators: ReadonlyMap<string, PlanOperator>): GraphData {
  const byKey = new Map<string, GraphNode>();
  const roots = new Set(plan.rootOperatorKeys);
  for (const key of plan.operatorKeys) {
    const operator = operators.get(key);
    if (!operator || operator.operatorKey !== key || operator.planKey !== plan.planKey || byKey.has(key))
      return { kind: 'invalid', reason: '계획의 연산자 키 또는 소속 계획이 일치하지 않습니다.' };
    byKey.set(key, { key, operator, parent: operator.parentOperatorKey ?? null, children: operator.childOperatorKeys ?? [] });
  }

  const incoming = new Set<string>();
  for (const node of byKey.values()) {
    if ((node.parent === null) !== roots.has(node.key))
      return { kind: 'invalid', reason: '계획의 루트와 부모 참조가 일치하지 않습니다.' };
    for (const child of node.children) {
      if (byKey.get(child)?.parent !== node.key || incoming.has(child))
        return { kind: 'invalid', reason: '부모와 자식의 연산자 참조가 일치하지 않습니다.' };
      incoming.add(child);
    }
  }
  if ([...byKey.values()].some(node => node.parent !== null && !incoming.has(node.key)))
    return { kind: 'invalid', reason: '부모와 자식의 연산자 참조가 일치하지 않습니다.' };

  const nodes: GraphNode[] = [];
  const seen = new Set<string>();
  const pending = [...plan.rootOperatorKeys].reverse();
  while (pending.length > 0) {
    const key = pending.pop()!;
    const node = byKey.get(key);
    if (!node || seen.has(key))
      return { kind: 'invalid', reason: '계획에 중복 또는 존재하지 않는 루트가 있습니다.' };
    seen.add(key);
    nodes.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
  }
  if (nodes.length !== byKey.size)
    return { kind: 'invalid', reason: '루트에서 도달할 수 없는 순환 관계가 있습니다.' };

  return { kind: 'ready', nodes };
}

export function layoutPlanGraph({ nodes }: Graph) {
  const positions = new Map<string, { x: number; y: number }>();
  let nextLeaf = 0;
  let right = 0;
  for (const node of nodes) {
    const x = node.parent === null ? 0 : positions.get(node.parent)!.x + nodeWidth + columnGap;
    const y = node.children.length === 0 ? nextLeaf++ * (nodeHeight + rowGap) : 0;
    positions.set(node.key, { x, y });
    right = Math.max(right, x + nodeWidth);
  }

  // Each parent's vertical center stays between its first and last child.
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.children.length > 0) {
      const first = positions.get(node.children[0])!;
      const last = positions.get(node.children[node.children.length - 1])!;
      positions.get(node.key)!.y = (first.y + last.y) / 2;
    }
  }
  const placed = nodes.map(node => ({ ...node, ...positions.get(node.key)! }));
  const edges = placed.flatMap(node => {
    if (node.parent === null) return [];
    const parent = positions.get(node.parent)!;
    const fromX = parent.x + nodeWidth;
    const fromY = parent.y + nodeHeight / 2;
    const toY = node.y + nodeHeight / 2;
    const midX = fromX + columnGap / 2;
    return [{ child: node.key, path: `M ${fromX} ${fromY} C ${midX} ${fromY} ${midX} ${toY} ${node.x} ${toY}` }];
  });
  return { nodes: placed, edges, width: right, height: nextLeaf > 0 ? nextLeaf * (nodeHeight + rowGap) - rowGap : 0 };
}

export type GraphLayout = ReturnType<typeof layoutPlanGraph>;
