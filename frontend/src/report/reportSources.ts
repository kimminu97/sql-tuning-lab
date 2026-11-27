
import type { PlanOperator, PlanResult, PlanStatement, QueryPlan } from '../api/executionPlanApi';
import type { BottleneckComparison } from '../bottleneckComparison';
import { bottleneckBlocks, bottleneckComparisonBlocks } from './bottleneckReport';
import type { IndexComparison } from '../indexComparison';
import { reportIndexComparison, reportIndexReview } from './indexReport';
import { patternLabels, patternPrerequisites, reasonLabels, summarizeRewrites, type RewriteSummary } from '../rewriteCandidates';
import { objectLabels, reviewGuide, statementLabels, structureLimitations, summarizeStructure, type StructureSummary } from '../procedureStructure';
import type { AnalysisResult } from '../types/analysis';
import { cardinalityHoldLabels, comparePlanDiagnostics, planRuleNames, recordedPlanRules, summarizePlanDiagnostics } from '../planDiagnostics';
import { advancedComparisonRows, advancedPlanSummary, unsigned } from '../advancedPlanEvidence';
import type { MatchRow } from '../components/operatorMatching';
import type { ComparisonRow, operatorMetrics, statementMetrics } from '../components/planComparisonMetrics';
import { compareCounts, countNames as counts, physicalTypes as allowedPhysical, snapshotRuntime, warningKinds as allowedWarnings,
  type ComparisonSnapshot } from '../project/analysisSnapshot';

export type ReportBlock =
  | { kind: 'text'; text: string }
  | { kind: 'table'; caption: string; headers: string[]; rows: string[][] }
  | { kind: 'list'; items: string[] };
export type ReportSource = { facts: ReportBlock[]; review: string[] };
export type ComparisonReport = ReportSource & { scope: object; snapshot: ComparisonSnapshot };
export type OperatorPair = { before: PlanOperator; after: PlanOperator };
export type SqlPlanLinkKind = 'automatic' | 'manual';
export const searchRuleIds: ReadonlySet<string> = new Set(['SQL009', 'SQL010', 'SQL011']);

export const textBlock = (text: string): ReportBlock => ({ kind: 'text', text });
export const tableBlock = (caption: string, headers: string[], rows: string[][]): ReportBlock =>
  ({ kind: 'table', caption, headers, rows });

const missing = '미기록';
export const noData = '자료 없음';
const physicalTypes = new Set<string>(allowedPhysical);
const logicalTypes = new Set<string>([
  ...physicalTypes, 'Inner Join', 'Left Outer Join', 'Right Outer Join', 'Full Outer Join',
  'Left Semi Join', 'Right Semi Join', 'Left Anti Semi Join', 'Right Anti Semi Join', 'Aggregate',
  'Distinct Sort', 'Lazy Spool', 'Eager Spool', 'Gather Streams', 'Repartition Streams', 'Distribute Streams',
]);
const warningKinds = new Set<string>(allowedWarnings);
const runtimeLimits = new Set([
  '양쪽 런타임 정보 없음', '한쪽 런타임 정보 없음', '병렬·분산·교환 또는 단일 직렬 카운터 확인 불가',
  '실행 횟수가 각 1회인 경우에만 차이 표시', '단일 직렬 카운터 확인 불가',
  '물리·논리 연산 유형 또는 실행 모드가 다름', '실제 행 또는 실행 횟수 미기록', '병렬 교환 연산자',
  '직렬 단일 작업자로 확인할 수 없음', '실행 횟수 0', 'Nested Loops 내부 입력 또는 스칼라 하위 쿼리',
  '재바인드 또는 되감기가 있는 실행', '반복 실행의 비교 기준 불명확', '기록된 스캔 종료 횟수가 실행 횟수보다 적음',
  '양수 예상 행 수 미기록', '비교 비율 계산 범위 초과',
  ...Object.values(cardinalityHoldLabels),
]);

function allowed(value: string | null, names: ReadonlySet<string>) {
  return value === null ? missing : names.has(value) ? value : '기타';
}

function safeNumber(value: number | string | null | undefined) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) return value;
  return missing;
}

function displayChange(change?: string) {
  if (change?.startsWith('비교 보류')) {
    return ['비교 보류 · 양쪽 미기록', '비교 보류 · 한쪽 미기록', '비교 보류 · 수집 조건 미확인'].includes(change)
      ? change : '비교 보류';
  }
  return change === undefined ? '—' : safeNumber(change);
}

