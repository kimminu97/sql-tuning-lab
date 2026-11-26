import { correlationMetricLabels, linkStatusLabels, planKindLabels, type Correlation, type PlanEvidence } from '../statistics/planStatistics';
import { measurementSides, sideLabels, statValue, type MetricSummary } from '../statistics/ssmsMeasurements';
import { planRuleIds } from '../planDiagnostics';
import { tableBlock, textBlock } from './reportSources';

const planValue = (value: number | string | null | undefined) => value == null ? '미기록' : String(value);
const sample = (value: MetricSummary | undefined) => value?.n
  ? statValue(value.median) + ' · n=' + value.n + ' · 최소 ' + statValue(value.min) + ' · 최대 ' + statValue(value.max) +
      ' · 범위 ' + statValue(value.max! - value.min!)
  : '미기록 · n=0';

export function planPosition(plan: PlanEvidence | null) {
  return plan ? '배치 ' + plan.batch + ' · 문장 ' + plan.statement + ' · QueryPlan ' + (plan.plan ?? '미선택') : '계획 없음';
}

export function correlationBlocks(model: Correlation) {
  const sides = measurementSides;
  const { before, after } = model.plans;
  const delta = (a: number | null | undefined, b: number | null | undefined) =>
    a == null || b == null ? '보류' : String(Number((b - a).toPrecision(10)));
  const planRow = (label: string, read: (plan: PlanEvidence) => number | string | null | undefined, compare = false) => {
    const a = before ? read(before) : null;
    const b = after ? read(after) : null;
    return [label, planValue(a), planValue(b), compare ? delta(typeof a === 'number' ? a : null, typeof b === 'number' ? b : null) : '—'];
  };
  return [
    tableBlock('연결 상태 · 사용자 확인', ['구간', '현재 Showplan', '선택 회차', '관계와 근거'], sides.map(side => {
      const link = model.links[side];
      const status = model.status[side];
      const active = status === 'related' || status === 'same-run';
      const runs = model.evidence?.runs[side] ?? [];
      const runLabels = runs.map(run => run.id + '회차' + (run.timeLine === null ? '' : ' · TIME ' + run.timeLine + '행') +
        ' · IO ' + run.ioLines.length + '건');
      const basis = link && active ? [
        planKindLabels[link.evidence.kind],
        ...(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(link.evidence.capturedAt) ? ['수집 시각 ' + link.evidence.capturedAt] : []),
        ...(link.evidence.includeOperator ? ['검토 NodeId ' + planValue(link.plan.operator?.nodeId)] : []),
      ] : [];
      return [sideLabels[side], planPosition(model.plans[side]), runLabels.join(' / ') || '회차 없음',
        [linkStatusLabels[status], ...basis].join(' · ')];
    })),
    ...(model.evidence ? [
      tableBlock('회차 현황', ['구간', '전체', '확인', '제외'], sides.map(side => {
        const runs = model.evidence!.summary.sides[side].runs;
        return [sideLabels[side], String(runs.length), String(runs.filter(run => run.state === 'chosen').length),
          String(runs.filter(run => run.state === 'excluded').length)];
      })),
      tableBlock('SSMS 실측 중앙값과 변동 범위', ['지표', '출처', '튜닝 전', '튜닝 후', '차이 · 후−전', '감소율'],
        model.rows.filter(row => !row.key.startsWith('lob') || row.before?.n || row.after?.n).map(row => [
          correlationMetricLabels[row.key], row.key === 'elapsed' || row.key === 'cpu' ? 'STATISTICS TIME' : 'STATISTICS IO',
          sample(row.before), sample(row.after), row.held ? '보류 · ' + row.held : statValue(row.delta), row.rate,
        ])),
    ] : [textBlock('확인된 SSMS 측정값 없음')]),
    ...((before || after) ? [
      tableBlock('Showplan XML · 구조와 원본 런타임 기록', ['항목과 범위', '튜닝 전', '튜닝 후', '차이 · 후−전'], [
        planRow('문장 RelOp 수', plan => plan.relOps, true),
        planRow('문장 추정 비용', plan => plan.estimatedCost, true),
        planRow('문장 XML 경고 수', plan => plan.warnings, true),
        planRow('문장 Missing Index 항목 수', plan => plan.indexes, true),
        ...((before?.structure ?? after?.structure ?? []).flatMap(({ label }, index) => {
          const a = before?.planKey ? before.structure[index].count : null;
          const b = after?.planKey ? after.structure[index].count : null;
          return a || b ? [[label + ' · 선택 QueryPlan', planValue(a), planValue(b), delta(a, b)]] : [];
        })),
        planRow('선택 QueryPlan 런타임 기록', plan => plan.planKey ? plan.runtime ? '기록 있음' : '기록 없음' : null),
        planRow('QueryTimeStats CPU (ms)', plan => plan.cpu),
        planRow('QueryTimeStats 경과시간 (ms)', plan => plan.elapsed),
        ...((before?.operator || after?.operator) ? [
          planRow('검토 연산자 NodeId', plan => plan.operator?.nodeId),
          planRow('검토 연산자 추정 행/회', plan => plan.operator?.estimateRows),
          planRow('검토 연산자 실제 행 카운터', plan => plan.operator?.actualRows),
          planRow('검토 연산자 실행 횟수 카운터', plan => plan.operator?.executions),
          planRow('검토 연산자 작업자 기록 수', plan => plan.operator?.workers),
        ] : []),
      ]),
      ...((before?.diagnosticCounts || after?.diagnosticCounts) ? [
        tableBlock('Showplan XML · 선택 QueryPlan의 진단 기록', ['규칙', '튜닝 전', '튜닝 후'],
          planRuleIds.map(rule => [rule, planValue(before?.diagnosticCounts?.[rule]), planValue(after?.diagnosticCounts?.[rule])])),
        textBlock('계획 진단의 성능 영향은 미측정입니다. SSMS 값은 사용자가 선택한 실행 기록입니다.'),
      ] : []),
      ...([before, after].some(item => item?.advanced && (item.advanced.grants || item.advanced.keyLookups ||
        item.advanced.ridLookups || item.advanced.stats || item.advanced.statsWarnings)) ? [
        tableBlock('선택 QueryPlan 메모리·Lookup·통계 XML 기록', ['항목', '튜닝 전', '튜닝 후'],
          ([['grantedKb', '부여 메모리 (KB)'], ['maxUsedKb', '최대 사용 메모리 (KB)'], ['keyLookups', 'Key Lookup'],
            ['ridLookups', 'RID Lookup'], ['recordedLookups', '실행 횟수 기록을 확인한 Lookup'],
            ['stats', '사용 통계 기록'], ['statsWarnings', '통계 XML 경고']] as const).map(([key, label]) =>
            [label, planValue(before?.advanced?.[key]), planValue(after?.advanced?.[key])])),
        textBlock('Lookup의 RelOp 읽기와 SSMS 테이블 읽기는 각각 별도 수집 범위입니다. 표의 기록으로 성능 차이의 원인을 판정할 수 없습니다.'),
      ] : []),
      ...([before, after].some(item => item?.indexReview && (item.indexReview.suggestions || item.indexReview.lookups || item.indexReview.recordedIndex)) ? [
        tableBlock('Showplan 인덱스 검토 · 선택 QueryPlan', ['기록 범위', '튜닝 전', '튜닝 후', '차이'], [
          planRow('Missing Index 원본 제안', plan => plan.indexReview?.suggestions),
          planRow('동일 구성 그룹', plan => plan.indexReview?.repeated),
          planRow('Lookup 접근 수', plan => plan.indexReview?.lookups),
          planRow('선택 RelOp 사용 인덱스 기록', plan => plan.indexReview?.recordedIndex == null ? null :
            plan.indexReview.recordedIndex ? '있음' : '없음'),
          planRow('선택 RelOp 실제 실행 횟수 (회)', plan => plan.indexReview?.executions),
        ]),
        textBlock('Missing Index와 RelOp 읽기는 계획의 해당 범위에서, SSMS IO/TIME은 선택 회차의 범위에서 확인하세요. 전체 인덱스 정의와 변경 효과는 추가 검증이 필요합니다.'),
      ] : []),
      ...([before, after].some(item => item?.bottlenecks) ? [
        tableBlock('Showplan 병목 후보 · 선택 QueryPlan', ['기록 범위', '튜닝 전', '튜닝 후', '차이'], [
          planRow('검토 후보 수', plan => plan.bottlenecks?.candidates),
          planRow('명시적 PLAN 경고 수', plan => plan.bottlenecks?.warnings),
          planRow('선택 RelOp 논리적 읽기 기록 (페이지)', plan => plan.bottlenecks?.logicalReads),
        ]),
        textBlock('SSMS는 선택 회차의 실측 중앙값과 표본 수를 표시합니다. 특정 RelOp나 경고의 원인 관계는 별도 검증이 필요합니다.'),
      ] : []),
      textBlock('Showplan 런타임 차이는 이 화면에서 보류합니다. 연산자 비교 화면에서 각 작업자와 기존 비교 기준을 확인하세요.'),
    ] : [textBlock('선택한 Showplan 자료 없음')]),
    { kind: 'list' as const, items: [
      ...model.observations, ...model.limitations,
      '자료 출처와 수집 범위에 따라 따로 기록합니다. 관측된 변화의 원인은 별도 검증이 필요합니다.',
    ] },
  ];
}
