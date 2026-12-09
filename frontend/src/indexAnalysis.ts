import type { IndexAccessEvidence, MissingIndex, MissingIndexGroupRecord, PlanOperator, PlanStatement, QueryPlan } from './api/executionPlanApi';
import { analyzeBottlenecks, metricValue } from './bottleneckAnalysis';

export const indexRoles = ['EQUALITY', 'INEQUALITY', 'INCLUDE'] as const;
export type IndexRole = typeof indexRoles[number];
export const indexHoldLabels = {
  target: 'Database·Schema·Table 중 정확히 해석할 수 없는 식별자가 있음',
  'unsupported-target': '원격 또는 일시 개체의 범위와 저장 방식 확인 필요',
  'column-groups': '누락·중복 또는 지원 범위 밖 컬럼 역할',
  identifier: '해석할 수 없는 컬럼 식별자',
  'column-identity': '컬럼 이름과 ColumnId 기록이 상충함',
  'role-conflict': '한 컬럼의 역할이 충돌하거나 Collation 확인 필요',
  'column-limit': '확인 가능한 SQL Server 버전의 컬럼 개수 상한 초과',
  'no-key': 'Key 컬럼 미기록',
  syntax: '단일 CREATE NONCLUSTERED INDEX AST 확인 실패',
  metadata: '원본 컬럼 역할 메타데이터 미기록',
} as const;
export type IndexHold = keyof typeof indexHoldLabels;
export const relationshipLabels = {
  contains: '동일 순서 Key의 INCLUDE 포함',
  reordered: '같은 Key 컬럼 집합, 다른 초안 순서',
  prefix: '검토용 Key 순서의 접두부',
  overlap: 'Key 일부 겹침',
  roles: '겹치는 컬럼의 역할이 다름',
} as const;
export type RelationshipKind = keyof typeof relationshipLabels;
export const relationshipKinds = Object.keys(relationshipLabels) as RelationshipKind[];
export const indexGuide = [
  '대상 DB와 권한을 확인하고 Heap·Clustered 여부, 기존 Key 순서·INCLUDE·필터, PK·UNIQUE와 비활성 인덱스를 대조하세요.',
  '컬럼 자료형과 Key 바이트, 계산 열, Collation, 선택도·NULL 비율·파라미터 분포, 조인 및 정렬 조건을 확인하세요.',
  '잠금·로그·저장공간과 INSERT·UPDATE·DELETE·유지보수 비용을 함께 평가하세요.',
  '다른 실행과 분리해 동일 조건의 전후 계획 및 STATISTICS IO/TIME을 반복 수집하고, 결과 동등성과 전체 워크로드를 검증하세요.',
];
export const accessKinds = {
  'Key Lookup': 'lookup', 'RID Lookup': 'lookup', 'Table Scan': 'scan', 'Clustered Index Scan': 'scan',
  'Index Scan': 'scan', 'Clustered Index Seek': 'seek', 'Index Seek': 'seek',
} as const;
export type AccessKind = typeof accessKinds[keyof typeof accessKinds];

type Columns = Record<IndexRole, string[]>;
export type IndexProposal = {
  key: string; raw: MissingIndex; statement: PlanStatement; plan?: QueryPlan; group?: MissingIndexGroupRecord;
  target: string[] | null; targetKey: string | null; columns: Columns; compositionKey: string | null;
  hold: IndexHold | null; duplicates: number; hasLookup: boolean;
};
type Layout = { key: string; representative: IndexProposal; ordered: string[]; keySet: Set<string>;
  include: Set<string>; roles: Map<string, IndexRole> };
export type IndexRelationship = { kind: RelationshipKind; left: IndexProposal; right: IndexProposal;
  common: string[]; leftOnly: string[]; rightOnly: string[] };
export type IndexAccess = { statement: PlanStatement; plan: QueryPlan; op: PlanOperator; kind: AccessKind;
  evidence?: IndexAccessEvidence; related: IndexProposal[] };