const ruleNotes = {
  SQL001: ['와일드카드 투영 발견', '필요한 반환 컬럼과 사용처 확인', '이름·순서 변경 시 출력 소비자에 영향', '스키마와 클라이언트 매핑 대조'],
  SQL002: ['조건식에서 컬럼 함수 또는 형변환 발견', '컬럼 형식과 날짜 경계 또는 함수 입력 범위 확인', '형변환·시간대·NULL·경계값에 따라 결과 변경 가능', '경계값과 NULL 결과 및 논리적 읽기 대조'],
  SQL003: ['LIKE 선행 와일드카드 발견', '접두어 검색 요구사항과 인덱스 확인', '검색 방식 변경 시 반환 행 또는 문자 비교 의미 변경 가능', '대표 문자열의 결과와 계획 대조'],
  SQL004: ['NOT IN 서브쿼리 발견', '외부 값과 서브쿼리의 NULL 허용 여부 확인', 'NULL 또는 빈 서브쿼리에서 다른 결과 가능', 'NULL·빈 결과·일치와 불일치 사례 대조'],
  SQL005: ['다수 OR 조건 발견', '컬럼 바인딩, 비교 형식과 콜레이션 확인', '그룹·형변환·NULL 처리 변경 가능', '조건 그룹과 경계 사례의 반환 행 대조'],
  SQL006: ['DISTINCT 발견', '중복 제거 요구사항과 유일성 제약 확인', '중복 및 집계·페이지 결과 변경 가능', '키별 중복과 계획의 중복 제거 연산 대조'],
  SQL007: ['JOIN ON 비교의 컬럼 명시적 형변환 발견', '양쪽 컬럼 자료형·Collation·인덱스 확인', 'NULL이나 변환 오류로 JOIN 결과 변경 가능', 'Predicate·Seek Predicate와 CPU·경과시간·논리적 읽기 대조'],
  SQL008: ['같은 쿼리 블록의 조건식에서 반복된 컬럼 형변환 그룹', '입력 형식과 변환 함수·자료형·style 대조', '식의 재구성에 따른 변환 오류·NULL·결과 변경 가능', '경계값과 실제 실행계획 및 실측값 대조'],
  SQL009: ['검색 비교의 컬럼 NULL 처리 발견', '컬럼·함수 자료형, NULL 대체 의미와 계산 열 확인', '함수별 형식·NULL 허용 여부·평가 방식 및 잘림 차이', 'NULL·대체값 결과와 Predicate·Seek Predicate 대조'],
  SQL010: ['검색 비교의 컬럼 연산식 발견', '숫자 연산·문자열 연결 여부 및 자료형·정밀도 확인', '변환, 정수 나눗셈, 반올림, NULL·오버플로·0 나눗셈 차이', '경계값·오류·반환 결과와 실제 계획 및 실측값 대조'],
  SQL011: ['선택적 파라미터 검색 OR 그룹 발견', '필터 해제값, 선택도와 버전 확인. NULL형은 OPPO 적격성 확인', '분기·형식에 따른 결과 범위 차이와 재컴파일 비용', '변수 상태별 결과·계획과 CPU·경과시간·논리적 읽기 대조'],
} as const;

export function structureReportBlocks(summary: StructureSummary, prefix: string): ReportBlock[] {
  const rows = (values: Record<string, number>, allowed: Readonly<Record<string, string>>) =>
    Object.entries(values).filter(([key]) => Object.hasOwn(allowed, key)).map(([key, count]) => [allowed[key], String(count)]);
  return [
    tableBlock(prefix + '프로시저 구조 요약', ['집계 단위', '개수'], [
      ['Batch', summary.batches], ['프로시저 정의', summary.procedures], ['문장 노드', summary.statementCount],
      ['데이터 문장', summary.dataStatements], ['제어 문장', summary.controlStatements], ['컨테이너', summary.containers],
      ['쿼리 블록', summary.queryBlocks], ['객체', summary.objectCount], ['읽기 참조 위치', summary.readPositions],
      ['쓰기 참조 위치', summary.writePositions], ['쓰기 대상 문장', summary.writeStatements],
      ['반복문', summary.loopCount], ['커서 정의', summary.cursorDefinitions], ['동적 호출', summary.dynamicCalls],
      ['구조 검토 후보', summary.reviewCount], ['보류 표시 문장·객체', summary.holds],
    ].map(([label, count]) => [String(label), String(count)])),
    ...(Object.keys(summary.statements).length ?
      [tableBlock(prefix + '문장 유형별 집계', ['유형', '문장'], rows(summary.statements, statementLabels))] : []),
    ...(Object.keys(summary.objects).length ?
      [tableBlock(prefix + '객체 유형별 집계', ['유형', '객체'], rows(summary.objects, objectLabels))] : []),
    ...(Object.keys(summary.reviews).length ? [tableBlock(prefix + '구조 검토 후보', ['유형', '건수', '검증 방법'],
      Object.entries(summary.reviews).flatMap(([key, count]) =>
        Object.hasOwn(reviewGuide, key) ? [[reviewGuide[key].title, String(count), reviewGuide[key].steps]] : []))] : []),
    { kind: 'list', items: structureLimitations },
  ];
}

