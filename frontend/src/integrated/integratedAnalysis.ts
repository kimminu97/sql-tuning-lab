import type { PlanDiagnostic, PlanResult, PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { bottleneckScopes, candidateGuidance, candidateHoldText, metricDefinitions, metricValue, metrics, type Metric } from '../bottleneckAnalysis';
import { analyzeIndexes, indexGuide, type IndexProposal } from '../indexAnalysis';
import { reviewGuide } from '../procedureStructure';
import { patternLabels, patternPrerequisites, reasonLabels, rewriteKey, type RewriteOption, type RewritePreview } from '../rewriteCandidates';
import { requiresBlock, type SchemaAssessment, type SchemaDiagnostic, type SchemaIndexAssessment, type SchemaUse } from '../schema/schemaModels';
import type { AnalysisResult, Finding, SqlRange } from '../types/analysis';
import type { ComparisonReport, SqlPlanLinkKind } from '../report/reportSources';
import type { Correlation } from '../statistics/planStatistics';

export const priorities = {
  prerequisite: '선행 확인', warning: '명시적 경고', runtime: '비교 가능한 실제 수치',
  structure: '정적 및 추정 근거', measurement: '추가 측정 및 검증',
} as const;
export type Priority = keyof typeof priorities;
const priorityOrder = Object.fromEntries(Object.keys(priorities).map((key, index) => [key, index])) as Record<Priority, number>;
export const kinds = {
  predicate: '검색 조건', conversion: '형변환', nulls: 'NULL 및 비교 의미', lookup: '반복 Lookup',
  access: 'Scan / Seek 접근', cardinality: '행 수 추정', memory: '메모리 및 Spill', statistics: '통계',
  index: '인덱스 설계', procedure: '프로시저 구조', other: 'SQL 구조', measurement: '튜닝 검증',
} as const;
export type ReviewKind = keyof typeof kinds;
export const sourceLabels = {
  sql: 'SQL 정적 진단', plan: 'Showplan 진단', runtime: 'RelOp 런타임 기록', estimate: 'Showplan 추정', index: 'Missing Index',
  procedure: '프로시저 구조', schema: '스키마', validation: 'ScriptDom 검증', ssms: 'SSMS 실측', comparison: '전후 계획',
} as const;
export type Source = keyof typeof sourceLabels;
export const availabilityLabels = {
  blocked: '생성 차단', pending: '선행 확인 필요', conditional: '조건부 생성 가능', supported: '확인한 전제조건 충족', guide: '검토 가이드',
} as const;
export type Availability = keyof typeof availabilityLabels;
export const progressLabels = {
  unreviewed: '미검토', reviewing: '검토 중', information: '추가 정보 필요', reviewed: '개선안 검토 완료',
  applied: '사용자 적용 기록', verify: '결과 검증 필요', verified: '사용자 결과 검증 확인', measured: '사용자 성능 측정 기록', held: '보류',
} as const;
export type Progress = keyof typeof progressLabels;
export const relationLabels = {
  'same-statement': '같은 문장에 기록', 'same-query': '같은 QueryPlan에 기록', 'same-operator': '같은 RelOp에 귀속',
  'same-object': '같은 QueryPlan의 대상 개체 기록', 'confirmed-statement': '사용자 확인 문장 연결',
  'overlap': 'SQL 변경 범위 중복', 'recheck-plan': '변경 후 계획 재분석 권장', 'alternative': '검토 대안',
} as const;
type Relation = keyof typeof relationLabels;
export type Navigation = { kind: 'sql'; range: SqlRange } | { kind: 'structure'; key: string } |
  { kind: 'plan'; statement: string; plan?: string; operator?: string; proposal?: string } |
  { kind: 'schema'; index: number; column?: string } | { kind: 'ssms' | 'comparison' };
export type Evidence = {
  key: string; source: Source; views: readonly string[]; scope: 'statement' | 'query' | 'operator' | 'procedure' | 'session';
  statement?: string; plan?: string; operator?: string; rule?: string; description: string;
  metric?: Metric; unit?: string; value?: string; rank?: number; limitation?: string; navigation?: Navigation;
  origin?: Finding | PlanDiagnostic | SchemaDiagnostic;
};
export type Action = {
  key: string; type: 'sql' | 'rewrite' | 'index-review' | 'index-draft' | 'plan' | 'procedure' | 'verify';
  availability: Availability; steps: readonly string[]; limit: string;
  option?: RewriteOption; assessment?: SchemaAssessment; proposal?: IndexProposal;
  validation?: RewritePreview['validation']; reasons?: readonly string[];
};
export type ReviewItem = {
  key: string; kind: ReviewKind; priority: Priority; statement?: string; plan?: string; ordinal: number;
  evidence: Evidence[]; actions: Action[]; related: { type: Relation; target: string; count?: number;
    edits?: readonly [RewriteOption, RewriteOption] }[];
};
export type IntegratedLink = { statement: string; kind: SqlPlanLinkKind; identity?: object };
export type IntegratedInput = {
  analysis: AnalysisResult | null; plan: PlanResult | null;
  links?: ReadonlyMap<string, IntegratedLink>;
  assessments?: ReadonlyMap<string, SchemaAssessment>; schemaDiagnostics?: ReadonlyMap<number, SchemaDiagnostic>;
  validations?: ReadonlyMap<string, RewritePreview['validation']>;
  schema?: boolean; schemaScope?: SchemaUse | null; indexAssessments?: ReadonlyMap<string, SchemaIndexAssessment>;
  schemaPending?: boolean; schemaError?: boolean; environment?: boolean; sqlStatus?: 'waiting' | 'invalidated' | 'partial' | 'error';
  comparison?: ComparisonReport | null; correlation?: Correlation; historical?: boolean;
};
export const verifyResult = [
  '동일 데이터·파라미터에서 행 수와 중복을 포함한 전체 결과, 자료형과 필요한 정렬을 비교하세요.',
  'NULL, 경계값, 오류와 부작용을 확인하고 실제 실행계획과 STATISTICS IO/TIME을 같은 조건에서 반복 비교하세요.',
] as const;
const procedureSteps = [
  '문장 순서·분기, 임시 객체 수명과 다음 문장의 읽기·쓰기 의존 관계를 확인하세요.',
  '트랜잭션, 오류 처리, 중복과 NULL, 결과 집합과 부작용을 비교하세요.', ...verifyResult,
];
const sqlKinds: Record<string, ReviewKind> = { SQL002: 'predicate', SQL003: 'predicate', SQL004: 'nulls', SQL005: 'predicate',
  SQL007: 'conversion', SQL008: 'conversion', SQL009: 'nulls', SQL010: 'predicate', SQL011: 'predicate' };
const planKinds: Record<string, ReviewKind> = { PLAN001: 'conversion', PLAN002: 'memory', PLAN003: 'cardinality',
  PLAN004: 'memory', PLAN005: 'lookup', PLAN006: 'statistics' };
const validKinds = (item: PlanDiagnostic) => planKinds[item.ruleId] ?? 'access';
const safeNumber = (value: string | number | undefined) =>
  value !== undefined && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(value)) ? String(value) : undefined;