export type IndexAnalysis = {
  proposals: IndexProposal[]; groups: number; targets: Map<string, string[]>; compositions: Map<string, IndexProposal[]>;
  relationships: IndexRelationship[]; relationshipCounts: Record<RelationshipKind, number>;
  possiblePairs: number; reviewedPairs: number; ineligiblePairs: number; unreviewedPairs: number;
  relationshipTotal: number; eligible: number; holds: Partial<Record<IndexHold, number>>;
  access: IndexAccess[]; accessByTarget: Map<string, IndexAccess[]>; accessCounts: Record<AccessKind, number>; impactRange: [number, number] | null;
};
const perTargetPairs = 5000;
const maximumPairs = 20000;
const maximumVisibleRelationships = 500;

function identifier(raw: string | null | undefined) {
  if (!raw || raw.length > 258 || /[;\p{Cc}\p{Cf}\p{Cs}\uFFFD]|--|\/\*|\*\//u.test(raw)) return null;
  let name = raw;
  if (raw.startsWith('[')) {
    if (!raw.endsWith(']')) return null;
    const value = raw.slice(1, -1);
    if (/](?!])/.test(value.replaceAll(']]', '_'))) return null;
    name = value.replaceAll(']]', ']');
  } else if (raw.trim() !== raw || raw.startsWith('"') || raw.includes('[') || raw.endsWith(']')) return null;
  return name.trim().length > 0 && name.length <= 128 ? name : null;
}

export function draftKeyLimit(build?: string | null) {
  return /^(?:13|14|15|16|17)(?:\.\d+){1,3}$/.test(build ?? '') ? 32 : 16;
}

function fromProposal(statement: PlanStatement, raw: MissingIndex, index: number, plan: QueryPlan | undefined,
  group: MissingIndexGroupRecord | undefined, keyLimit: number, lookup: boolean): IndexProposal {
  const object = [raw.database, raw.schema, raw.table].map(identifier);
  const target = raw.review?.draft.holdReason !== 'unsupported-target' &&
    object.every((part): part is string => part !== null) ? object : null;
  const targetKey = target ? JSON.stringify(target) : null;
  const columns: Columns = { EQUALITY: [], INEQUALITY: [], INCLUDE: [] };
  for (const [role, values] of Object.entries({ EQUALITY: raw.equality, INEQUALITY: raw.inequality, INCLUDE: raw.include })) {
    columns[role as IndexRole] = [...new Set(values.map(identifier).filter((name): name is string => name !== null))];
  }
  const status = raw.review?.draft;
  const hold = (status?.holdReason ?? (status ? null : 'metadata')) ||
    (status && status.keyColumns > keyLimit ? 'column-limit' : null);
  const compositionKey = targetKey && (hold === null || hold === 'column-limit') && columns.EQUALITY.length + columns.INEQUALITY.length
    ? JSON.stringify([targetKey, ...indexRoles.map(role => [...columns[role]].sort())]) : null;
  return { key: raw.review?.suggestionKey ?? statement.id + '/legacy/' + index, raw, statement, plan, group, target, targetKey,
    columns, compositionKey, hold, hasLookup: lookup, duplicates: status?.duplicateColumns ?? 0 };
}

function layout(proposal: IndexProposal): Layout {
  const roles = new Map<string, IndexRole>();
  for (const role of indexRoles) for (const column of proposal.columns[role]) roles.set(column, role);
  const ordered = [...proposal.columns.EQUALITY, ...proposal.columns.INEQUALITY];
  return { key: JSON.stringify([proposal.compositionKey, ordered]), representative: proposal,
    ordered, keySet: new Set(ordered), include: new Set(proposal.columns.INCLUDE), roles };
}

