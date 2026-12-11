import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { analyzePlan, type PlanDiagnostic, type PlanResult, type PlanStatement } from '../api/executionPlanApi';
import { ExecutionPlanGraph, maxGraphNodes } from './ExecutionPlanGraph';
import { ExecutionPlanTree, OperatorDetails, missing, operatorName, showsCardinalityReview } from './ExecutionPlanTree';
import { PlanDiagnosticsPanel } from './PlanDiagnosticsPanel';
import { BottleneckPanel, type PlanDiagnosticLink } from './BottleneckPanel';
import { IndexReviewPanel, type IndexNavigation } from './IndexReviewPanel';
import { MissingIndexRecords } from './MissingIndexRecords';
import type { PlanUpload, ReviewedOperator } from '../useSqlPlanLinks';

const runtimeLabels = { present: '런타임 정보 포함', absent: '런타임 정보 없음', unknown: '계획 구분 불가' };
const pageSize = 50;
type ViewMode = 'list' | 'tree' | 'graph';
export type PlanNavigation = { planStatementKey: string; destination?: 'plan' | 'bottleneck' | 'index';
  plan?: string; operator?: string; proposal?: string };
type PlanTarget = { planKey?: string | null; operatorKey?: string | null };
type LinkedDiagnostics = ReadonlyMap<string, PlanDiagnosticLink>;
type ReviewProps = { reviewed?: ReviewedOperator; onReview?: (review: ReviewedOperator) => void };

