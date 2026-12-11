import { correlationMetricLabels, linkStatusLabels } from '../statistics/planStatistics';
import { statValue, measurementSides } from '../statistics/ssmsMeasurements';
import { conditionKeys, conditionLabels, statuses } from '../report/measurements';
import { planRuleIds } from '../planDiagnostics';
import { availabilityLabels, kinds, priorities, progressLabels, sourceLabels,
  type IntegratedAnalysis, type Progress, type ReviewItem, type IntegratedInput } from './integratedAnalysis';
import { tableBlock, textBlock, type ReportBlock } from '../report/reportSources';

type Counts<T extends string> = Record<T, number>;
export const summaryCountKeys = ['sql', 'plan', 'references', 'evidence', 'derived', 'repeated', 'proposals',
  'relationshipsHeld', 'items', 'actions', 'rewrites', 'indexDrafts', 'comparableMetrics'] as const;
export const actionTypes = ['sql', 'rewrite', 'index-review', 'index-draft', 'plan', 'procedure', 'verify'] as const;
export const requirementStates = ['satisfied', 'not-satisfied', 'unknown', 'conflicting-evidence'] as const;
export const coverageLabels = { sql: 'SQL', plan: '단일 실행계획', schema: '오프라인 스키마',
  links: '문장 연결', comparison: '전후 Showplan', ssms: 'SSMS 실측' } as const;
export const coverageStates = {
  ready: '분석 완료', missing: '미입력', partial: '일부 분석', waiting: '분석 대기', invalidated: '변경으로 무효화',
  error: '분석 오류', conflict: '확인된 근거 충돌', unlinked: '연결 미확인', confirmed: '확인된 범위', previous: '이전 스냅샷',
} as const;
export type Coverage = Record<keyof typeof coverageLabels, keyof typeof coverageStates>;
export const integratedCountGroups = {
  counts: summaryCountKeys, kinds: Object.keys(kinds), priorities: Object.keys(priorities), sources: Object.keys(sourceLabels),
  availability: Object.keys(availabilityLabels), progress: Object.keys(progressLabels), actionTypes, requirements: requirementStates,
} as const;
export type IntegratedSummary = {
  policy: 1; counts: Counts<typeof summaryCountKeys[number]>; kinds: Counts<keyof typeof kinds>;
  priorities: Counts<keyof typeof priorities>; sources: Counts<keyof typeof sourceLabels>;
  availability: Counts<keyof typeof availabilityLabels>; progress: Counts<Progress>;
  actionTypes: Counts<typeof actionTypes[number]>; requirements: Counts<typeof requirementStates[number]>;
};
type ProgressIdentity = symbol | null | undefined;
export type ProgressRecord = { status: Progress; basis: readonly ProgressIdentity[] };
export type ProgressMap = ReadonlyMap<string, ProgressRecord>;

const progressIdentities = new WeakMap<object, symbol>();
function progressIdentity(value: object | null | undefined): ProgressIdentity {
  if (value == null) return value;
  const known = progressIdentities.get(value);
  if (known !== undefined) return known;
  const identity = Symbol();
  progressIdentities.set(value, identity);
  return identity;
}