function relationships(left: Layout, right: Layout): IndexRelationship[] {
  const common = left.ordered.filter(column => right.keySet.has(column));
  const leftOnly = left.ordered.filter(column => !right.keySet.has(column));
  const rightOnly = right.ordered.filter(column => !left.keySet.has(column));
  const make = (kind: RelationshipKind, swap = false, shared = common, first = leftOnly, second = rightOnly): IndexRelationship =>
    ({ kind, left: (swap ? right : left).representative, right: (swap ? left : right).representative,
      common: shared, leftOnly: swap ? second : first, rightOnly: swap ? first : second });
  const conflicts = [...left.roles].filter(([column, role]) => right.roles.has(column) && right.roles.get(column) !== role);
  if (conflicts.length) return [make('roles', false, conflicts.map(([column]) => column))];
  if (!common.length) return [];
  if (!leftOnly.length && !rightOnly.length) {
    if (!left.ordered.every((column, index) => column === right.ordered[index])) return [make('reordered')];
    const aOnly = [...left.include].filter(column => !right.include.has(column));
    const bOnly = [...right.include].filter(column => !left.include.has(column));
    if (!!aOnly.length === !!bOnly.length) return [];
    return [make('contains', aOnly.length > 0, [...left.include].filter(column => right.include.has(column)), aOnly, bOnly)];
  }
  const smallest = left.ordered.length <= right.ordered.length ? left : right;
  const largest = smallest === left ? right : left;
  if (smallest.ordered.length < largest.ordered.length && smallest.ordered.every((column, index) => column === largest.ordered[index]))
    return [make('prefix', smallest === right)];
  return [make('overlap')];
}

