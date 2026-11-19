import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { analyzePlan, type PlanOperator, type PlanStatement, type QueryPlan } from '../api/executionPlanApi';
import { comparePlanFiles, PlanComparisonError, type ComparisonSide, type PlanComparisonResult } from '../api/planComparisonApi';
import { ExecutionPlanGraph } from './ExecutionPlanGraph';
import { missing } from './ExecutionPlanTree';
import { operatorMetrics, statementMetrics, type ComparisonRow } from './planComparisonMetrics';
import { planStatementLabel } from './SqlPlanLinkPanel';
import { matchOperators, missingIndexChange, operatorStructureRows } from './operatorMatching';
import { OperatorMatchingPanel } from './OperatorMatchingPanel';
import { reportFromComparison, reportWaitingForStatements, type ComparisonReport, type OperatorPair } from '../report/reportSources';

const sideLabels = { before: '튜닝 전', after: '튜닝 후' };
const sides = ['before', 'after'] as const;
type Upload = { name: string; status: string; snapshot?: Blob; error?: string };
type Outcome = { before: Blob; after: Blob; result?: PlanComparisonResult; error?: string; side?: ComparisonSide | null };

type PublishReport = (report: ComparisonReport | null) => void;

export function PlanComparisonPanel({ onReport, onInputChange }: {
  onReport?: PublishReport;
  onInputChange?: () => void;
} = {}) {
  const [uploads, setUploads] = useState<Record<ComparisonSide, Upload | null>>({ before: null, after: null });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const pending = useRef<Partial<Record<ComparisonSide, AbortController>>>({});
  const before = uploads.before?.snapshot;
  const after = uploads.after?.snapshot;
  const current = outcome?.before === before && outcome?.after === after ? outcome : null;

  useEffect(() => () => {
    for (const side of sides) pending.current[side]?.abort();
  }, []);

  useEffect(() => {
    if (!before || !after) {
      setOutcome(null);
      return;
    }
    const controller = new AbortController();
    void comparePlanFiles(before, after, controller.signal).then(result => {
      if (!controller.signal.aborted) setOutcome({ before, after, result });
    }).catch(error => {
      if (!controller.signal.aborted) setOutcome({ before, after,
        error: error instanceof PlanComparisonError ? error.message : '로컬 비교 API에 연결할 수 없습니다.',
        side: error instanceof PlanComparisonError ? error.side : null,
      });
    });
    return () => controller.abort();
  }, [before, after]);

  async function choose(side: ComparisonSide, file: File) {
    onReport?.(null);
    onInputChange?.();
    pending.current[side]?.abort();
    const controller = new AbortController();
    pending.current[side] = controller;
    const update = (value: Upload) => {
      if (!controller.signal.aborted) setUploads(previous => ({ ...previous, [side]: value }));
    };
    update({ name: file.name, status: '파일 확인 중' });
    try {
      const analyzed = await analyzePlan(file, controller.signal);
      update({ name: file.name, status: '유효한 Showplan', snapshot: analyzed.snapshot });
    } catch (error) {
      update({ name: file.name, status: '파일 확인 실패',
        error: error instanceof Error ? error.message : '파일을 읽을 수 없습니다.' });
    }
  }

  return (
    <section className="panel plan-compare-panel" aria-labelledby="comparison-heading">
      <header className="panel-header"><h2 id="comparison-heading">실행계획 비교</h2></header>
      <div className="analysis-body">
        <div className="compare-sides">
          {sides.map(side => {
            const upload = uploads[side];
            return (
              <div key={side}>
                <label>{sideLabels[side]} .sqlplan (최대 10 MiB)
                  <input type="file" accept=".sqlplan" onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void choose(side, file);
                  }} />
                </label>
                <p role="status">{upload ? `${upload.name} · ${upload.status}` : '파일 미선택'}</p>
                {upload?.error && <p role="alert" className="error">{sideLabels[side]} · {upload.error}</p>}
              </div>
            );
          })}
        </div>
        {before && after && !current && <p role="status">전후 문장 텍스트를 비교하고 있습니다.</p>}
        {current?.error && <p role="alert" className="error">
          {current.side ? sideLabels[current.side] + ' · ' : ''}{current.error}
        </p>}
        {current?.result && <ComparisonSelection result={current.result} onReport={onReport} />}
      </div>
    </section>
  );
}