export function progressBasis(model: IntegratedAnalysis, item: ReviewItem): readonly ProgressIdentity[] {
  const { analysis, plan, links, schemaScope, correlation, comparison } = model.input;
  if (item.kind === 'measurement') return [analysis, plan, correlation, comparison?.scope].map(progressIdentity);
  if (item.key.startsWith('sql/')) {
    const usesSchema = item.actions.some(action => action.type === 'rewrite') || item.evidence.some(fact => fact.source === 'schema');
    const link = item.statement && item.related.some(row => row.type !== 'overlap') ? links?.get(item.statement) : undefined;
    return [analysis, usesSchema ? schemaScope : undefined, link?.identity ?? link, link ? plan : undefined].map(progressIdentity);
  }
  if (item.kind === 'procedure') return [progressIdentity(analysis)];
  return [progressIdentity(plan), progressIdentity(item.kind === 'index' ? schemaScope : undefined)];
}
export function progressFor(model: IntegratedAnalysis, item: ReviewItem, progress: ProgressMap): Progress {
  const row = progress.get(item.key);
  if (!row) return 'unreviewed';
  const basis = progressBasis(model, item);
  return row.basis.length === basis.length && row.basis.every((value, i) => value === basis[i]) ? row.status : 'unreviewed';
}
export function retainProgress(model: IntegratedAnalysis, progress: ProgressMap): ProgressMap {
  let retained: Map<string, ProgressRecord> | undefined;
  for (const [key] of progress) {
    const item = model.byKey.get(key);
    if (item && progressFor(model, item, progress) !== 'unreviewed') continue;
    retained ??= new Map(progress);
    retained.delete(key);
  }
  return retained ?? progress;
}
export function coverage(input: IntegratedInput): Coverage {
  const sqlStatements = input.analysis?.statements ?? [];
  const planKeys = new Set(input.links?.size ? input.plan?.statements.map(row => row.statementKey) : []);
  const linked = input.links?.size ? sqlStatements.filter(row => {
    const link = input.links?.get(row.statementKey);
    return link && planKeys.has(link.statement);
  }).length : 0;
  return {
    sql: input.analysis?.parseSucceeded ? 'ready' : input.sqlStatus ?? (input.analysis ? 'error' : 'missing'),
    plan: input.plan ? input.plan.planInformation.runtimeStatus === 'present' ? 'ready' : 'partial' : 'missing',
    schema: !input.schema ? 'missing' : input.schemaScope?.snapshot.objects.some(row => row.state === 'conflict') ||
      [...(input.assessments?.values() ?? [])].some(row => row.requirements.some(requirement => requirement.state === 'conflicting-evidence')) ?
      'conflict' : input.schemaError ? 'error' : input.schemaPending || !input.environment && !!input.plan ? 'partial' : 'ready',
    links: !input.analysis || !input.plan ? 'missing' : linked ?
      linked === sqlStatements.length ? 'confirmed' : 'partial' : 'unlinked',
    comparison: input.comparison?.snapshot.mode === 'pending' || !input.comparison && input.correlation &&
      (input.correlation.plans.before || input.correlation.plans.after) ? 'partial' : input.comparison ? 'ready' : 'missing',
    ssms: input.correlation?.evidence ? Object.values(input.correlation.status).includes('stale') ? 'invalidated' :
      measurementSides.every(side => input.correlation?.status[side] === 'same-run') ? 'confirmed' :
        input.correlation.rows.some(row => !row.held) ? 'ready' : 'partial' : 'missing',
  };
}
const initial = <T extends string>(keys: readonly T[]) => Object.fromEntries(keys.map(key => [key, 0])) as Counts<T>;
export function summarizeIntegrated(model: IntegratedAnalysis, progress: ProgressMap): IntegratedSummary {
  const typeCounts = initial(Object.keys(kinds) as (keyof typeof kinds)[]);
  const groups = initial(Object.keys(priorities) as (keyof typeof priorities)[]);
  const sources = initial(Object.keys(sourceLabels) as (keyof typeof sourceLabels)[]);
  const availability = initial(Object.keys(availabilityLabels) as (keyof typeof availabilityLabels)[]);
  const stages = initial(Object.keys(progressLabels) as Progress[]);
  const types = initial(actionTypes);
  const requirements = initial(requirementStates);
  for (const row of model.items) {
    typeCounts[row.kind]++;
    groups[row.priority]++;
    stages[progressFor(model, row, progress)]++;
    for (const action of row.actions) {
      availability[action.availability]++;
      types[action.type]++;
      if (action.type === 'rewrite' && !action.assessment) requirements.unknown++;
      for (const finding of action.assessment?.requirements ?? []) requirements[finding.state]++;
    }
    for (const fact of row.evidence) {
      const context = fact.origin && 'contextAssessment' in fact.origin ? fact.origin.contextAssessment : undefined;
      if (context && !row.actions.some(action => action.assessment?.pattern === context.pattern))
        for (const finding of context.requirements) requirements[finding.state]++;
    }
  }
  for (const fact of model.evidence.values()) sources[fact.source]++;
  const { relationshipLimit, ...counts } = model.counts;
  const correlation = model.input.correlation;
  const conditionsConfirmed = correlation?.evidence && conditionKeys.every(key => correlation.evidence?.summary.conditions[key] === 'confirmed');
  const comparableMetrics = conditionsConfirmed ?
    correlation.rows.filter(row => !row.held).length + (correlation.readAhead && !correlation.readAhead.held ? 1 : 0) : 0;
  return { policy: 1, counts: { ...counts, relationshipsHeld: relationshipLimit, items: model.items.length, actions: model.actions.size,
    rewrites: types.rewrite, indexDrafts: types['index-draft'], comparableMetrics },
    kinds: typeCounts, priorities: groups, sources, availability, progress: stages, actionTypes: types, requirements };
}

