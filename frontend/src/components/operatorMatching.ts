import type { OperatorComparisonEvidence, PlanOperator, PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { preparePlanGraph } from './executionPlanGraphLayout';
import type { ComparisonRow } from './planComparisonMetrics';

export type MatchStatus = 'candidate' | 'uncertain' | 'before-only' | 'after-only';
export type MatchRow = {
  status: MatchStatus;
  before?: PlanOperator;
  after?: PlanOperator;
  reason: string;
};

type NodeEvidence = {
  op: PlanOperator;
  anchor?: number;
  context: string | null;
};

const conditionKeys = ['predicate', 'seek', 'join'] as const;

function typeSignature(op?: PlanOperator) {
  return op?.physicalOp && op.logicalOp ? [op.physicalOp, op.logicalOp] : null;
}

function collect(plan: QueryPlan, operators: ReadonlyMap<string, PlanOperator>, intern: (key: string) => number) {
  const data = preparePlanGraph(plan, operators);
  if (data.kind === 'invalid') return null;
  const byKey = new Map<string, NodeEvidence>();
  const groups = new Map<number, NodeEvidence[]>();

  // preparePlanGraph has validated the forest and returned parent-before-child order.
  for (let i = data.nodes.length - 1; i >= 0; i--) {
    const node = data.nodes[i];
    const op = node.operator;
    const identity = op.comparisonEvidence;
    const children = node.children.map(key => byKey.get(key));
    const childAnchors = children.map(child => child?.anchor);
    const types = children.map(child => typeSignature(child?.op));
    const parent = node.parent === null ? ['root'] : typeSignature(operators.get(node.parent));
    const context = parent && types.every(type => type !== null) ? JSON.stringify([parent, types]) : null;
    // Distinct child anchors preserve input order and avoid assuming roles in self-joins.
    const role = op.logicalOp?.endsWith(' Join') ? 'join' : op.logicalOp;
    const branchAnchor = role && childAnchors.length && childAnchors.every(anchor => anchor != null) &&
      new Set(childAnchors).size === childAnchors.length ? intern(JSON.stringify(['branch', role, childAnchors])) : undefined;
    const anchor = identity?.object == null ? branchAnchor : intern(JSON.stringify(['object', identity.object]));
    const feature = { op, anchor, context };
    byKey.set(node.key, feature);
    if (anchor != null) {
      const group = groups.get(anchor);
      if (group) group.push(feature);
      else groups.set(anchor, [feature]);
    }
  }

  return { groups, nodes: data.nodes.map(node => byKey.get(node.key)!) };
}

function assess(before: NodeEvidence, after: NodeEvidence): { candidate: boolean; reason: string } {
  const left = before.op.comparisonEvidence;
  const right = after.op.comparisonEvidence;
  const leftType = typeSignature(before.op);
  const rightType = typeSignature(after.op);
  if (!left || !right || left.incomplete || right.incomplete || !leftType || !rightType ||
    left.output == null || right.output == null)
    return { candidate: false, reason: '개체·인덱스·출력 또는 연산 특성 기록이 충분하지 않습니다.' };
  if (left.output !== right.output)
    return { candidate: false, reason: 'OutputList XML이 다릅니다.' };
  if (conditionKeys.some(key => left[key] !== right[key]))
    return { candidate: false, reason: '조건 XML의 기록 여부 또는 내용이 다릅니다.' };

  const recordedCondition = conditionKeys.some(key => left[key] != null);
  const sameType = leftType[0] === rightType[0] && leftType[1] === rightType[1];
  const sameContext = before.context !== null && before.context === after.context;
  if (!recordedCondition && (!sameType || !sameContext))
    return { candidate: false, reason: '조건이 미기록이며 연산 유형이나 부모·자식 문맥도 일치하지 않습니다.' };
  const anchor = left.object != null ? '데이터베이스·스키마·테이블' : '정렬된 하위 개체 구조';
  const condition = recordedCondition ? '기록된 조건 XML' : '유형·부모 자식 문맥';
  return { candidate: true, reason: `${anchor}, OutputList, ${condition} 일치.${recordedCondition ? '' : ' 조건 미기록.'}` };
}

export function matchOperators(beforePlan: QueryPlan, beforeOperators: ReadonlyMap<string, PlanOperator>,
  afterPlan: QueryPlan, afterOperators: ReadonlyMap<string, PlanOperator>): MatchRow[] | null {
  const anchors = new Map<string, number>();
  const intern = (value: string) => {
    const id = anchors.get(value) ?? anchors.size + 1;
    anchors.set(value, id);
    return id;
  };
  const left = collect(beforePlan, beforeOperators, intern);
  const right = collect(afterPlan, afterOperators, intern);
  if (!left || !right) return null;
  const matchedAfter = new Set<PlanOperator>();
  const rows: MatchRow[] = [];

  function resolve(node: NodeEvidence, side: 'before' | 'after'): MatchRow {
    const self = side === 'before' ? left! : right!;
    const other = side === 'before' ? right! : left!;
    if (node.anchor == null || node.op.comparisonEvidence?.incomplete || node.op.comparisonEvidence?.output == null ||
      !typeSignature(node.op))
      return { status: 'uncertain', [side]: node.op, reason: '기록된 접근 개체 또는 하위 개체 구조가 충분하지 않습니다.' };
    const ownGroup = self.groups.get(node.anchor)!;
    const targets = other.groups.get(node.anchor) ?? [];
    if (targets.length === 0)
      return { status: side === 'before' ? 'before-only' : 'after-only', [side]: node.op, reason: '반대편에 같은 비교 근거 그룹이 없습니다.' };
    if (ownGroup.length !== 1 || targets.length !== 1)
      return { status: 'uncertain', [side]: node.op, reason: `공통 근거에 여러 노드가 해당합니다 (이쪽 ${ownGroup.length}, 반대쪽 ${targets.length}).` };

    const assessment = assess(node, targets[0]);
    if (side === 'before' && assessment.candidate) {
      matchedAfter.add(targets[0].op);
      return { status: 'candidate', before: node.op, after: targets[0].op, reason: assessment.reason };
    }
    return { status: 'uncertain', [side]: node.op, reason: assessment.reason };
  }

  for (const node of left.nodes) rows.push(resolve(node, 'before'));
  for (const node of right.nodes) {
    if (!matchedAfter.has(node.op)) rows.push(resolve(node, 'after'));
  }
  return rows;
}

export function operatorStructureRows(before: PlanOperator, after: PlanOperator,
  beforeOperators: ReadonlyMap<string, PlanOperator>, afterOperators: ReadonlyMap<string, PlanOperator>): ComparisonRow[] {
  const left = before.comparisonEvidence;
  const right = after.comparisonEvidence;
  function evidence(label: string, key: keyof Omit<OperatorComparisonEvidence, 'incomplete'>, difference: string): ComparisonRow {
    const a = left?.[key];
    const b = right?.[key];
    return { label, before: a == null ? null : '기록 있음', after: b == null ? null : '기록 있음',
      change: a == null || b == null ? '비교 보류 · 미기록' : a === b ? '일치' : difference };
  }
  function text(label: string, a: string | null, b: string | null): ComparisonRow {
    return { label, before: a, after: b, change: a == null || b == null ? '비교 보류 · 미기록' : a === b ? '일치' : '변경' };
  }
  const parent = (op: PlanOperator, nodes: ReadonlyMap<string, PlanOperator>) =>
    op.parentOperatorKey === null ? '루트' : op.parentOperatorKey ? nodes.get(op.parentOperatorKey)?.physicalOp ?? null : null;
  const children = (op: PlanOperator, nodes: ReadonlyMap<string, PlanOperator>) => {
    const names = op.childOperatorKeys?.map(key => nodes.get(key)?.physicalOp);
    return !names || names.some(name => !name) ? null : names.join(' → ') || '자식 없음';
  };
  const warnings = (op: PlanOperator) => op.warningKinds ? [...op.warningKinds].sort().join(', ') || '기록 없음' : null;
  return [
    text('PhysicalOp 변경', before.physicalOp, after.physicalOp),
    text('LogicalOp 변경', before.logicalOp, after.logicalOp),
    evidence('접근 개체', 'object', '식별 정보 변경'),
    evidence('인덱스', 'index', '식별 정보 변경'),
    evidence('OutputList', 'output', 'XML 차이'),
    evidence('Predicate', 'predicate', 'XML 차이'),
    evidence('Seek Predicates', 'seek', 'XML 차이'),
    evidence('JOIN 속성', 'join', 'XML 차이'),
    text('부모 연산 유형', parent(before, beforeOperators), parent(after, afterOperators)),
    text('자식 연산 유형 순서', children(before, beforeOperators), children(after, afterOperators)),
    text('노드 XML 경고', warnings(before), warnings(after)),
  ];
}

export function missingIndexChange(before: PlanStatement['missingIndexes'], after: PlanStatement['missingIndexes']) {
  if (!before.length && !after.length) return '양쪽 XML에 기록 없음';
  if (before.length !== after.length) return '기록된 항목 수 변경';

  const signature = (entry: PlanStatement['missingIndexes'][number]) => JSON.stringify([
    entry.database, entry.schema, entry.table, entry.estimatedImpact, entry.equality, entry.inequality, entry.include,
  ]);
  const remaining = new Map<string, number>();
  for (const entry of before) {
    const key = signature(entry);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const entry of after) {
    const key = signature(entry);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return '기록된 항목 내용 변경';
    remaining.set(key, count - 1);
  }
  return '기록된 항목 일치';
}