const matchReasons: Record<string, string> = {
  'no-before-text': '전 파일에 문장 텍스트가 없습니다.',
  'no-after-text': '후 파일에 비교할 문장 텍스트가 없습니다.',
  'duplicate-text': '한쪽 이상에 같은 문장 텍스트가 여러 개 있습니다.',
  'different-text': '양쪽에서 유일하게 일치하는 문장 텍스트를 찾지 못했습니다.',
};

function ComparisonSelection({ result, onReport }: { result: PlanComparisonResult; onReport?: PublishReport }) {
  const beforeStatements = result.beforePlanSummary.statements;
  const afterStatements = result.afterPlanSummary.statements;
  const [beforeKey, setBeforeKey] = useState(beforeStatements[0]?.statementKey ?? '');
  const [manualAfterKey, setManualAfterKey] = useState<string | null>(null);
  const match = result.statementMatches.find(item => item.beforeStatementKey === beforeKey);
  const afterKey = manualAfterKey ?? (match?.status === 'automatic' ? match.afterStatementKey : null) ?? '';
  const before = beforeStatements.find(statement => statement.statementKey === beforeKey);
  const after = afterKey ? afterStatements.find(statement => statement.statementKey === afterKey) : undefined;
  const waitingReport = useMemo(() => onReport && (!before || !after)
    ? reportWaitingForStatements({}, before, after) : null, [onReport, result, before, after]);
  useLayoutEffect(() => {
    if (waitingReport) onReport?.(waitingReport);
  }, [onReport, waitingReport]);
  return (
    <div className="compare-result">
      <h3>비교 문장</h3>
      <p>튜닝 전 {beforeStatements.length}개 · 튜닝 후 {afterStatements.length}개 문장</p>
      <div className="compare-sides">
        <label>튜닝 전 문장 선택 <select value={beforeKey} onChange={event => {
          setBeforeKey(event.target.value);
          setManualAfterKey(null);
        }}>
          <option value="">문장 선택</option>
          {beforeStatements.map(statement => <option key={statement.id} value={statement.statementKey}>{planStatementLabel(statement)}</option>)}
        </select></label>
        <label>튜닝 후 문장 선택 <select value={afterKey} onChange={event => setManualAfterKey(event.target.value)}>
          <option value="">문장 선택</option>
          {afterStatements.map(statement => <option key={statement.id} value={statement.statementKey}>{planStatementLabel(statement)}</option>)}
        </select></label>
      </div>
      <p role="status">{before && after
        ? manualAfterKey !== null ? '사용자 지정 문장 비교' : '텍스트 자동 일치 · 양쪽에 유일한 정확 일치'
        : match && match.status !== 'automatic'
          ? `${matchReasons[match.reason] ?? '자동 대응 후보가 없습니다.'} 전후 문장을 선택하세요.`
          : '전후 문장을 선택하세요.'}</p>
      {before && after && <ComparedStatements key={JSON.stringify([beforeKey, afterKey])} before={before} after={after}
        manual={manualAfterKey !== null} onReport={onReport} />}
      <details>
        <summary>비교 해석 범위</summary>
        <ul>{result.comparisonLimitations.map(limit => <li key={limit}>{limit}</li>)}</ul>
      </details>
    </div>
  );
}