export function integratedSummaryBlocks(summary: IntegratedSummary, historical = false): ReportBlock[] {
  const label = historical ? '이전 종합 분석 집계' : '종합 분석 전체 집계';
  const { counts, requirements, availability } = summary;
  return [
    textBlock(historical ? '이전 스냅샷 · 현재 원문, 실행계획과 스키마를 다시 입력해 분석하세요.' :
      '검토 그룹은 조사 순서를 나타냅니다. 실제 결과 동등성 및 성능 효과는 별도로 검증하세요.'),
    tableBlock(label, ['항목', '건수'], [
      ['원본 SQL 진단', counts.sql], ['원본 PLAN 진단', counts.plan], ['고유 근거', counts.evidence],
      ['근거 참조', counts.references], ['순위가 있는 런타임 근거', counts.derived], ['중복 참조', counts.repeated],
      ['검토 항목', counts.items], ['개선 행동', counts.actions], ['SQL 후보', counts.rewrites], ['Missing Index 제안', counts.proposals],
      [historical ? '이전 관계 한도 기록' : '관계 검사 한도 보류', counts.relationshipsHeld], ['전후 수치 비교 가능 지표', counts.comparableMetrics],
    ].map(([name, count]) => [String(name), String(count)])),
    tableBlock('검토 그룹별 전체 건수', ['검토 그룹', '건수'], countRows(priorities, summary.priorities)),
    tableBlock('개선 행동 상태', ['상태', '건수'], countRows(availabilityLabels, availability)),
    tableBlock('전제조건 확인 기록', ['상태', '건수'], [
      ['충족', requirements.satisfied], ['불충족', requirements['not-satisfied']], ['미확인', requirements.unknown],
      ['충돌', requirements['conflicting-evidence']],
    ].map(([name, count]) => [String(name), String(count)])),
    tableBlock('사용자 검토 진행 상태', ['상태', '건수'], countRows(progressLabels, summary.progress)),
  ];
}
const countRows = <T extends string>(labels: Record<T, string>, counts: Counts<T>) =>
  (Object.keys(labels) as T[]).map(key => [labels[key], String(counts[key])]);