function StatementDetails({ statement, mode, setMode, reviewed, onReview, target, linkedSql, navigate, openIndex, bottleneckRequest }: {
  statement: PlanStatement; mode: ViewMode; setMode: (mode: ViewMode) => void;
  target: PlanTarget | null;
  linkedSql?: PlanDiagnosticLink;
  navigate: (operatorKey?: string, planKey?: string) => void;
  openIndex: (operatorKey: string) => void;
  bottleneckRequest?: PlanNavigation;
} & ReviewProps) {
  const [selectedPlan, setSelectedPlan] = useState(0);
  const [page, setPage] = useState(0);
  const [selectedOperator, setSelectedOperator] = useState<string | undefined>();
  const heading = useRef<HTMLHeadingElement>(null);
  const plan = statement.queryPlans?.[selectedPlan];
  const operatorsByKey = useMemo(() => new Map(
    statement.operators.flatMap(op => op.operatorKey ? [[op.operatorKey, op] as const] : []),
  ), [statement.operators]);
  const operators = useMemo(() => plan ? plan.operatorKeys.flatMap(key => {
    const op = operatorsByKey.get(key);
    return op ? [op] : [];
  }) : statement.operators, [plan, operatorsByKey, statement.operators]);
  const warnings = plan ? statement.warnings.filter(item => !item.planKey || item.planKey === plan.planKey) : statement.warnings;
  const hasTree = !!plan?.rootOperatorKeys.length;
  const showGraph = mode === 'graph' && !!plan;
  const showTree = mode === 'tree' && hasTree;
  const showList = !showTree && !showGraph;
  const statementKey = statement.statementKey;
  const review = onReview && statementKey && plan ? {
    marked: reviewed?.planKey === plan.planKey ? reviewed.operatorKey : undefined,
    onMark: (operatorKey: string) => onReview({ planStatementKey: statementKey, planKey: plan.planKey, operatorKey }),
  } : undefined;
  const start = page * pageSize;
  useLayoutEffect(() => {
    if (!target?.planKey) return;
    const index = statement.queryPlans?.findIndex(query => query.planKey === target.planKey) ?? -1;
    if (index < 0) return;
    const query = statement.queryPlans![index];
    if (!target.operatorKey) {
      setSelectedPlan(index);
      setSelectedOperator(undefined);
      setPage(0);
      setMode('list');
      heading.current?.focus();
      return;
    }
    const position = query.operatorKeys.indexOf(target.operatorKey);
    if (position < 0) return;
    setSelectedPlan(index);
    setSelectedOperator(target.operatorKey);
    setPage(Math.floor(position / pageSize));
    setMode(query.operatorKeys.length <= maxGraphNodes ? 'graph' : 'list');
    heading.current?.focus();
  }, [statement, target, setMode]);
  return (
    <>
      <p>{statement.elementType} · XML StatementId {statement.xmlStatementId ?? missing}
        {' · '}SQL 텍스트 {statement.hasStatementText ? '있음' : '없음'} · 문장 추정 비용 {statement.estimatedCost ?? missing}</p>
      {!!statement.queryPlans?.length && (
        <label>QueryPlan 선택 <select value={selectedPlan} onChange={event => {
          setSelectedPlan(Number(event.target.value));
          setPage(0);
          setSelectedOperator(undefined);
        }}>
          {statement.queryPlans.map((query, index) => (
            <option key={query.planKey} value={index}>
              계획 {query.planIndex}{query.operationType ? ` · ${query.operationType}` : ''}
              {query.queryVariantId == null ? '' : ` · 변형 ${query.queryVariantId}`}
            </option>
          ))}
        </select></label>
      )}
      {(plan || statement.diagnostics?.length) ? <BottleneckPanel statement={statement} plan={plan}
        linkedSql={linkedSql} navigate={navigate} openIndex={openIndex} requested={bottleneckRequest} /> : null}
      <h3 ref={heading} tabIndex={-1}>연산자 ({operators.length})</h3>
      {plan && <div className="plan-view-modes" role="group" aria-label="연산자 보기">
        <button type="button" aria-pressed={showList} onClick={() => setMode('list')}>목록 보기</button>
        {hasTree && <button type="button" aria-pressed={showTree} onClick={() => setMode('tree')}>계층 보기</button>}
        <button type="button" aria-pressed={showGraph} onClick={() => setMode('graph')}>그래프 보기</button>
      </div>}
      {showList && operators.length === 0 && <p>선택한 범위에 표시할 연산자가 없습니다.</p>}
      {review && <p>검토 연산자는 사용자가 직접 지정합니다. 문장 연결은 진단과 연산자의 원인을 판단하지 않습니다.</p>}
      {showTree && plan && <ExecutionPlanTree key={plan.planKey} plan={plan} operators={operatorsByKey} review={review} />}
      {showGraph && <ExecutionPlanGraph key={plan.planKey} plan={plan} operators={operatorsByKey} review={review}
        selectedOperatorKey={selectedOperator} onSelectOperator={op => setSelectedOperator(op.operatorKey)} />}
      {showList && operators.length > 0 && (
        <div className="plan-table-scroll" tabIndex={0} aria-label="연산자 표">
          <table>
            <caption className="sr-only">선택한 문장의 연산자 및 실행 카운터</caption>
            <thead><tr><th>NodeId</th><th>연산자</th><th>예상 행/회</th><th>실제 행 합계</th>
              <th>작업자 실행 횟수 합계</th><th>추정 하위 트리 비용</th><th>상세</th></tr></thead>
            <tbody>{operators.slice(start, start + pageSize).map((op, index) => (
              <tr key={op.operatorKey ?? start + index}
                aria-current={selectedOperator !== undefined && op.operatorKey === selectedOperator ? 'true' : undefined}>
                <td>{op.nodeId ?? missing}</td><td>{operatorName(op)}</td>
                <td>{op.estimateRows ?? missing}</td><td>{op.actualRows ?? missing}</td>
                <td>{op.actualExecutions ?? missing}</td><td>{op.estimatedTotalSubtreeCost ?? missing}</td>
                <td><details open={selectedOperator !== undefined && op.operatorKey === selectedOperator ? true : undefined}>
                  <summary>{showsCardinalityReview(op) ? '행 수 차이 검토' : '상세 보기'}</summary>
                  <OperatorDetails op={op} review={review} />
                </details></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {showList && operators.length > pageSize && <div className="plan-pages">
        <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 연산자</button>
        {start + 1}–{Math.min(start + pageSize, operators.length)}
        <button type="button" disabled={start + pageSize >= operators.length} onClick={() => setPage(page + 1)}>다음 연산자</button>
      </div>}
      <h3>XML 경고 ({warnings.length})</h3>
      <ul>{warnings.map((warning, i) => <li key={i}>
        {warning.nodeId != null ? `노드 ${warning.nodeId}` : warning.operatorKey ? '노드 번호 미기록' :
          warning.planKey ? 'QueryPlan' : '문장 범위'} · {warning.kind}
      </li>)}</ul>
      <h3>Missing Index 참고 항목 ({statement.missingIndexes.length})</h3>
      <MissingIndexRecords entries={statement.missingIndexes} />
    </>
  );
}

function PlanSummary({ result, navigation, reviewed, onReview, linkedDiagnostics }: {
  result: PlanResult; navigation?: PlanNavigation | null; linkedDiagnostics?: LinkedDiagnostics;
} & ReviewProps) {
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<ViewMode>('list');
  const [target, setTarget] = useState<PlanTarget | null>(null);
  const [indexRequest, setIndexRequest] = useState<{ key?: string; proposal?: string; statementId?: number }>();
  const statementPicker = useRef<HTMLSelectElement>(null);
  const statement = result.statements[selected];
  const info = result.planInformation;
  useEffect(() => {
    if (!navigation) {
      setIndexRequest(previous => previous?.statementId === undefined ? previous : undefined);
      return;
    }
    const index = result.statements.findIndex(item => item.statementKey === navigation.planStatementKey);
    if (index >= 0) {
      setSelected(index);
      setMode(navigation.destination && navigation.destination !== 'plan' ? 'list' : 'graph');
      const statement = result.statements[index];
      const query = statement.queryPlans?.find(row => row.planKey === navigation.plan);
      setTarget(query ? { planKey: query.planKey,
        operatorKey: navigation.operator && query.operatorKeys.includes(navigation.operator) ? navigation.operator : undefined } : null);
      if (navigation.destination === 'index') setIndexRequest({ statementId: statement.id, proposal: navigation.proposal });
      else setIndexRequest(previous => previous?.statementId === undefined ? previous : undefined);
    }
  }, [navigation, result]);
  function openDiagnostic(diagnostic: PlanDiagnostic) {
    const index = result.statements.findIndex(item => item.statementKey === diagnostic.statementKey);
    if (index < 0) return;
    setSelected(index);
    const navigateQuery = diagnostic.planKey && (diagnostic.operatorKey || diagnostic.evidenceScope === 'query-plan' ||
      (result.statements[index].queryPlans?.length ?? 0) > 1);
    openTarget(diagnostic.operatorKey, navigateQuery ? diagnostic.planKey : undefined);
  }
  function openIndexTarget(target: IndexNavigation) {
    const index = result.statements.findIndex(item => item.id === target.statementId);
    if (index < 0) return;
    setSelected(index);
    openTarget(target.operatorKey, target.planKey);
  }
  function openTarget(operatorKey?: string | null, planKey?: string | null) {
    setTarget(planKey ? { planKey, operatorKey } : null);
    if (!planKey) {
      setMode('list');
      statementPicker.current?.focus();
    }
  }
  return (
    <div className="plan-result">
      <h3>계획 요약</h3>
      <p>{runtimeLabels[info.runtimeStatus]} · 문장 {result.statements.length}개 · 연산자 {result.statements.reduce((n, s) => n + s.operators.length, 0)}개</p>
      <p>Showplan 버전 {info.version ?? missing} · 빌드 {info.build ?? missing}</p>
      <PlanDiagnosticsPanel result={result} onNavigate={openDiagnostic} />
      {result.statements.length > 0 && <IndexReviewPanel result={result} requested={indexRequest} navigate={openIndexTarget}
        linkedDiagnostics={linkedDiagnostics} />}
      {result.statements.length === 0 && <p>지원하는 문장 요소를 찾을 수 없습니다.</p>}
      {statement && <>
        <label>문장 선택 <select ref={statementPicker} value={selected} onChange={event => {
          setSelected(Number(event.target.value));
          setTarget(null);
          setIndexRequest(previous => previous?.statementId === undefined ? previous : undefined);
        }}>
          {result.statements.map((s, index) => <option key={s.id} value={index}>
            배치 {s.batch} · 문장 {s.id} · {s.statementType ?? s.elementType}
          </option>)}
        </select></label>
        <StatementDetails key={statement.id} statement={statement} mode={mode} setMode={setMode} target={target}
          bottleneckRequest={navigation?.destination === 'bottleneck' && statement.statementKey === navigation.planStatementKey ? navigation : undefined}
          reviewed={reviewed} openIndex={key => setIndexRequest({ key })} linkedSql={linkedDiagnostics?.get(statement.statementKey ?? '')} navigate={openTarget}
          onReview={navigation && statement.statementKey === navigation.planStatementKey ? onReview : undefined} />
      </>}
      <h3>해석 범위</h3>
      <ul>{result.limitations.map(text => <li key={text}>{text}</li>)}</ul>
    </div>
  );
}

export function ExecutionPlanPanel({ onUpload, navigation, reviewed, onReview, linkedDiagnostics }: {
  onUpload?: (value: PlanUpload | null) => void; navigation?: PlanNavigation | null; linkedDiagnostics?: LinkedDiagnostics;
} & ReviewProps) {
  const [result, setResult] = useState<PlanResult | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function selectFile(file: File) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setResult(null);
    onUpload?.(null);
    setError('');
    setStatus(`${file.name} 파일을 분석하고 있습니다.`);
    try {
      const analyzed = await analyzePlan(file, controller.signal);
      if (!controller.signal.aborted) {
        setResult(analyzed.result);
        onUpload?.(analyzed);
        setStatus(`${file.name} 분석이 완료되었습니다.`);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(`${file.name} · ${cause instanceof Error ? cause.message : '파일 분석에 실패했습니다.'}`);
        setStatus('');
      }
    }
  }

  return (
    <section className="panel plan-panel" aria-labelledby="plan-heading">
      <header className="panel-header"><h2 id="plan-heading" tabIndex={-1}>실행계획 파일 분석</h2></header>
      <div className="analysis-body">
        <label htmlFor="plan-file">SQL Server 실행계획 (.sqlplan, 최대 10 MiB)</label>
        <input id="plan-file" type="file" accept=".sqlplan" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void selectFile(file);
        }} />
        <p role="status">{status}</p>
        {error && <p role="alert" className="error">{error} 현재 표시할 단일 계획이 없습니다. 실행계획 파일을 다시 선택하세요.</p>}
        {result && <PlanSummary result={result} navigation={navigation} reviewed={reviewed} onReview={onReview}
          linkedDiagnostics={linkedDiagnostics} />}
      </div>
    </section>
  );
}