export function rewriteReportBlocks(summary: RewriteSummary, prefix = ''): ReportBlock[] {
  const blocks: ReportBlock[] = [
    tableBlock(prefix + '개선 SQL 후보 요약', ['집계 단위', '개수'], [
      ['전체 진단', summary.findings], ['생성 가능 진단', summary.eligibleFindings], ['생성 가능 후보', summary.eligible],
      ['구문·AST 검증 완료', summary.validated], ['메타데이터 확인 필요', summary.metadata], ['구조 개선 가이드', summary.guidance],
      ['생성 보류', summary.held], ['생성 검증 보류', summary.generationHeld],
    ].map(([label, count]) => [String(label), String(count)])),
    textBlock('실제 결과 동등성 미검증 · 성능 미측정. NULL과 날짜·숫자 경계, 오류, 중복을 포함한 결과, 자료형과 정렬을 대조하세요.'),
  ];
  const patterns = Object.entries(summary.patterns).filter(([code]) => Object.hasOwn(patternLabels, code));
  if (patterns.length) blocks.push(tableBlock(prefix + '개선 패턴별 건수', ['패턴', '생성 가능', '구문 검증 완료', '적용 전 확인'],
    patterns.map(([code, count]) => [patternLabels[code], String(count), String(summary.validatedPatterns[code] ?? 0), patternPrerequisites[code]])));
  const reasons = Object.entries(summary.reasons).filter(([code]) => Object.hasOwn(reasonLabels, code));
  if (reasons.length) blocks.push(tableBlock(prefix + '개선 보류 근거', ['근거', '건수'],
    reasons.map(([code, count]) => [reasonLabels[code], String(count)])));
  return blocks;
}

export function reportFromSql(analysis: AnalysisResult | null, statementLinks?: ReadonlyMap<string, SqlPlanLinkKind>, rewriteSummary?: RewriteSummary):
  ReportSource & { guidance?: ReportBlock } {
  if (!analysis?.parseSucceeded) return { facts: [textBlock(noData)], review: [] };
  const facts: string[][] = [];
  const recommendations: string[][] = [];
  const linkRows: string[][] = [];
  const summary = new Map<string, { total: number; conditional: number; automatic: number; manual: number }>();
  for (const finding of analysis.findings) {
    if (!Object.hasOwn(ruleNotes, finding.ruleId)) continue;
    let count = summary.get(finding.ruleId);
    if (!count) {
      count = { total: 0, conditional: 0, automatic: 0, manual: 0 };
      summary.set(finding.ruleId, count);
    }
    count.total++;
    if (finding.improvement?.suggestionType === 'conditional-sql') count.conditional++;
    const link = finding.statementKey && statementLinks?.get(finding.statementKey);
    if (link === 'automatic') count.automatic++;
    if (link === 'manual') count.manual++;
  }
  for (const rule of Object.keys(ruleNotes) as (keyof typeof ruleNotes)[]) {
    const count = summary.get(rule);
    if (!count) continue;
    const [description, preconditions, risks, steps] = ruleNotes[rule];
    const { total, conditional, automatic, manual } = count;
    const guidance = total - conditional;
    const suggestion = [conditional ? '조건부 후보 ' + conditional + '건' : '', guidance ? '검토 가이드 ' + guidance + '건' : '']
      .filter(Boolean).join(' · ');
    facts.push([rule, description, String(total), '미측정']);
    recommendations.push([rule, suggestion, preconditions, risks, steps]);
    if (searchRuleIds.has(rule))
      linkRows.push([rule, String(automatic), String(manual), String(total - automatic - manual)]);
  }
  const structure = analysis.structure;
  const rewrites = rewriteSummary ?? (analysis.rewrites
    ? summarizeRewrites(analysis.findings.length, analysis.rewrites, undefined, structure?.reviews.length) : undefined);
  const structureBlocks = structure ? structureReportBlocks(summarizeStructure(structure), '') : [];
  if (structure) {
    let automatic = 0;
    let manual = 0;
    for (const statement of structure.statements) {
      const link = statement.linkStatementKey && statementLinks?.get(statement.linkStatementKey);
      if (link === 'automatic') automatic++;
      if (link === 'manual') manual++;
    }
    structureBlocks.push(textBlock('구조 문장과 실행계획 연결 · 자동 ' + automatic + '개 · 사용자 확인 ' + manual + '개'));
  }
  return {
    facts: [
      facts.length ? tableBlock('SQL 진단', ['규칙', '기록된 진단', '건수', '도구 실측'], facts)
        : textBlock('정적 분석 완료 · SQL001~011 진단 없음'),
      ...(linkRows.length ? [tableBlock('검색 조건 진단의 실행계획 문장 연결', ['규칙', '자동', '사용자 지정', '미연결'], linkRows)] : []),
      ...structureBlocks,
      ...(rewrites ? rewriteReportBlocks(rewrites) : []),
    ],
    review: [],
    ...(recommendations.length ? { guidance: tableBlock('SQL 개선 검토', ['규칙', '제안 유형', '사전 조건', '의미적 위험', '검증 절차'], recommendations) } : {}),
  };
}