export function integratedReportBlocks(model: IntegratedAnalysis, summary: IntegratedSummary): ReportBlock[] {
  const overview = coverage(model.input);
  const allowed = new Set<string>(['SQL001', 'SQL002', 'SQL003', 'SQL004', 'SQL005', 'SQL006',
    'SQL007', 'SQL008', 'SQL009', 'SQL010', 'SQL011', ...planRuleIds]);
  const first = model.items.slice(0, 12);
  return [
    tableBlock('분석 자료 현황', ['출처', '상태'], (Object.keys(coverageLabels) as (keyof Coverage)[])
      .map(key => [coverageLabels[key], coverageStates[overview[key]]])),
    ...integratedSummaryBlocks(summary),
    ...(model.editPairs.edits ? [tableBlock('개선 SQL 변경 범위 비교', ['판정 단위', '건수'],
      [['편집 범위', model.editPairs.edits], ['가능한 편집 쌍', model.editPairs.total], ['검사 대상 외', model.editPairs.ineligible],
        ['검사 대상', model.editPairs.candidates], ['검사한 쌍', model.editPairs.inspected], ['확인한 겹침', model.editPairs.overlaps],
        ['확인 후 표시 생략', model.editPairs.hidden]].map(([label, value]) => [String(label), String(value)]))] : []),
    tableBlock('주요 검토 항목 · ' + first.length + ' / ' + model.items.length, ['검토', '그룹', '규칙', '개선 행동'], first.map(item =>
      [kinds[item.kind], priorities[item.priority], [...new Set(item.evidence.flatMap(row => row.rule && allowed.has(row.rule) ? ['규칙 ' + row.rule] : []))].join(', '),
        [...new Set(item.actions.map(action => availabilityLabels[action.availability]))].join(' · ')])),
    { kind: 'list', items: [
      '원문 범위와 변경 전제조건을 확인하고 동일 조건의 결과를 중복·NULL·오류·결과 형식까지 대조하세요.',
      '실제 실행계획과 SSMS IO/TIME을 반복 수집하고 CPU·경과시간·읽기량을 지표별로 검토하세요.',
    ] },
    ...outcomeBlocks(model.input),
  ];
}
export function outcomeBlocks(input: IntegratedInput, planDetails = false): ReportBlock[] {
  const correlation = input.correlation;
  const summary = input.comparison?.snapshot;
  const counters = (correlation?.rows ?? []).filter(row => row.before?.n || row.after?.n);
  const ahead = correlation?.readAhead;
  const conditions = correlation?.evidence?.summary.conditions;
  const provisional = !!conditions && conditionKeys.some(key => conditions[key] === 'unconfirmed');
  const format = (value: typeof counters[number]['before']) => value?.n
    ? statValue(value.median) + ' · n=' + value.n + ' · ' + statValue(value.min) + '–' + statValue(value.max) : '미기록';
  return [
    ...(summary ? [
      textBlock('전후 Showplan · ' + (summary.mode === 'manual' ? '사용자 지정 문장' : summary.mode === 'automatic' ? '자동 연결 문장' : '문장 연결 보류') +
        ' · 연산자 실측 비교 ' + (summary.runtime.state === 'recorded' ? '조건 확인' : '보류')),
      ...(summary.diagnostics?.length ? [tableBlock('전후 계획 진단 기록', ['규칙', '전', '후'], summary.diagnostics
        .filter(row => planRuleIds.some(rule => rule === row.name)).map(row => [row.name, String(row.before), String(row.after)]))] : []),
      ...(planDetails ? (input.comparison?.facts ?? []).filter(block => block.kind === 'table' &&
        ['문장 구조와 추정 비용', 'XML 경고 유형별 변화', '메모리·Lookup·통계 전후 기록', '선택 연산자 구조 변화',
          'Showplan의 선택 연산자 기록', 'Showplan의 QueryPlan 시간 기록 (ms)'].includes(block.caption)) : []),
    ] : []),
    ...(correlation && counters.length ? [
      textBlock('전후 실행 확인 · ' + measurementSides.map(side => linkStatusLabels[correlation.status[side]]).join(' / ')),
      tableBlock('종합 전후 SSMS 수치', ['지표', '튜닝 전', '튜닝 후', '변화'], [
        ...counters.map(row => [correlationMetricLabels[row.key], format(row.before), format(row.after),
          row.held ? '보류 · ' + row.held : (provisional ? '수치 차이 참고 · ' : '') + row.rate]),
        ...(ahead && (ahead.before.n || ahead.after.n) ? [['미리 읽기 (페이지)', format(ahead.before), format(ahead.after),
          ahead.held ? '보류 · ' + ahead.held : (provisional ? '수치 차이 참고 · ' : '') + ahead.rate]] : []),
      ]),
      ...(conditions ? [tableBlock('전후 측정 조건', ['조건', '사용자 확인'], conditionKeys.map(key =>
        [conditionLabels[key], statuses[conditions[key]]]))] : []),
      ...correlation.limitations.map(textBlock),
    ] : [textBlock('실제 성능 미측정 · 확인된 SSMS 회차 없음')]),
  ];
}
