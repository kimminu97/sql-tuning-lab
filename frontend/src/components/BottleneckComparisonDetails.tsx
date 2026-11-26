import { useState } from 'react';
import type { BottleneckAnalysis } from '../bottleneckAnalysis';
import type { BottleneckComparison } from '../bottleneckComparison';
import { metricDefinitions, reviewGroups, reviewLimit } from '../bottleneckAnalysis';

function ComparedCandidates({ label, analysis }: { label: string; analysis: BottleneckAnalysis }) {
  const [page, setPage] = useState(0);
  const start = page * reviewLimit;
  return <section aria-label={label + ' 병목 후보'}>
    <h4>{label} · 계획 {analysis.plan?.planIndex}</h4>
    <p>후보 {analysis.candidates.length}개 · 명시적 PLAN 경고 {analysis.warningCount}개</p>
    <ul>{analysis.candidates.slice(start, start + reviewLimit).map(candidate => <li key={candidate.key}>
      {candidate.op ? (candidate.op.physicalOp ?? '연산자') + ' · NodeId ' + (candidate.op.nodeId ?? '미기록') : 'QueryPlan 범위'}
      {' · '}{reviewGroups[candidate.group]}
    </li>)}</ul>
    {analysis.candidates.length > reviewLimit && <div className="plan-pages">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 후보</button>
      <span aria-live="polite">{start + 1}–{Math.min(start + reviewLimit, analysis.candidates.length)}</span>
      <button type="button" disabled={start + reviewLimit >= analysis.candidates.length}
        onClick={() => setPage(page + 1)}>다음 후보</button>
    </div>}
  </section>;
}

export function BottleneckComparisonDetails({ result }: { result: BottleneckComparison }) {
  const { left, right, rows, introduced, noLongerRecorded } = result;
  if (!left.plan || !right.plan) return null;
  return <details className="report-group bottleneck-comparison">
    <summary>전후 병목 후보 검토</summary>
    <div className="comparison-sides">
      <ComparedCandidates key={'before/' + left.plan.planKey} label="튜닝 전" analysis={left} />
      <ComparedCandidates key={'after/' + right.plan.planKey} label="튜닝 후" analysis={right} />
    </div>
    {!result.pair ? <p>수치 변화 비교 보류 · 선택한 연산자의 대응을 사용자 확인하면 비교 조건을 평가합니다.</p> : <>
      <p>사용자 확인 대응 · 순위는 각 계획 안의 상대 위치입니다. 수치 변화는 전후 기록으로 계산합니다.</p>
      <p>새로 기록된 근거 {introduced.join(', ') || '없음'} · 이후 미기록된 근거 {noLongerRecorded.join(', ') || '없음'}</p>
      <p>후속 계획에서 근거가 빠진 경우 해결 여부는 추가 검증이 필요합니다.</p>
      <div className="plan-table-scroll" tabIndex={0} aria-label="전후 병목 지표 표"><table>
        <thead><tr><th>지표</th><th>전 기록 · 순위</th><th>후 기록 · 순위</th><th>수치 변화 · 후−전</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.metric}>
          <th>{metricDefinitions[row.metric].label} ({metricDefinitions[row.metric].unit})</th>
          <td>{row.before ?? '미기록'} · {row.rankBefore == null ? '순위 보류' : row.rankBefore + '위'}</td>
          <td>{row.after ?? '미기록'} · {row.rankAfter == null ? '순위 보류' : row.rankAfter + '위'}</td>
          <td>{row.delta ?? ('비교 보류 · ' + (row.hold ?? '필요한 값 미기록'))}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </details>;
}
