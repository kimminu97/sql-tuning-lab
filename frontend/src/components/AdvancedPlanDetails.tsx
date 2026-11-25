import { useState } from 'react';
import type { PlanDiagnostic, PlanOperator } from '../api/executionPlanApi';
import { advancedHold, decimalText, feedbackLabel, memoryFields, memoryWarning, unsigned } from '../advancedPlanEvidence';

const missing = '미기록';
const detailPageSize = 20;
const shown = (value: string | number | null | undefined, unit = '') => value == null ? missing : String(value) + unit;

function EvidenceTable({ caption, columns, total, record }: {
  caption: string; columns: string[]; total: number; record: (index: number) => string[];
}) {
  const [page, setPage] = useState(0);
  const start = page * detailPageSize;
  const end = Math.min(total, start + detailPageSize);
  if (!total) return <p>표시 가능한 상세 기록 없음</p>;
  return <>
    <div className="plan-table-scroll" tabIndex={0} aria-label={caption + ' 스크롤'}>
      <table><caption>{caption}</caption>
        <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>{Array.from({ length: end - start }, (_, index) =>
          <tr key={start + index}>{record(start + index).map((value, col) => <td key={col}>{value}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {total > detailPageSize && <div className="plan-pages" role="group" aria-label={caption + ' 페이지'}>
      <button type="button" aria-disabled={!page} onClick={() => { if (page) setPage(page - 1); }}>이전 상세 기록</button>
      <span role="status">{start + 1}–{end} / {total}</span>
      <button type="button" aria-disabled={end === total} onClick={() => { if (end < total) setPage(page + 1); }}>다음 상세 기록</button>
    </div>}
  </>;
}

export function AdvancedPlanDetails({ item, operator }: { item: PlanDiagnostic; operator?: PlanOperator }) {
  const { memoryGrant: memory, lookup, statistics } = item;
  const executions = unsigned(lookup?.executions);
  const hold = advancedHold(memory?.holdReason ?? lookup?.holdReason);
  return <>
    {item.evidenceScope && <p>기록 범위 · {item.evidenceScope === 'relop' ? 'RelOp' : item.evidenceScope === 'query-plan' ? 'QueryPlan' : 'Statement'}</p>}
    {item.evidenceStatus === 'unsupported-format' && <p>세부 기록은 지원 범위 밖입니다.</p>}
    {memory && <>
      {item.evidenceType === 'xml-warning' && <p>XML 경고 유형 · {memoryWarning(memory.warningKind) ?? '지원 범위 밖 경고'}</p>}
      <dl>{Object.entries(memoryFields).filter(([key]) => item.evidenceType !== 'xml-warning' ||
        ['RequestedMemory', 'GrantedMemory', 'MaxUsedMemory'].includes(key)).map(([key, label]) => <div key={key}>
        <dt>{label}</dt><dd>{shown(unsigned(memory.recordedMetrics[key]), key === 'GrantWaitTime' ? '초' : ' KB')}</dd>
      </div>)}</dl>
      {item.evidenceType === 'memory-grant' && <dl>
        <dt>부여량 대비 최대 사용량</dt><dd>{shown(decimalText(memory.usagePercent), '%')}</dd>
        <dt>부여량과 최대 사용량의 차이</dt><dd>{shown(decimalText(memory.grantedMinusUsedKb), ' KB')}</dd>
        <dt>요청량 대비 부여량</dt><dd>{shown(decimalText(memory.grantedPercentOfRequest), '%')}</dd>
        <dt>Memory Grant Feedback</dt><dd>{feedbackLabel(memory.feedbackStatus) ?? missing}</dd>
      </dl>}
    </>}
    {lookup && <>
      <p>{lookup.kind} · {executions === '0' ? '실행 0회로 기록' : executions && BigInt(executions) > 1n
        ? '반복 실행 기록' : '접근 방식 기록'}</p>
      {lookup.parentNestedLoopsKey && <p>같은 계획에서 직접 상위 연산자가 Nested Loops입니다.</p>}
      <dl>
        <dt>실제 실행 횟수</dt><dd>{shown(unsigned(lookup.executions))}</dd>
        <dt>실제 반환 행</dt><dd>{shown(unsigned(lookup.rows))}</dd>
        <dt>실제 읽은 행</dt><dd>{shown(unsigned(lookup.rowsRead))}</dd>
        <dt>논리적 읽기</dt><dd>{shown(unsigned(lookup.logicalReads), ' 페이지')}</dd>
        <dt>물리적 읽기</dt><dd>{shown(unsigned(lookup.physicalReads), ' 페이지')}</dd>
        <dt>미리 읽기</dt><dd>{shown(unsigned(lookup.readAheads), ' 페이지')}</dd>
        <dt>실행당 평균 반환 행</dt><dd>{shown(decimalText(lookup.rowsPerExecution))}</dd>
        <dt>실행당 평균 논리적 읽기</dt><dd>{shown(decimalText(lookup.logicalReadsPerExecution), ' 페이지')}</dd>
        <dt>추정 행 수</dt><dd>{shown(operator?.estimateRows)}</dd>
        <dt>추정 하위 트리 비용</dt><dd>{shown(operator?.estimatedTotalSubtreeCost)}</dd>
      </dl>
      {lookup.holdReason === 'worker-scope' && !!operator?.workerCounters?.length &&
        <EvidenceTable caption="Lookup 작업자 카운터" total={operator.workerCounters.length}
          columns={['Thread', 'BrickId', '실행', '반환 행', '읽은 행', '논리 읽기', '물리 읽기', '미리 읽기']}
          record={index => {
            const row = operator.workerCounters![index];
            return [row.thread, row.brickId, row.actualExecutions, row.actualRows, row.actualRowsRead,
              row.actualLogicalReads, row.actualPhysicalReads, row.actualReadAheads].map(value => shown(value));
          }} />}
    </>}
    {statistics?.warningKind && <p>{statistics.warningKind} · 기록된 참조 열 {shown(statistics.columnCount)}개</p>}
    {statistics && item.evidenceType === 'statistics-usage' && <>
      <p>사용 통계 기록 {statistics.records.length}건 · 갱신 시각은 XML에 기록된 그대로 표시합니다.</p>
      <EvidenceTable caption="옵티마이저 사용 통계" total={statistics.records.length}
        columns={['기록', '변경 카운터', '샘플링', '마지막 갱신']}
        record={index => {
          const row = statistics.records[index];
          return [String(index + 1), shown(unsigned(row.modificationCount)), shown(row.samplingPercent, '%'), shown(row.lastUpdate)];
        }} />
    </>}
    {hold && <p>계산 보류 · {hold}</p>}
  </>;
}