export function hasExplicitWarning(row: PlanDiagnostic) {
  return row.evidenceType === 'xml-warning' || !!row.memoryGrant?.warningKind || !!row.statistics?.warningKind;
}

type RewriteEdit = { item: ReviewItem; option: RewriteOption; start: number; end: number };
export const editComparisonLimit = 32;

function editRelationships(edits: RewriteEdit[]) {
  edits.sort((a, b) => a.start - b.start);
  const ending = [...edits].sort((a, b) => a.end - b.end);
  let expired = 0;
  let candidates = 0;
  let inspected = 0;
  const active = new Set<RewriteEdit>();
  for (const current of edits) {
    while (expired < ending.length && ending[expired].end <= current.start) active.delete(ending[expired++]);
    candidates += active.size;
    let checked = 0;
    for (const previous of active) {
      if (checked === editComparisonLimit) break;
      current.item.related.push({ type: 'overlap', target: previous.item.key, edits: [current.option, previous.option] });
      if (current.item !== previous.item)
        previous.item.related.push({ type: 'overlap', target: current.item.key, edits: [previous.option, current.option] });
      checked++;
    }
    inspected += checked;
    active.add(current);
  }
  const total = edits.length * (edits.length - 1) / 2;
  return { edits: edits.length, total, candidates, ineligible: total - candidates, inspected,
    overlaps: inspected, skipped: candidates - inspected, hidden: 0 };
}