function groupRows<T>(map: Map<string, T[]>, key: string, value: T) {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

const caches = new WeakMap<readonly PlanStatement[], Map<string, IndexAnalysis>>();
export function analyzeIndexes(statements: readonly PlanStatement[], build?: string | null, planKey?: string): IndexAnalysis {
  const limit = draftKeyLimit(build);
  const cacheKey = JSON.stringify([limit, planKey]);
  let scope = caches.get(statements);
  if (!scope) caches.set(statements, scope = new Map());
  const cached = scope.get(cacheKey);
  if (cached) return cached;
  const queryByKey = new Map<string, QueryPlan>();
  const groupByKey = new Map<string, MissingIndexGroupRecord>();
  const lookupScopes = new Set<string>();
  const proposals: IndexProposal[] = [];
  const access: IndexAccess[] = [];
  const accessByTarget = new Map<string, IndexAccess[]>();
  const byPlanAndTarget = new Map<string, IndexProposal[]>();
  const targets = new Map<string, string[]>();
  const compositions = new Map<string, IndexProposal[]>();
  const layouts = new Map<string, Map<string, Layout>>();
  const holds: IndexAnalysis['holds'] = {};
  const accessCounts: IndexAnalysis['accessCounts'] = { lookup: 0, scan: 0, seek: 0 };
  let eligible = 0;
  let minImpact = Infinity;
  let maxImpact = -Infinity;
  const scopeKey = (plan: string, target: number) => plan + '/' + target;

  for (const statement of statements) {
    for (const query of statement.queryPlans ?? []) {
      if (planKey && planKey !== query.planKey) continue;
      queryByKey.set(query.planKey, query);
      for (const group of query.missingIndexGroups ?? []) {
        groupByKey.set(group.groupKey, group);
        if (group.impact != null) {
          minImpact = Math.min(minImpact, group.impact);
          maxImpact = Math.max(maxImpact, group.impact);
        }
      }
    }
    for (const op of statement.operators) {
      if (op.planKey && queryByKey.has(op.planKey) && op.indexAccess?.targetToken != null &&
        (op.category === 'Key Lookup' || op.category === 'RID Lookup'))
        lookupScopes.add(scopeKey(op.planKey, op.indexAccess.targetToken));
    }
    statement.missingIndexes.forEach((raw, index) => {
      const metadata = raw.review;
      if (planKey && planKey !== metadata?.planKey) return;
      const query = metadata ? queryByKey.get(metadata.planKey) : undefined;
      const group = metadata ? groupByKey.get(metadata.groupKey) : undefined;
      const link = query && metadata?.targetToken != null ? scopeKey(query.planKey, metadata.targetToken) : null;
      const item = fromProposal(statement, raw, index, query, group, limit, link !== null && lookupScopes.has(link));
      proposals.push(item);
      if (link) groupRows(byPlanAndTarget, link, item);
      if (item.target && item.targetKey) targets.set(item.targetKey, item.target);
      if (item.hold) holds[item.hold] = (holds[item.hold] ?? 0) + 1;
      else eligible++;
      if (item.compositionKey && item.targetKey) {
        groupRows(compositions, item.compositionKey, item);
        let table = layouts.get(item.targetKey);
        if (!table) layouts.set(item.targetKey, table = new Map());
        const variant = layout(item);
        if (!table.has(variant.key)) table.set(variant.key, variant);
      }
    });
    for (const op of statement.operators) {
      if (!op.planKey || !op.operatorKey || !Object.hasOwn(accessKinds, op.category)) continue;
      const plan = queryByKey.get(op.planKey);
      if (!plan) continue;
      const kind = accessKinds[op.category as keyof typeof accessKinds];
      const token = op.indexAccess?.targetToken;
      const key = token == null ? null : scopeKey(plan.planKey, token);
      const item = { statement, plan, op, kind, evidence: op.indexAccess, related: key ? byPlanAndTarget.get(key) ?? [] : [] };
      access.push(item);
      if (key) groupRows(accessByTarget, key, item);
      accessCounts[kind]++;
    }
  }

  const relationRows: IndexRelationship[] = [];
  const relationCounts: IndexAnalysis['relationshipCounts'] = { contains: 0, reordered: 0, prefix: 0, overlap: 0, roles: 0 };
  let inspected = 0;
  let available = 0;
  let layoutCount = 0;
  for (const table of layouts.values()) {
    const variants = [...table.values()];
    layoutCount += variants.length;
    available += variants.length * (variants.length - 1) / 2;
    let withinTable = 0;
    for (let i = 0; i < variants.length && withinTable < perTargetPairs && inspected < maximumPairs; i++) {
      for (let j = i + 1; j < variants.length && withinTable < perTargetPairs && inspected < maximumPairs; j++) {
        withinTable++;
        inspected++;
        for (const relation of relationships(variants[i], variants[j])) {
          relationCounts[relation.kind]++;
          if (relationRows.length < maximumVisibleRelationships) relationRows.push(relation);
        }
      }
    }
  }
  const possible = layoutCount * (layoutCount - 1) / 2;
  const result: IndexAnalysis = { proposals, groups: groupByKey.size, targets, compositions, relationships: relationRows,
    relationshipCounts: relationCounts, relationshipTotal: Object.values(relationCounts).reduce((sum, count) => sum + count, 0),
    possiblePairs: possible, reviewedPairs: inspected, ineligiblePairs: possible - available,
    unreviewedPairs: available - inspected, access, accessByTarget, accessCounts, eligible, holds,
    impactRange: Number.isFinite(minImpact) ? [minImpact, maxImpact] : null };
  scope.set(cacheKey, result);
  return result;
}

export function repeatedCompositions(analysis: IndexAnalysis) {
  return [...analysis.compositions.values()].filter(group => group.length > 1).length;
}

export function accessRuntime(access: IndexAccess) {
  const analysis = analyzeBottlenecks(access.statement, access.plan);
  const candidate = access.op.operatorKey ? analysis.byOperator.get(access.op.operatorKey) : undefined;
  const lookup = candidate?.diagnostics.find(item => item.ruleId === 'PLAN005')?.lookup;
  const counter = (key: 'logical' | 'physical' | 'executions') => {
    const observation = candidate?.observations?.[key];
    return { value: observation?.value === undefined ? null : metricValue(observation.value),
      rank: analysis.rankings[key].rows.find(row => row.candidate === candidate)?.rank, hold: observation?.hold };
  };
  return { logical: counter('logical'), physical: counter('physical'), executions: counter('executions'),
    actualRows: access.op.actualRows, readRows: access.op.actualRowsRead,
    returnedPercent: candidate?.returnedPercent, lookup, diagnosticRules: [...new Set(candidate?.diagnostics.map(item => item.ruleId))] };
}

export function compareIndexReviews(before: IndexAnalysis, after: IndexAnalysis) {
  const left = new Set(before.proposals.flatMap(item => item.compositionKey ? [item.compositionKey] : []));
  const right = new Set(after.proposals.flatMap(item => item.compositionKey ? [item.compositionKey] : []));
  return { introduced: [...right].filter(key => !left.has(key)).length, noLongerRecorded: [...left].filter(key => !right.has(key)).length,
    similar: [...left].filter(key => right.has(key)).length,
    heldBefore: before.proposals.filter(item => !item.compositionKey).length, heldAfter: after.proposals.filter(item => !item.compositionKey).length };
}