export function reportFromPlan(plan: PlanResult | null): ReportSource {
  if (!plan) return { facts: [textBlock(noData)], review: [] };
  const ops = plan.statements.flatMap(statement => statement.operators);
  const warnings = plan.statements.flatMap(statement => statement.warnings);
  const indexes = plan.statements.reduce((total, statement) => total + statement.missingIndexes.length, 0);
  const queryTimes = plan.statements.flatMap(statement => statement.queryPlans ?? [])
    .filter(query => query.timeStats?.cpuTimeMs != null || query.timeStats?.elapsedTimeMs != null).length;
  const runtime = plan.planInformation.runtimeStatus === 'present' ? '작업자 카운터 기록 있음'
    : plan.planInformation.runtimeStatus === 'absent' ? '작업자 카운터 기록 없음' : '확인 불가';
  const opCounts = counts(ops.map(operator => allowed(operator.physicalOp, physicalTypes)));
  const warningCounts = counts(warnings.map(warning => allowed(warning.kind, warningKinds)));
  const diagnostics = summarizePlanDiagnostics(plan.statements);
  const rules = recordedPlanRules(diagnostics.count);
  const advanced = advancedPlanSummary(plan.statements.flatMap(statement => statement.diagnostics ?? []));
  const scoped = plan.statements.filter(statement => statement.diagnostics?.length).map(statement => {
    const item = summarizePlanDiagnostics([statement]);
    return [statementName(statement), ...rules.map(rule => String(item.count[rule])), item.evidence.join(' · ')];
  });
  const grants = plan.statements.flatMap(statement => (statement.diagnostics ?? []).flatMap(item => {
    if (item.evidenceType !== 'memory-grant' || !item.memoryGrant) return [];
    const values = item.memoryGrant.recordedMetrics;
    return [[statementName(statement) + ' · 계획 ' + safeNumber(statement.queryPlans?.find(query => query.planKey === item.planKey)?.planIndex),
      ...['RequestedMemory', 'GrantedMemory', 'MaxUsedMemory'].map(field => unsigned(values[field]) ?? missing),
      item.memoryGrant.completedRuntimeEvidence ? '실행 완료 근거 있음' : '계산 보류 · 실행 완료 근거 부족']];
  }));
  const indexReview = reportIndexReview(plan);
  return {
    facts: [
      textBlock('파일 분석됨 · 문장 ' + plan.statements.length + '개 · RelOp ' + ops.length + '개 · ' + runtime),
      textBlock('QueryPlan 시간 기록 ' + queryTimes + '건'),
      textBlock('XML 경고 ' + warnings.length + '건 · Missing Index 기록 ' + indexes + '건'),
      ...(opCounts.size ? [tableBlock('물리 연산자', ['유형', '개수'], [...opCounts].map(([name, count]) => [name, String(count)]))] : []),
      ...(warningCounts.size ? [tableBlock('XML 경고', ['유형', '개수'], [...warningCounts].map(([name, count]) => [name, String(count)]))] : []),
      ...(diagnostics.available ? [
        tableBlock('계획 진단 요약', ['규칙', '검토 대상', '건수', '성능 영향'], rules.map(rule =>
          [rule, planRuleNames[rule], String(diagnostics.count[rule]), '미측정'])),
        textBlock('행 수 비교 보류 ' + diagnostics.held + '개' + (diagnostics.held
          ? ' · ' + diagnostics.holds.map(([code, count]) => cardinalityHoldLabels[code] + ' ' + count + '개').join(', ') : '')),
        ...(scoped.length ? [tableBlock('계획 진단이 기록된 문장', ['문장', ...rules, '근거 유형'], scoped)] : []),
      ] : []),
      ...(grants.length ? [tableBlock('메모리 부여 XML 기록', ['범위', '요청 (KB)', '부여 (KB)', '최대 사용 (KB)', '기록 상태'], grants)] : []),
      ...(advanced.keyLookups || advanced.ridLookups ? [textBlock(
        `PLAN005 · Key Lookup ${advanced.keyLookups}건 · RID Lookup ${advanced.ridLookups}건 · 단일 작업자 실행 횟수 기록 ${advanced.recordedLookups}건`)] : []),
      ...(advanced.stats || advanced.statsWarnings ? [textBlock(
        `PLAN006 · 사용 통계 기록 ${advanced.stats}건 · 통계 XML 경고 ${advanced.statsWarnings}건`)] : []),
      ...(advanced.held ? [textBlock(`메모리·Lookup 및 통계의 계산·형식 판단 보류 ${advanced.held}건`)] : []),
      ...bottleneckBlocks(plan.statements),
      ...indexReview.facts,
    ],
    review: [...(indexes ? ['Missing Index 기록의 기존 인덱스와 중복 및 쓰기 비용을 확인하세요.'] : []),
      ...planDiagnosticReview(diagnostics.count), ...indexReview.review],
  };
}