export function integrateTuning(input: IntegratedInput, profile?: (phase: string, milliseconds: number) => void) {
  let started = profile ? performance.now() : 0;
  function mark(phase: string) {
    if (!profile) return;
    const now = performance.now();
    profile(phase, now - started);
    started = now;
  }
  const items: ReviewItem[] = [];
  const byKey = new Map<string, ReviewItem>();
  const byPlanStatement = new Map<string, { plan: PlanStatement; itemsByKind: Map<ReviewKind, ReviewItem[]> }>();
  const indexItems = new Map<string, ReviewItem>();
  const evidence = new Map<string, Evidence>();
  const actions = new Map<string, Action>();
  let references = 0;
  function add(key: string, kind: ReviewKind, priority: Priority, statement?: string, plan?: string) {
    const item: ReviewItem = { key, kind, priority, statement, plan, ordinal: items.length, evidence: [], actions: [], related: [] };
    items.push(item);
    byKey.set(key, item);
    return item;
  }
  function refer(item: ReviewItem, fact: Evidence) {
    const previous = evidence.get(fact.key);
    references += previous ? 1 : fact.views.length;
    const known = previous ?? fact;
    if (!previous) evidence.set(fact.key, fact);
    if (!previous || !item.evidence.includes(known)) item.evidence.push(known);
  }
  function act(item: ReviewItem, action: Omit<Action, 'key'>) {
    const row = { ...action, key: item.key + '/action/' + item.actions.length };
    item.actions.push(row);
    actions.set(row.key, row);
    return row;
  }
  function related(item: ReviewItem, other: ReviewItem, type: Relation, count?: number) {
    if (item === other) return;
    item.related.push({ type, target: other.key, count });
  }

  const indexModel = input.plan && analyzeIndexes(input.plan.statements, input.plan.planInformation.build);
  const indexesByScope = new Map<string, ReviewItem[]>();
  const operatorScope = (statement: number, plan: string, key: string) => JSON.stringify([statement, plan, key]);
  const access = new Map(indexModel?.access.map(row => [operatorScope(row.statement.id, row.plan.planKey, row.op.operatorKey!), row]));
  const schemaObjects = new Map<string, number>();
  input.schemaScope?.snapshot.objects.forEach((object, index) => {
    const key = JSON.stringify([object.database, object.schema, object.name]);
    schemaObjects.set(key, schemaObjects.has(key) ? -1 : index);
  });
  function planNavigation(statement: PlanStatement, query?: QueryPlan, operator?: string, proposal?: string): Navigation | undefined {
    return statement.statementKey ? { kind: 'plan', statement: statement.statementKey, plan: query?.planKey, operator, proposal } : undefined;
  }
  for (const proposal of indexModel?.proposals ?? []) {
    const key = 'index/' + proposal.key;
    const statement = proposal.statement.statementKey;
    const query = proposal.plan?.planKey;
    const assessment = input.indexAssessments?.get(proposal.key);
    const waitingEnvironment = assessment?.holdReason === 'schema-environment';
    const blocked = !!proposal.hold || assessment?.state === 'conflict' || !!assessment?.holdReason && !waitingEnvironment;
    const pending = waitingEnvironment || !!input.schema && assessment?.state !== 'bound';
    const item = add(key, 'index', blocked || pending ? 'prerequisite' : 'structure', statement, query);
    indexItems.set(proposal.key, item);
    if (statement) {
      const inStatement = indexesByScope.get(statement) ?? [];
      if (!indexesByScope.has(statement)) indexesByScope.set(statement, inStatement);
      inStatement.push(item);
    }
    refer(item, { key, source: 'index', views: ['인덱스 설계'], scope: query ? 'query' : 'statement', statement, plan: query,
      description: 'Showplan의 Missing Index 제안', navigation: planNavigation(proposal.statement, proposal.plan, undefined, proposal.key),
      value: safeNumber(proposal.group?.impact ?? undefined), unit: '% · 컴파일 추정치',
      limitation: '기존 인덱스, 필터, 쓰기·저장 비용과 실제 효과는 별도로 확인하세요.' });
    act(item, { type: 'index-review', availability: 'guide', steps: indexGuide,
      limit: '기존 인덱스 활용이나 INCLUDE 확장을 먼저 검토할 수 있습니다.', proposal });
    if (assessment) refer(item, { key: key + '/catalog', source: 'schema', views: ['기존 인덱스 비교'], scope: query ? 'query' : 'statement',
      statement, plan: query, description: assessment.state === 'bound' ? '확인된 환경의 인덱스 구성' :
        assessment.state === 'conflict' ? '환경 또는 정의 충돌' : '대상 환경 또는 객체 미확인',
      limitation: assessment.holdReason ?? undefined });
    act(item, { type: 'index-draft', availability: blocked ? 'blocked' : pending ? 'pending' : 'conditional',
      steps: indexGuide, limit: '대상 환경과 컬럼 구성을 기존 생성 경로에서 재검증합니다.', proposal, reasons: proposal.hold ? [proposal.hold] : undefined });
    item.related.push({ type: 'alternative', target: item.key });
  }
  for (const relation of indexModel?.relationships ?? []) {
    const left = indexItems.get(relation.left.key), right = indexItems.get(relation.right.key);
    if (left && right && left.plan && left.plan === right.plan && left.statement === right.statement) related(left, right, 'alternative');
  }

  mark('index-and-scope');
  let planFindings = 0;
  for (const statement of input.plan?.statements ?? []) {
    const statementKey = statement.statementKey;
    const registered = { plan: statement, itemsByKind: new Map<ReviewKind, ReviewItem[]>() };
    if (statementKey) byPlanStatement.set(statementKey, registered);
    function register(item: ReviewItem) {
      const family = registered.itemsByKind.get(item.kind) ?? [];
      if (!registered.itemsByKind.has(item.kind)) registered.itemsByKind.set(item.kind, family);
      family.push(item);
    }
    const statementOrdinal = statement.id;
    const normalized = new Set<string>();
    const diagnosticKey = (row: PlanDiagnostic) =>
      JSON.stringify([statementOrdinal, row.statementKey, row.planKey, row.operatorKey, row.diagnosticId]);
    for (const review of bottleneckScopes(statement)) {
      const query = review.plan;
      const ranks = new Map<string, Pick<Evidence, 'metric' | 'unit' | 'value' | 'rank'>[]>();
      for (const metric of Object.keys(metricDefinitions) as Metric[]) {
        for (const row of review.rankings[metric].rows) {
          const values = ranks.get(row.candidate.key) ?? [];
          if (!ranks.has(row.candidate.key)) ranks.set(row.candidate.key, values);
          values.push({ metric, rank: row.rank, unit: metricDefinitions[metric].unit, value: metricValue(row.value) });
        }
      }
      for (const candidate of review.candidates) {
        const op = candidate.op;
        const accessRow = op?.operatorKey && query ? access.get(operatorScope(statement.id, query.planKey, op.operatorKey)) : undefined;
        const scope: Evidence['scope'] = op ? 'operator' : query ? 'query' : 'statement';
        const navigation = planNavigation(statement, query, op?.operatorKey);
        const base = 'plan/' + statementOrdinal + '/' + (query?.planKey ?? '-') + '/' + candidate.key;
        const categories = new Set(candidate.diagnostics.map(validKinds));
        const preferred: ReviewKind = accessRow?.kind === 'lookup' ? 'lookup' : accessRow ? 'access' : categories.values().next().value ?? 'access';
        if (op) categories.add(preferred);
        for (const kind of categories) {
          const diagnoses = candidate.diagnostics.filter(row => validKinds(row) === kind);
          const priority = diagnoses.some(hasExplicitWarning) ? 'warning' : candidate.group === 'runtime' ? 'runtime' :
            candidate.group === 'held' ? 'measurement' : 'structure';
          const item = add(base + '/' + kind, kind, priority, statementKey, query?.planKey);
          register(item);
          for (const row of diagnoses) {
            const key = diagnosticKey(row);
            const fact = { key: 'diagnostic/' + key, source: 'plan' as const, scope,
              views: ['계획 진단', '병목 후보'], statement: statementKey, plan: query?.planKey, operator: op?.operatorKey,
              rule: row.ruleId, description: row.description, navigation, origin: row, limitation: row.limitations[0] };
            refer(item, fact);
            normalized.add(key);
          }
          if (op) {
            const ranked = ranks.get(candidate.key) ?? [];
            const rows = metrics.flatMap(metric => {
              const observation = candidate.observations?.[metric];
              const value = observation?.value === undefined ? undefined : metricValue(observation.value);
              const recorded = value ?? (metric === 'executions' ? safeNumber(op.actualExecutions ?? undefined) : undefined);
              return recorded === undefined ? [] : [{ metric, unit: metricDefinitions[metric].unit, value: recorded,
                rank: ranked.find(row => row.metric === metric)?.rank }];
            });
            const views = ['병목 후보', ...(accessRow ? ['인덱스 접근'] : []), ...(candidate.diagnostics.some(row => row.ruleId === 'PLAN005') ? ['PLAN005'] : [])];
            for (const metric of rows) {
              if (metric.value === undefined) continue;
              const fact = { key: base + '/metric/' + metric.metric, source: metric.metric === 'estimate' ? 'estimate' as const : 'runtime' as const,
                scope, views, statement: statementKey, plan: query?.planKey, operator: op.operatorKey, ...metric,
                navigation, description: op.category, limitation: metric.rank === undefined ? candidateHoldText(candidate, metric.metric) ?? '이 지표의 검토 순위 범위 밖' : undefined };
              refer(item, fact);
            }
            for (const [name, value, unit] of [['반환 행', op.actualRows, '행'], ['읽은 행', op.actualRowsRead, '행'],
              ['스캔 종료 횟수', op.actualEndOfScans, '회']] as const) {
              const recorded = safeNumber(value ?? undefined);
              if (recorded !== undefined) refer(item, { key: base + '/' + name, source: 'runtime', views: ['Showplan 작업자 집계'],
                scope, statement: statementKey, plan: query?.planKey, operator: op.operatorKey, description: name,
                value: recorded, unit, navigation });
            }
            for (const [workerIndex, worker] of (op.workerCounters ?? []).entries()) {
              const value = safeNumber(worker.actualScans ?? undefined);
              if (value !== undefined) refer(item, { key: base + '/scans/' + workerIndex, source: 'runtime',
                views: ['Showplan 작업자 원본'], scope, statement: statementKey, plan: query?.planKey,
                operator: op.operatorKey, description: '작업자 스캔 횟수 · 기록 ' + (workerIndex + 1),
                value, unit: '회', navigation, limitation: '작업자별 원본 값입니다. 실행 또는 종료 횟수와 별도로 기록합니다.' });
            }
            if (accessRow?.evidence?.output && preferred === kind) refer(item, {
              key: base + '/output', source: 'index', views: ['인덱스 접근'], scope, statement: statementKey,
              plan: query?.planKey, operator: op.operatorKey, description: 'OutputList의 같은 개체 컬럼',
              value: String(accessRow.evidence.output.local), unit: '개', navigation,
              limitation: '조회 컬럼의 의미와 필요한 INCLUDE는 개별 인덱스 근거에서 확인하세요.',
            });
            if (!item.evidence.length) refer(item, { key: base + '/structure', source: 'estimate', views, scope, statement: statementKey,
              plan: query?.planKey, operator: op.operatorKey, navigation, description: op.category, limitation: '비교 가능한 런타임 기록 없음' });
            if (kind === preferred && accessRow?.related.length) {
              const first = indexItems.get(accessRow.related[0].key);
              if (first) related(item, first, 'same-object', accessRow.related.length);
            }
          }
          act(item, { type: 'plan', availability: 'guide', steps: candidateGuidance(candidate),
            limit: '경고와 지표는 각각의 범위에 기록된 관측입니다. 병목 원인은 후속 검증이 필요합니다.' });
        }
      }
    }
    for (const row of statement.diagnostics ?? []) {
      planFindings++;
      const key = diagnosticKey(row);
      if (normalized.has(key)) continue;
      normalized.add(key);
      const kind = validKinds(row);
      const query = row.planKey ? statement.queryPlans?.find(item => item.planKey === row.planKey) : undefined;
      const operator = query && row.operatorKey && query.operatorKeys.includes(row.operatorKey) &&
        statement.operators.some(op => op.operatorKey === row.operatorKey && op.planKey === query.planKey) ? row.operatorKey : undefined;
      const owned = !!statementKey && row.statementKey === statementKey && (!row.planKey || !!query) && (!row.operatorKey || !!operator);
      const scope = owned ? operator ? 'operator' : query ? 'query' : 'statement' : 'session';
      const item = add('plan/diagnostic/' + key, kind, owned && hasExplicitWarning(row) ? 'warning' : 'measurement',
        owned ? statementKey : undefined, owned ? query?.planKey : undefined);
      if (owned) register(item);
      refer(item, { key: 'diagnostic/' + key, source: 'plan', views: ['계획 진단'],
        scope, statement: item.statement, plan: item.plan, operator: owned ? operator : undefined,
        rule: row.ruleId, description: row.description, limitation: owned ? row.limitations[0] : '소속 실행계획 범위를 확인할 수 없습니다.', origin: row,
        navigation: owned ? planNavigation(statement, query, operator) : undefined });
      act(item, { type: 'plan', availability: 'guide', steps: row.verificationSteps, limit: '원본 범위를 확인하세요.' });
    }
  }

  mark('plan-normalization-and-grouping');
  const rewrites = new Map<number, RewriteOption[]>();
  const rewriteEdits: RewriteEdit[] = [];
  for (const option of input.analysis?.rewrites ?? []) {
    const existing = rewrites.get(option.findingIndex) ?? [];
    if (!rewrites.has(option.findingIndex)) rewrites.set(option.findingIndex, existing);
    existing.push(option);
  }
  const statements = new Set(input.analysis?.statements?.map(row => row.statementKey));
  (input.analysis?.findings ?? []).forEach((finding, i) => {
    const kind = sqlKinds[finding.ruleId] ?? 'other';
    const statement = finding.statementKey ?? undefined;
    const options = rewrites.get(i) ?? [];
    const assessments = options.map(option => input.assessments?.get(rewriteKey(option)));
    const diagnostic = input.schemaDiagnostics?.get(i);
    const blocked = assessments.some(requiresBlock) || requiresBlock(diagnostic?.contextAssessment ?? undefined);
    const item = add('sql/' + i, kind, blocked ? 'prerequisite' : 'structure', statement);
    refer(item, { key: item.key, source: 'sql', views: ['SQL 분석 결과'], scope: 'statement', statement,
      rule: finding.ruleId, description: finding.title, origin: finding, navigation: { kind: 'sql', range: finding } });
    if (diagnostic) {
      const binding = diagnostic.evidence.find(row => row.state === 'bound' && row.object && row.scope !== 'local-temp' &&
        (schemaObjects.get(JSON.stringify([row.database ?? null, row.schema ?? null, row.object])) ?? -1) >= 0);
      const index = binding ? schemaObjects.get(JSON.stringify([binding.database ?? null, binding.schema ?? null, binding.object])) : undefined;
      refer(item, { key: item.key + '/schema', source: 'schema', views: ['스키마 근거'], scope: 'statement', statement,
        description: '컬럼 자료형·NULL·바인딩 기록', origin: diagnostic,
        navigation: index === undefined ? undefined : { kind: 'schema', index, column: binding?.column ?? undefined } });
    }
    act(item, { type: 'sql', availability: 'guide', steps: finding.improvement?.verificationSteps ?? [finding.verification],
      limit: finding.suggestion, reasons: options.filter(option => option.state !== 'eligible' && option.reason)
        .map(option => reasonLabels[option.reason!] ?? '기존 후보의 보류 조건을 확인하세요.') });
    options.forEach((option, j) => {
      if (option.state !== 'eligible' || !option.range) return;
      const assessment = assessments[j];
      const validation = input.validations?.get(rewriteKey(option));
      act(item, { type: 'rewrite', availability: requiresBlock(assessment) ? 'blocked' : input.schemaPending ? 'pending' :
        assessment?.requirements.length && assessment.requirements.every(row => row.state === 'satisfied') ? 'supported' : 'conditional',
        steps: [patternPrerequisites[option.pattern], ...verifyResult], limit: '결과 동등성과 실제 성능은 사용자가 별도로 확인합니다.',
        option, assessment, validation, reasons: option.reason ? [reasonLabels[option.reason]] : undefined });
      if (validation) refer(item, { key: item.key + '/validation/' + rewriteKey(option), source: 'validation', views: ['개선 SQL 검증'],
        scope: 'statement', statement, description: validation === 'passed' ? '구문·AST 검증 통과' : '구문 검증 보류 또는 실패' });
      const { sourceStart, sourceLength } = option.range;
      if (Number.isSafeInteger(sourceStart) && sourceStart >= 0 && Number.isSafeInteger(sourceLength) && sourceLength > 0 &&
        Number.isSafeInteger(sourceStart + sourceLength))
        rewriteEdits.push({ item, option, start: sourceStart, end: sourceStart + sourceLength });
    });
    const link = statement && statements.has(statement) ? input.links?.get(statement) : undefined;
    const plan = link && byPlanStatement.get(link.statement);
    if (!link || !plan) return;
    const relevant = (kind === 'predicate' || kind === 'nulls')
      ? [plan.itemsByKind.get('access')?.[0], plan.itemsByKind.get('cardinality')?.[0]].filter(x => x !== undefined)
      : plan.itemsByKind.get(kind)?.slice(0, 2) ?? [];
    for (const row of relevant) related(item, row, link.kind === 'manual' ? 'confirmed-statement' : 'same-statement');
    const suggestions = indexesByScope.get(link.statement);
    if (item.actions.some(action => action.type === 'rewrite') && suggestions?.length)
      related(item, suggestions[0], 'recheck-plan', suggestions.length);
  });

  mark('sql-schema-and-actions');
  const editPairs = editRelationships(rewriteEdits);
  mark('range-relationships');
  const structure = input.analysis?.structure;
  const structureStatements = new Map(structure?.statements.map(row => [row.key, row]));
  for (const [i, review] of (structure?.reviews ?? []).entries()) {
    const first = structureStatements.get(review.statementKeys[0]);
    const item = add('procedure/' + i, 'procedure', 'structure', first?.linkStatementKey ?? undefined);
    refer(item, { key: item.key, source: 'procedure', views: ['프로시저 구조'], scope: 'procedure',
      statement: item.statement, description: reviewGuide[review.kind]?.title ?? '구조 검토',
      value: String(review.evidenceCount), unit: '구조 근거', navigation: first ? { kind: 'structure', key: first.key } : undefined });
    act(item, { type: 'procedure', availability: 'guide', steps: [reviewGuide[review.kind]?.steps ?? '문장별 읽기·쓰기 범위를 확인하세요.', ...procedureSteps],
      limit: reviewGuide[review.kind]?.risk ?? '정적 문장 순서와 실제 실행 경로를 함께 확인하세요.' });
  }
  if (input.analysis || input.plan || input.comparison || input.correlation?.evidence) {
    const item = add('measurement', 'measurement', 'measurement');
    if (input.comparison) refer(item, { key: 'comparison', source: 'comparison', views: ['전후 계획 비교'], scope: 'session',
      description: '전후 계획의 선택 범위', navigation: { kind: 'comparison' } });
    if (input.correlation?.evidence) refer(item, { key: 'ssms', source: 'ssms', views: ['SSMS 실측'], scope: 'session',
      description: '회차별 확인된 측정 범위', navigation: { kind: 'ssms' } });
    act(item, { type: 'verify', availability: 'guide', steps: verifyResult,
      limit: '측정과 변경 내역을 사용자 확인으로 기록하고 지표별로 검토하세요.' });
  }
  items.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.ordinal - b.ordinal);
  mark('procedure-outcome-and-priority');
  return { items, byKey, evidence, actions, counts: {
    sql: input.analysis?.findings.length ?? 0, plan: planFindings, references, evidence: evidence.size,
    derived: [...evidence.values()].filter(row => row.source === 'runtime' && row.rank !== undefined).length,
    repeated: references - evidence.size, proposals: indexModel?.proposals.length ?? 0, relationshipLimit: editPairs.skipped,
  }, editPairs, input };
}
export type IntegratedAnalysis = ReturnType<typeof integrateTuning>;
