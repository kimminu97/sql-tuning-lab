import { comparisonStatus, measurementSides, sideLabels, ssmsRows, statValue, type MetricSummary, type SsmsSummary } from '../statistics/ssmsMeasurements';
import { conditionKeys, conditionLabels, metricLabels, statuses } from './measurements';
import { tableBlock, textBlock } from './reportSources';

function sampleLabel(sample: MetricSummary) {
  const median = statValue(sample.median) + ' · n=' + sample.n;
  return sample.n ? median + ' · 최소 ' + statValue(sample.min) + ' · 최대 ' + statValue(sample.max) : median;
}

export function ssmsReportBlocks(summary: SsmsSummary, link: string) {
  const selection = { chosen: '사용자 선택 확인', excluded: '집계 제외', pending: '선택 확인 대기' };
  return [
    textBlock('출처 · SSMS STATISTICS IO/TIME 메시지에서 자동 추출 후 사용자 지정'),
    textBlock(link),
    textBlock(comparisonStatus(summary)),
    textBlock('전후 차이는 관측값입니다. 실행계획 구조와 함께 검토할 때에도 수치 변화의 원인은 별도로 확인하세요.'),
    tableBlock('SSMS 반복 측정 · 중앙값과 지표별 표본', ['지표', '튜닝 전', '튜닝 후', '차이 · 후−전', '변화 방향과 비율'],
      ssmsRows(summary).map(row => [
        metricLabels[row.key] + (row.key === 'cpu' || row.key === 'elapsed' ? ' (ms)' : ' (페이지)'),
        sampleLabel(row.before), sampleLabel(row.after), row.delta === null ? '보류' : statValue(row.delta), row.rate,
      ])),
    tableBlock('회차 현황', ['구간', '전체', '선택 확인', '집계 제외'], measurementSides.map(side => {
      const { runs } = summary.sides[side];
      return [sideLabels[side], String(runs.length), String(runs.filter(run => run.state === 'chosen').length),
        String(runs.filter(run => run.state === 'excluded').length)];
    })),
    tableBlock('회차 선택 기록', ['구간·회차', '상태', '선택 TIME 위치', '선택 IO 행 수'],
      measurementSides.flatMap(side => summary.sides[side].runs.map(run => [
        sideLabels[side] + ' ' + run.id + '회차', selection[run.state],
        run.timeLine === null ? '—' : run.timeLine + '행', String(run.ioCount),
      ]))),
    tableBlock('SSMS 측정 조건 · 사용자 확인', ['항목', '확인 상태'],
      conditionKeys.map(key => [conditionLabels[key], statuses[summary.conditions[key]]])),
  ];
}
