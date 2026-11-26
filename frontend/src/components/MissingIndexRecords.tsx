import { useState } from 'react';
import type { MissingIndex } from '../api/executionPlanApi';

export function MissingIndexRecords({ entries, compact = false }: { entries: MissingIndex[]; compact?: boolean }) {
  const [page, setPage] = useState(0);
  const size = 20;
  const start = page * size;
  const missing = '미기록';
  return <>
    <ul>{entries.slice(start, start + size).map((entry, index) => <li key={entry.review?.suggestionKey ?? start + index}>
      <strong>{[entry.database, entry.schema, entry.table].filter(Boolean).join('.') || missing}</strong>
      <div>{compact ? '추정 영향 ' : 'XML 추정 영향 '}{entry.estimatedImpact == null ? missing : entry.estimatedImpact + '%'}</div>
      <div>동등 조건 · {entry.equality.join(', ') || missing}</div>
      <div>범위 조건 · {entry.inequality.join(', ') || missing}</div>
      <div>포함 컬럼 · {entry.include.join(', ') || missing}</div>
    </li>)}</ul>
    {entries.length > size && <div className="plan-pages">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 Missing Index</button>
      <span aria-live="polite">{start + 1}–{Math.min(start + size, entries.length)} / {entries.length}</span>
      <button type="button" disabled={start + size >= entries.length} onClick={() => setPage(page + 1)}>다음 Missing Index</button>
    </div>}
  </>;
}