const planRecommendations = {
  PLAN001: 'PLAN001 · 실제 자료형과 Collation, Seek Predicate 및 CPU·IO를 같은 실행 조건에서 대조하세요.',
  PLAN002: 'PLAN002 · 같은 RelOp의 Memory Grant·사용량, 행 수와 tempdb 부하를 확인하세요.',
  PLAN003: 'PLAN003 · 비교 기준과 통계·입력 분포, 파라미터 및 Predicate를 확인하세요.',
  PLAN004: 'PLAN004 · 같은 QueryPlan의 작업 메모리, Spill, 추정·실제 행 수와 동시 실행을 검토하세요.',
  PLAN005: 'PLAN005 · Lookup 실행 횟수 및 RelOp 읽기량, 반환 컬럼과 기존 인덱스를 검토하세요.',
  PLAN006: 'PLAN006 · 계획 기록 시점의 통계·샘플링, 데이터 분포와 추정 행 수를 검토하세요.',
};

function planDiagnosticReview(count: Record<keyof typeof planRecommendations, number>) {
  return recordedPlanRules(count).filter(rule => count[rule] > 0).map(rule => planRecommendations[rule]);
}

function statementName(statement?: PlanStatement) {
  return statement ? '배치 ' + safeNumber(statement.batch) + ' · 문장 ' + safeNumber(statement.statementIndex ?? statement.id)
    : '미선택';
}

export function reportWaitingForStatements(scope: object, before?: PlanStatement, after?: PlanStatement): ComparisonReport {
  return { scope, facts: [textBlock('튜닝 전 ' + statementName(before) + ' / 튜닝 후 ' + statementName(after)),
    textBlock('문장 대응 보류 · 전후 문장을 선택하면 비교를 표시합니다.')],
    review: ['문장 대응과 실행 조건을 확인하세요.'],
    snapshot: { mode: 'pending', operators: [], costs: { before: null, after: null },
      matches: null, runtime: snapshotRuntime(undefined) } };
}

function countDiff(left: string[], right: string[]) {
  return compareCounts(left, right).map(({ name, before, after }) => [name, String(before), String(after), String(after - before)]);
}

