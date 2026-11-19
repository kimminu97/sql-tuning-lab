import { useMemo, useState } from 'react';
import type { PlanOperator } from '../api/executionPlanApi';
import type { OperatorPair } from '../report/reportSources';
import { missing, operatorName } from './ExecutionPlanTree';
import type { MatchRow, MatchStatus } from './operatorMatching';

const labels: Record<MatchStatus, string> = {
  candidate: '구조적 대응 후보', uncertain: '대응 불확실', 'before-only': '전용 노드', 'after-only': '신규 노드',
};
const statuses = Object.keys(labels) as MatchStatus[];
const pageSize = 25;

type Selection = (before?: PlanOperator, after?: PlanOperator) => void;

function label(op?: PlanOperator) {
  return op ? `${operatorName(op)} · NodeId ${op.nodeId ?? missing}` : '—';
}

export function OperatorMatchingPanel({ matches, before, after, onPick, confirmed, onConfirm }: {
  matches: MatchRow[] | null;
  before: PlanOperator | null; after: PlanOperator | null;
  onPick: Selection;
  confirmed: OperatorPair[];
  onConfirm: (pairs: OperatorPair[]) => void;
}) {
  const [filter, setFilter] = useState<MatchStatus | 'all'>('all');
  const [page, setPage] = useState(0);
  const rows = useMemo(() => matches?.filter(row => filter === 'all' || row.status === filter) ?? [], [matches, filter]);
  const summary = useMemo(() => {
    const counts: Record<MatchStatus, number> = { candidate: 0, uncertain: 0, 'before-only': 0, 'after-only': 0 };
    matches?.forEach(row => { counts[row.status]++; });
    return counts;
  }, [matches]);
  const start = page * pageSize;
  const end = Math.min(start + pageSize, rows.length);
  const already = confirmed.find(pair => pair.before.operatorKey === before?.operatorKey &&
    pair.after.operatorKey === after?.operatorKey);
  const conflict = !already && before && after && confirmed.some(pair =>
    pair.before.operatorKey === before.operatorKey || pair.after.operatorKey === after.operatorKey);

  return (
    <section className="operator-matching" aria-labelledby="operator-matching-heading">
      <h3 id="operator-matching-heading">연산자 대응</h3>
      <p>후보는 기록된 구조를 바탕으로 검토할 노드입니다. 전용·신규는 이 기준에서 대응 그룹을 찾지 못한 노드입니다.</p>
      {matches === null ? <p role="status">QueryPlan이나 검증 가능한 노드 구조가 없어 후보 비교를 보류합니다.</p> : <>
        <p className="matching-summary">{statuses.map(status => `${labels[status]} ${summary[status]}건`).join(' · ')}</p>
        <label>대응 상태 필터 <select value={filter} onChange={event => {
          setFilter(event.target.value as MatchStatus | 'all');
          setPage(0);
        }}>
          <option value="all">전체</option>
          {statuses.map(status => <option key={status} value={status}>{labels[status]}</option>)}
        </select></label>
        {rows.length ? <ul className="matching-list" aria-label="연산자 대응 후보 및 미대응 노드">
          {rows.slice(start, end).map(row => <li key={JSON.stringify([row.before?.operatorKey, row.after?.operatorKey])}>
            <strong>{labels[row.status]}</strong>
            <div>튜닝 전 {label(row.before)} / 튜닝 후 {label(row.after)}</div>
            <p>{row.reason}</p>
            <button type="button" onClick={() => onPick(row.before, row.after)}>
              {row.before && row.after ? '후보 노드 선택' : row.before ? '튜닝 전 노드 선택' : '튜닝 후 노드 선택'}
            </button>
          </li>)}
        </ul> : <p>이 상태에서 표시할 노드가 없습니다.</p>}
        {rows.length > pageSize && <div className="matching-pages" aria-label="대응 목록 페이지">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전</button>
          <span>{start + 1}–{end} / {rows.length}</span>
          <button type="button" disabled={end === rows.length} onClick={() => setPage(page + 1)}>다음</button>
        </div>}
      </>}
      <p role="status">
        튜닝 전 {label(before ?? undefined)} / 튜닝 후 {label(after ?? undefined)}
        {already && ' · 사용자 확인 대응'}
      </p>
      <div className="matching-actions">
        <button type="button" disabled={!before || !after || !!already || !!conflict} onClick={() => {
          if (before && after) onConfirm([...confirmed, { before, after }]);
        }}>선택한 두 노드 대응 확인</button>
        {conflict && <span>기존 확인 대응을 해제한 뒤 다시 연결하세요.</span>}
      </div>
      {confirmed.length > 0 && <ul className="matching-list" aria-label="사용자 확인 대응">
        {confirmed.map(pair => <li key={pair.before.operatorKey}>
          <strong>사용자 확인 대응</strong>
          <div>튜닝 전 {label(pair.before)} / 튜닝 후 {label(pair.after)}</div>
          <div className="matching-actions">
            <button type="button" onClick={() => onPick(pair.before, pair.after)}>확인한 노드 선택</button>
            <button type="button" onClick={() => onConfirm(confirmed.filter(item => item !== pair))}>대응 해제</button>
          </div>
        </li>)}
      </ul>}
    </section>
  );
}