function ComparisonTable({ label, rows, resultHeading = '차이 · 후−전' }: {
  label: string; rows: ComparisonRow[]; resultHeading?: string;
}) {
  if (!rows.length) return <p>{label} 기록 없음</p>;
  return (
    <div className="plan-table-scroll compare-table" role="region" tabIndex={0} aria-label={label}>
      <table>
        <caption>{label}</caption>
        <thead><tr><th scope="col">항목</th><th scope="col">튜닝 전</th><th scope="col">튜닝 후</th><th scope="col">{resultHeading}</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.label}>
          <th scope="row">{row.label}</th><td>{row.before ?? missing}</td><td>{row.after ?? missing}</td><td>{row.change ?? '—'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}

function indexedOperators(statement: PlanStatement) {
  return new Map(statement.operators.flatMap(op => op.operatorKey ? [[op.operatorKey, op] as const] : []));
}

function ComparedStatements({ before, after, manual, onReport }: {
  before: PlanStatement; after: PlanStatement; manual: boolean; onReport?: PublishReport;
}) {
  const metrics = useMemo(() => statementMetrics(before, after), [before, after]);
  const indexChange = useMemo(() => missingIndexChange(before.missingIndexes, after.missingIndexes), [before, after]);
  const [beforeNode, setBeforeNode] = useState<PlanOperator | null>(null);
  const [afterNode, setAfterNode] = useState<PlanOperator | null>(null);
  const [beforeQuery, setBeforeQuery] = useState(before.queryPlans?.[0]);
  const [afterQuery, setAfterQuery] = useState(after.queryPlans?.[0]);
  const [confirmed, setConfirmed] = useState<OperatorPair[]>([]);
  const leftOperators = useMemo(() => indexedOperators(before), [before]);
  const rightOperators = useMemo(() => indexedOperators(after), [after]);
  const matches = useMemo(() => beforeQuery && afterQuery
    ? matchOperators(beforeQuery, leftOperators, afterQuery, rightOperators) : null,
  [beforeQuery, leftOperators, afterQuery, rightOperators]);
  const comparison = useMemo(() => beforeNode && afterNode ? operatorMetrics(beforeNode, afterNode) : null,
    [beforeNode, afterNode]);
  const structure = useMemo(() => beforeNode && afterNode
    ? operatorStructureRows(beforeNode, afterNode, leftOperators, rightOperators) : [],
  [beforeNode, afterNode, leftOperators, rightOperators]);
  const reportScope = useMemo(() => ({}), [before, after, manual, beforeQuery, afterQuery]);
  const report = useMemo(() => onReport ? reportFromComparison({ scope: reportScope, before, after, manual,
    beforePlan: beforeQuery, afterPlan: afterQuery, metrics, indexChange, matches, confirmed,
    selected: beforeNode && afterNode ? { before: beforeNode, after: afterNode } : undefined,
    operatorComparison: comparison, structure }) : null,
  [onReport, reportScope, before, after, manual, beforeQuery, afterQuery, metrics, indexChange, matches, confirmed,
    beforeNode, afterNode, comparison, structure]);
  useLayoutEffect(() => {
    onReport?.(report);
  }, [onReport, report]);
  return (
    <>
      <ComparisonTable label="문장 비교 요약" rows={metrics.overview} />
      <ComparisonTable label="연산자 유형별 변화" rows={metrics.structure} />
      <details>
        <summary>물리·논리 연산자, XML 경고와 Missing Index 상세</summary>
        <ComparisonTable label="PhysicalOp별 개수" rows={metrics.physical} />
        <ComparisonTable label="LogicalOp별 개수" rows={metrics.logical} />
        <ComparisonTable label="XML 경고 유형별 개수" rows={metrics.warnings} />
        <p>Missing Index 비교 · {indexChange}</p>
        <div className="compare-sides">
          {sides.map(side => {
            const entries = (side === 'before' ? before : after).missingIndexes;
            return (
              <section key={side} aria-label={`${sideLabels[side]} Missing Index`}>
                <h4>{sideLabels[side]} Missing Index</h4>
                {entries.length === 0 ? <p>XML에 기록 없음</p> : <ul>{entries.map((entry, i) => <li key={i}>
                  {[entry.database, entry.schema, entry.table].filter(Boolean).join('.') || missing}
                  {' · '}추정 영향 {entry.estimatedImpact == null ? missing : `${entry.estimatedImpact}%`}
                  <div>동등 {entry.equality.join(', ') || missing} · 범위 {entry.inequality.join(', ') || missing} · 포함 {entry.include.join(', ') || missing}</div>
                </li>)}</ul>}
              </section>
            );
          })}
        </div>
      </details>
      <h3>계획과 연산자 선택</h3>
      <div className="compare-sides">
        <PlanGraphSide side="before" statement={before} query={beforeQuery} selected={beforeNode}
          operators={leftOperators} onQuery={query => {
            setBeforeQuery(query);
            setConfirmed([]);
          }} onOperator={setBeforeNode} />
        <PlanGraphSide side="after" statement={after} query={afterQuery} selected={afterNode}
          operators={rightOperators} onQuery={query => {
            setAfterQuery(query);
            setConfirmed([]);
          }} onOperator={setAfterNode} />
      </div>
      <OperatorMatchingPanel key={JSON.stringify([beforeQuery?.planKey, afterQuery?.planKey])} matches={matches}
        before={beforeNode} after={afterNode} confirmed={confirmed} onConfirm={setConfirmed} onPick={(left, right) => {
          if (left) setBeforeNode(left);
          if (right) setAfterNode(right);
        }} />
      <ComparisonTable label="선택 QueryPlan의 실행 시간 기록 (ms)" rows={[
        { label: 'QueryTimeStats CPU', before: beforeQuery?.timeStats?.cpuTimeMs ?? null, after: afterQuery?.timeStats?.cpuTimeMs ?? null,
          change: '비교 보류 · 수집 조건 미확인' },
        { label: 'QueryTimeStats 경과 시간', before: beforeQuery?.timeStats?.elapsedTimeMs ?? null, after: afterQuery?.timeStats?.elapsedTimeMs ?? null,
          change: '비교 보류 · 수집 조건 미확인' },
      ]} />
      <h3>사용자 지정 연산자 비교</h3>
      <p>두 연산자의 논리적 대응과 실행 조건은 직접 확인해야 합니다.</p>
      {comparison && beforeNode && afterNode && <>
        <ComparisonTable label="선택 연산자 구조 변화" resultHeading="비교 결과"
          rows={structure} />
        <p>{comparison.basis ? `런타임 차이 비교 보류 · ${comparison.basis}` :
          '같은 카운터 기준으로 기록값 차이를 표시합니다. 데이터와 실행 조건은 확인이 필요합니다.'}</p>
        <ComparisonTable label="선택 연산자 속성" rows={comparison.rows} />
      </>}
    </>
  );
}

function PlanGraphSide({ side, statement, query, operators, selected, onQuery, onOperator }: {
  side: ComparisonSide; statement: PlanStatement; query?: QueryPlan;
  operators: ReadonlyMap<string, PlanOperator>;
  selected: PlanOperator | null;
  onQuery: (query: QueryPlan | undefined) => void; onOperator: (op: PlanOperator | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = sideLabels[side];
  return (
    <section aria-label={`${label} 계획 탐색`}>
      <h4>{label} 계획</h4>
      {query ? <>
        <label>{label} QueryPlan 선택 <select value={query.planKey} onChange={event => {
          onQuery(statement.queryPlans?.find(plan => plan.planKey === event.target.value));
          onOperator(null);
        }}>
          {statement.queryPlans?.map(plan => <option value={plan.planKey} key={plan.planKey}>
            계획 {plan.planIndex}{plan.operationType ? ` · ${plan.operationType}` : ''}
          </option>)}
        </select></label>
        <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {label} 그래프 {open ? '닫기' : '열기'}
        </button>
        {open && <ExecutionPlanGraph key={`${side}/${query.planKey}`} plan={query} operators={operators}
          selectedOperatorKey={selected?.operatorKey} onSelectOperator={onOperator} />}
      </> : <p>QueryPlan 없음</p>}
    </section>
  );
}