const changeHeaders = ['항목', '튜닝 전', '튜닝 후', '차이 · 후−전'];
const metricRows = (rows: ComparisonRow[]) => rows.map(row =>
  [row.label, safeNumber(row.before), safeNumber(row.after), displayChange(row.change)]);

export function reportFromComparison(input: {
  scope: object; before: PlanStatement; after: PlanStatement; manual: boolean;
  beforePlan?: QueryPlan; afterPlan?: QueryPlan;
  metrics: ReturnType<typeof statementMetrics>;
  indexChange: string;
  matches: MatchRow[] | null; confirmed: OperatorPair[];
  selected?: OperatorPair;
  operatorComparison: ReturnType<typeof operatorMetrics> | null;
  structure: ComparisonRow[];
  bottlenecks?: BottleneckComparison;
  indexes?: IndexComparison;
}): ComparisonReport {
  const { scope, before, after, manual, beforePlan, afterPlan, metrics, indexChange, matches, confirmed,
    selected, operatorComparison, structure, bottlenecks, indexes } = input;
  const comparedPhysical = compareCounts(before.operators.map(op => allowed(op.physicalOp, physicalTypes)),
    after.operators.map(op => allowed(op.physicalOp, physicalTypes)));
  const physicalRows = comparedPhysical.map(row => [row.name, String(row.before), String(row.after), String(row.after - row.before)]);
  const logicalRows = countDiff(before.operators.map(op => allowed(op.logicalOp, logicalTypes)),
    after.operators.map(op => allowed(op.logicalOp, logicalTypes)));
  const warningRows = countDiff(before.warnings.map(warning => allowed(warning.kind, warningKinds)),
    after.warnings.map(warning => allowed(warning.kind, warningKinds)));
  const matchCounts = counts(matches?.map(match => match.status) ?? []);
  const diagnostics = comparePlanDiagnostics(before, after);
  const advanced = advancedComparisonRows(before, after, beforePlan, afterPlan, selected, confirmed);
  const snapshot: ComparisonSnapshot = {
    mode: manual ? 'manual' : 'automatic', operators: comparedPhysical,
    costs: { before: before.estimatedCost, after: after.estimatedCost },
    matches: matches === null ? null : { candidates: matchCounts.get('candidate') ?? 0, uncertain: matchCounts.get('uncertain') ?? 0,
      beforeOnly: matchCounts.get('before-only') ?? 0, afterOnly: matchCounts.get('after-only') ?? 0, confirmed: confirmed.length },
    runtime: snapshotRuntime(operatorComparison?.basis),
    ...(diagnostics.left.available && diagnostics.right.available ? { diagnostics: diagnostics.rules.map(row =>
      ({ name: row.rule, before: row.before!, after: row.after! })) } : {}),
  };
  const facts: ReportBlock[] = [
    textBlock('튜닝 전 ' + statementName(before) + ' / 튜닝 후 ' + statementName(after)),
    textBlock(manual ? '사용자 지정 문장 비교' : '텍스트 자동 일치 · 양쪽에 유일한 정확 일치'),
    tableBlock('문장 구조와 추정 비용', changeHeaders, metricRows(metrics.overview
      .filter(row => ['QueryPlan 수', '전체 RelOp 수', '문장 추정 비용', 'XML 경고 수', 'Missing Index 항목 수'].includes(row.label)))),
    textBlock('Missing Index · ' + indexChange),
    ...(bottlenecks ? bottleneckComparisonBlocks(bottlenecks) : []),
    ...(indexes ? reportIndexComparison(indexes) : []),
    ...(physicalRows.length ? [tableBlock('물리 연산자 유형별 변화', changeHeaders, physicalRows)] : []),
    ...(logicalRows.length ? [tableBlock('논리 연산자 유형별 변화', changeHeaders, logicalRows)] : []),
    ...(warningRows.length ? [tableBlock('XML 경고 유형별 변화', changeHeaders, warningRows)] : []),
    ...(diagnostics.left.available || diagnostics.right.available ? [
      tableBlock('전후 계획 진단 기록', ['규칙', '튜닝 전', '튜닝 후', '파일 기록 상태'],
        diagnostics.rules.map(row => [row.rule, safeNumber(row.before), safeNumber(row.after), row.change])),
      ...([['튜닝 전', diagnostics.left], ['튜닝 후', diagnostics.right]] as const).map(([side, item]) =>
        textBlock(side + ' · ' + (item.available ? '런타임 ' + (item.runtime ? '기록 있음' : '기록 없음') +
          ' · 행 수 비교 보류 ' + item.held + '개' + (item.held
            ? ' · ' + item.holds.map(([code, count]) => cardinalityHoldLabels[code] + ' ' + count + '개').join(', ') : '') : '계획 진단 정보 없음'))),
    ] : []),
    textBlock('선택 QueryPlan · 전 ' + safeNumber(beforePlan?.planIndex) + ' / 후 ' + safeNumber(afterPlan?.planIndex)),
    ...(advanced.length ? [tableBlock('메모리·Lookup·통계 전후 기록', changeHeaders,
      advanced.map(row => [row.label, row.before ?? missing, row.after ?? missing, row.change]))] : []),
    textBlock(matches === null ? '구조적 대응 후보 계산 보류 · 비교 가능한 QueryPlan 구조 없음'
      : '구조적 대응 후보 ' + (matchCounts.get('candidate') ?? 0) + '건 · 대응 불확실 ' +
        (matchCounts.get('uncertain') ?? 0) + '건 · 전용 ' + (matchCounts.get('before-only') ?? 0) +
        '건 · 신규 ' + (matchCounts.get('after-only') ?? 0) + '건'),
    textBlock('사용자 확인 대응 ' + confirmed.length + '건'),
  ];
  function operatorLabel(op: PlanOperator) {
    return allowed(op.physicalOp, physicalTypes) + ' · NodeId ' + safeNumber(op.nodeId);
  }
  if (confirmed.length) {
    facts.push(tableBlock('사용자 확인 대응 목록', ['튜닝 전', '튜닝 후'],
      confirmed.map(pair => [operatorLabel(pair.before), operatorLabel(pair.after)])));
  }

  const review = ['추정 비용과 구조 변화는 성능 효과와 별도로 검토하세요.',
    'QueryPlan CPU·경과 시간의 직접 비교는 수집 조건 미확인으로 보류합니다.',
    ...new Set([...planDiagnosticReview(diagnostics.left.count), ...planDiagnosticReview(diagnostics.right.count)])];
  facts.push(tableBlock('Showplan의 QueryPlan 시간 기록 (ms)', changeHeaders, [
    ['CPU 시간', safeNumber(beforePlan?.timeStats?.cpuTimeMs), safeNumber(afterPlan?.timeStats?.cpuTimeMs), '비교 보류'],
    ['경과 시간', safeNumber(beforePlan?.timeStats?.elapsedTimeMs), safeNumber(afterPlan?.timeStats?.elapsedTimeMs), '비교 보류'],
  ]));
  if (selected && operatorComparison) {
    facts.push(textBlock('선택 연산자 · 전 ' + operatorLabel(selected.before) + ' / 후 ' + operatorLabel(selected.after)));
    const approvedLabels = ['접근 개체', '인덱스', 'OutputList', 'Predicate', 'Seek Predicates', 'JOIN 속성', '부모 연산 유형', '자식 연산 유형 순서', '노드 XML 경고'];
    facts.push(tableBlock('선택 연산자 구조 변화', ['항목', '비교 결과'], [
      ['PhysicalOp', allowed(selected.before.physicalOp, physicalTypes) + ' → ' + allowed(selected.after.physicalOp, physicalTypes)],
      ['LogicalOp', allowed(selected.before.logicalOp, logicalTypes) + ' → ' + allowed(selected.after.logicalOp, logicalTypes)],
      ...structure.filter(row => approvedLabels.includes(row.label)).map(row => [row.label, row.change ?? missing]),
    ]));
    facts.push(tableBlock('Showplan의 선택 연산자 기록', changeHeaders, metricRows(operatorComparison.rows
      .filter(row => !['NodeId', 'PhysicalOp', 'LogicalOp'].includes(row.label)))));
    if (operatorComparison.basis) review.push('선택 연산자 런타임 비교 보류 · ' +
      (runtimeLimits.has(operatorComparison.basis) ? operatorComparison.basis : '단일 비교 기준 미충족'));
    else review.push('선택 연산자의 기록값 차이는 기존 카운터 기준을 적용했습니다. 데이터와 실행 조건을 확인하세요.');
  } else {
    facts.push(textBlock('선택 연산자 카운터 비교 · 자료 없음'));
  }
  return { scope, facts, review, snapshot };
}
