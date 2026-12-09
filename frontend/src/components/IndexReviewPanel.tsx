import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { generateIndexDraft, type IndexAccessColumns, type PlanResult } from '../api/executionPlanApi';
import { holdLabels } from '../bottleneckAnalysis';
import { accessRuntime, analyzeIndexes, indexGuide, indexHoldLabels, indexRoles, relationshipLabels, repeatedCompositions,
  type IndexAccess, type IndexAnalysis, type IndexProposal } from '../indexAnalysis';
import type { PlanDiagnosticLink } from './BottleneckPanel';
import { canCompareSchemaIndex, schemaIndexRequest } from '../schema/schemaApi';
import { useSchema } from '../schema/schemaContext';
import { IndexSchemaEvidence, schemaIndexHold } from '../schema/SchemaPlanEvidence';
import type { SchemaIndexAssessment } from '../schema/schemaModels';

export type IndexNavigation = { statementId: number; planKey?: string; operatorKey?: string };
type Props = { result: PlanResult; requested?: { key?: string; proposal?: string; statementId?: number }; navigate: (target: IndexNavigation) => void;
  linkedDiagnostics?: ReadonlyMap<string, PlanDiagnosticLink> };
const pageSize = 20;
const roleLabels = { EQUALITY: 'Equality · 등호 Key', INEQUALITY: 'Inequality · 범위 Key', INCLUDE: 'Include · 비키 컬럼' };
const relevantRules = new Set(['SQL002', 'SQL007', 'SQL009', 'SQL010']);

export function IndexReviewPanel(props: Props) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => { if (props.requested) setOpen(true); }, [props.requested]);
  return <details open={open} className="report-group index-review" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>인덱스 설계 분석</summary>
    {open && <IndexReview {...props} />}
  </details>;
}

function Pager({ label, page, count, onPage }: { label: string; page: number; count: number; onPage: (page: number) => void }) {
  if (count <= pageSize) return null;
  return <div className="plan-pages index-pages">
    <button type="button" disabled={page <= 0} onClick={() => onPage(page - 1)}>이전 {label}</button>
    <span aria-live="polite">{page * pageSize + 1}–{Math.min((page + 1) * pageSize, count)} / {count}</span>
    <button type="button" disabled={(page + 1) * pageSize >= count} onClick={() => onPage(page + 1)}>다음 {label}</button>
  </div>;
}

function targetLabel(item: IndexProposal) {
  return item.target?.join(' / ') ?? '대상 확인 보류';
}
function position(item: IndexProposal) {
  return '배치 ' + item.statement.batch + ' · 문장 ' + item.statement.id +
    (item.plan ? ' · QueryPlan ' + item.plan.planIndex : '') +
    (item.group ? ' · 그룹 ' + item.group.groupIndex : '') +
    (item.raw.review ? ' · 제안 ' + item.raw.review.suggestionIndex : '');
}

export function DraftControls({ item, build, onAssessment }: { item: IndexProposal; build: string | null;
  onAssessment?: (key: string, value: SchemaIndexAssessment) => void }) {
  const [draft, setDraft] = useState<SchemaIndexAssessment['draft']>(null);
  const schema = useSchema()?.active;
  const compareSchema = !!schema && canCompareSchemaIndex(item.raw);
  const [assessment, setAssessment] = useState<SchemaIndexAssessment>();
  const [reviewError, setReviewError] = useState(false);
  useEffect(() => {
    if (!schema || !compareSchema) return;
    const request = new AbortController();
    void schemaIndexRequest(schema, build, item.raw, false, request.signal).then(value => {
      if (!request.signal.aborted) {
        setAssessment(value);
        onAssessment?.(item.key, value);
      }
    }, () => { if (!request.signal.aborted) setReviewError(true); });
    return () => request.abort();
  }, [schema, compareSchema, build, item.key, item.raw, onAssessment]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function generate() {
    if (item.hold || schema && (!assessment || assessment.state !== 'bound' || assessment.holdReason)) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setDraft(null);
    setStatus('');
    try {
      const checked = schema ? await schemaIndexRequest(schema, build, item.raw, true, request.signal) : null;
      const next = checked ? checked.draft : await generateIndexDraft(item.raw, build, request.signal);
      if (!request.signal.aborted) {
        setDraft(next);
        setStatus(schemaIndexHold(checked?.holdReason ?? next?.holdReason) ?? 'ScriptDom 구문 검증 완료');
      }
    } catch {
      if (!request.signal.aborted) setStatus('검토용 SQL을 가져오지 못했습니다.');
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  async function copy() {
    if (!draft?.sql) return;
    try {
      await navigator.clipboard.writeText(draft.sql);
      setStatus('검토용 SQL을 복사했습니다.');
    } catch { setStatus('클립보드에 복사하지 못했습니다.'); }
  }
  return <section aria-label="검토용 인덱스 SQL">
    <h5>검토용 인덱스 SQL</h5>
    <p>대상 DB · {item.target?.[0] ?? '확인 보류'} · 실행 전에 연결 대상과 인덱스명 충돌을 확인하세요.</p>
    <p>Equality → Inequality 순으로 구성하고, 역할 안에서는 XML 기록 순서를 사용합니다. 최적 Key 순서는 미확인입니다.</p>
    {compareSchema ? <IndexSchemaEvidence assessment={assessment} failed={reviewError} /> :
      <p>기존 인덱스 정의·자료형·Key 바이트·계산 열·저장 방식·인덱스명·권한·저장 공간은 미확인입니다.</p>}
    {item.duplicates > 0 && <p>같은 역할의 확인된 중복 {item.duplicates}개는 초안에서 한 번만 사용합니다. 원본은 아래 컬럼 구성에 표시됩니다.</p>}
    <button type="button" disabled={busy || item.hold !== null || !!schema && (!assessment || assessment.state !== 'bound' || !!assessment.holdReason)} onClick={() => void generate()}>검토용 SQL 생성</button>
    {item.hold && <p>생성 보류 · {indexHoldLabels[item.hold]}</p>}
    <p role="status">{status}</p>
    {draft?.sql && <>
      <p>초안에 적용한 Key 컬럼 상한 {draft.keyLimit}개</p>
      <pre className="index-draft"><code>{draft.sql}</code></pre>
      <button type="button" onClick={() => void copy()}>검토용 SQL 복사</button>
    </>}
  </section>;
}

function ProposalDetails({ item, model, build, navigate, linked }: {
  item: IndexProposal; model: IndexAnalysis; build: string | null; navigate: Props['navigate']; linked?: PlanDiagnosticLink;
}) {
  const schemaRevision = useSchema()?.revision;
  const members = item.compositionKey ? model.compositions.get(item.compositionKey)?.length ?? 0 : 0;
  const access = model.accessByTarget.get(item.plan?.planKey + '/' + item.raw.review?.targetToken) ?? [];
  const [accessPage, setAccessPage] = useState(0);
  const columnGroups = item.raw.review?.columnGroups ?? indexRoles.map((role, index) => ({
    usage: role, columns: [item.raw.equality, item.raw.inequality, item.raw.include][index].map(name => ({ name, columnId: null })),
  }));
  return <>
    <p>{position(item)} · 동일한 컬럼 구성을 가진 Missing Index 제안 {members}건</p>
    <p>Impact · {item.group?.impact == null ? item.group?.impactStatus === 'invalid' ? '유효 범위 밖 또는 형식 오류' : '미기록'
      : item.group.impact + '% · 그룹 공통 기록 · 소속 제안 ' + item.group.suggestionCount + '개'}</p>
    <h5>XML 원본 컬럼 순서</h5>
    <dl>{columnGroups.map((group, i) => <div key={i}>
      <dt>{group.usage ? roleLabels[group.usage] : '지원하지 않는 컬럼 역할'}</dt>
      <dd>{group.columns.map(column => (column.name ?? '이름 미기록') +
        (column.columnId == null ? '' : ' (' + column.columnId + ')')).join(', ') || '미기록'}</dd>
    </div>)}</dl>
    {item.plan && <button type="button" onClick={() => navigate({ statementId: item.statement.id, planKey: item.plan!.planKey })}>QueryPlan 범위로 이동</button>}
    <h5>같은 QueryPlan·대상에서 관측된 접근 {access.length}개</h5>
    <ul>{access.slice(accessPage * pageSize, (accessPage + 1) * pageSize).map(row => <li key={row.op.operatorKey}>
      <button type="button" onClick={() => navigate({ statementId: row.statement.id, planKey: row.plan.planKey, operatorKey: row.op.operatorKey })}>
        {row.op.category} · NodeId {row.op.nodeId ?? '미기록'} · 연산자 이동
      </button>
    </li>)}</ul>
    <Pager label="관련 접근" page={accessPage} count={access.length} onPage={setAccessPage} />
    {linked?.some(link => link.counts.some(rule => relevantRules.has(rule.rule))) && <p>
      같은 Statement의 연결된 정적 검토 · {linked.flatMap(link => link.counts.filter(rule => relevantRules.has(rule.rule))
        .map(rule => rule.rule + ' ' + rule.count + '개')).join(' · ')} · 조건과 인덱스 효과는 별도 검증이 필요합니다.
    </p>}
    <DraftControls key={schemaRevision} item={item} build={build} />
  </>;
}

function columnEvidence(entry?: IndexAccessColumns) {
  return entry ? `같은 객체 ${entry.local} · 다른 객체/별칭 ${entry.otherObject} · 바인딩 미확인 ${entry.unresolved} · 계산/변환 ${entry.computed}` +
    (entry.complex ? ' · 복합 구조' : '') : '미기록';
}

function AccessDetails({ entry, navigate }: { entry: IndexAccess; navigate: Props['navigate'] }) {
  const runtime = accessRuntime(entry);
  const scope = entry.evidence;
  const num = (text: string | null | undefined) => text ?? '미기록';
  const metric = (item: typeof runtime.logical, unit: string) => item.value == null ? '미기록' :
    item.value + ' ' + unit + (item.rank ? ' · 선택 QueryPlan ' + item.rank + '위' : '') +
    (item.hold ? ' · 비교 보류 · ' + holdLabels[item.hold] : '');
  return <>
    <p>{scope?.objectRecorded ? '완전한 대상 객체 기록' : '대상 객체 일부 미기록 또는 불명확'} ·
      {' '}{scope?.indexRecorded ? '사용 인덱스 속성 기록 있음' : '사용 인덱스 미기록'}{scope?.aliasRecorded ? ' · 별칭 존재' : ''}</p>
    <dl>
      <dt>실제 실행 횟수</dt><dd>{metric(runtime.executions, '회')}</dd>
      <dt>논리적 읽기</dt><dd>{metric(runtime.logical, '페이지')}</dd>
      <dt>물리적 읽기</dt><dd>{metric(runtime.physical, '페이지')}</dd>
      <dt>Phase 10-C 작업자 행 기록</dt><dd>읽은 행 {num(runtime.readRows)} · 반환 행 {num(runtime.actualRows)}
        {runtime.returnedPercent !== undefined && ' · 반환 비율 ' + runtime.returnedPercent + '%'}</dd>
      <dt>OutputList</dt><dd>{columnEvidence(scope?.output)}</dd>
      <dt>잔여 Predicate</dt><dd>{columnEvidence(scope?.residual)}</dd>
      <dt>Seek Predicate의 범위 컬럼</dt><dd>{columnEvidence(scope?.seek)}</dd>
    </dl>
    {[scope?.output, scope?.residual, scope?.seek].some(value => value?.proposalColumnIds?.length) && <p>
      제안과 정확히 연결된 ColumnId · {[
        ['OutputList', scope?.output], ['Predicate', scope?.residual], ['Seek', scope?.seek],
      ].flatMap(([label, value]) => typeof value !== 'string' && value?.proposalColumnIds?.length ?
        [label + ' ' + value.proposalColumnIds.join(', ')] : []).join(' · ')}
    </p>}
    <p>관련 PLAN 근거 · {runtime.diagnosticRules.join(', ') || '없음'}
      {runtime.lookup?.parentNestedLoopsKey ? ' · Nested Loops 직접 하위 입력' : ''}</p>
    <p>같은 범위·객체의 Missing Index 제안 {entry.related.length}개 · 구조와 접근량을 기존 인덱스와 함께 검토하세요.</p>
    {!entry.related.length && <p>현재 근거에서 구체적인 SQL 초안 생성을 보류합니다.</p>}
    <button type="button" onClick={() => navigate({ statementId: entry.statement.id, planKey: entry.plan.planKey,
      operatorKey: entry.op.operatorKey })}>접근 연산자 상세로 이동</button>
  </>;
}

function AccessList({ model, requested, navigate }: { model: IndexAnalysis; requested?: { key?: string }; navigate: Props['navigate'] }) {
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string>();
  useLayoutEffect(() => {
    if (!requested?.key) return;
    const index = model.access.findIndex(row => row.op.operatorKey === requested.key);
    if (index >= 0) {
      setOpen(requested.key);
      setPage(Math.floor(index / pageSize));
    }
  }, [requested, model]);
  return <section aria-label="인덱스 접근 근거 목록">
    <h4>접근 근거 · Lookup {model.accessCounts.lookup} · Scan {model.accessCounts.scan} · Seek {model.accessCounts.seek}</h4>
    {model.access.slice(page * pageSize, (page + 1) * pageSize).map(row => <article className="index-card" key={row.op.operatorKey}>
      <button type="button" aria-expanded={open === row.op.operatorKey} onClick={() =>
        setOpen(open === row.op.operatorKey ? undefined : row.op.operatorKey)}>
        {row.op.category} · 문장 {row.statement.id} · QueryPlan {row.plan.planIndex} · NodeId {row.op.nodeId ?? '미기록'}
      </button>
      {open === row.op.operatorKey && <AccessDetails entry={row} navigate={navigate} />}
    </article>)}
    <Pager label="접근 근거" page={page} count={model.access.length} onPage={setPage} />
  </section>;
}

function IndexReview({ result, requested, navigate, linkedDiagnostics }: Props) {
  const [scope, setScope] = useState(requested?.statementId);
  const statements = useMemo(() => scope === undefined ? result.statements : result.statements.filter(row => row.id === scope),
    [result, scope]);
  const model = analyzeIndexes(statements, result.planInformation.build);
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<'proposals' | 'access' | 'relationships'>('proposals');
  const [table, setTable] = useState('');
  const [filter, setFilter] = useState('all');
  const [order, setOrder] = useState('source');
  const [page, setPage] = useState(0);
  const [opened, setOpened] = useState<string>();
  const [relationPage, setRelationPage] = useState(0);
  useLayoutEffect(() => {
    setScope(requested?.statementId);
    if (requested) {
      setView(requested.key ? 'access' : 'proposals');
      setPage(0); setTable(''); setFilter('all'); setOrder('source'); setOpened(undefined);
      heading.current?.focus();
    }
  }, [requested]);
  useLayoutEffect(() => {
    if (!requested?.proposal || scope !== requested.statementId) return;
    const index = model.proposals.findIndex(item => item.key === requested.proposal);
    if (index < 0) return;
    setPage(Math.floor(index / pageSize));
    setOpened(requested.proposal);
  }, [model, requested, scope]);
  const shown = useMemo(() => {
    const rows = model.proposals.filter(item => (!table || item.targetKey === table) && (
      filter === 'all' || filter === 'lookup' && item.hasLookup || filter === 'ready' && item.hold === null ||
      filter === 'held' && item.hold !== null || filter === 'same' && item.compositionKey &&
        (model.compositions.get(item.compositionKey)?.length ?? 0) > 1));
    if (order === 'impact') rows.sort((a, b) => (b.raw.estimatedImpact ?? -1) - (a.raw.estimatedImpact ?? -1));
    return rows;
  }, [model, table, filter, order]);
  function resetPage() { setPage(0); setOpened(undefined); }
  return <section aria-label="인덱스 후보 검토">
    <h3 ref={heading} tabIndex={-1}>인덱스 후보 검토</h3>
    {scope !== undefined && <p>연결된 계획 문장 {scope}의 근거만 표시합니다. <button type="button" onClick={() => {
      setScope(undefined); setTable(''); resetPage();
    }}>모든 계획 문장 보기</button></p>}
    <p>원본 제안 {model.proposals.length}개 · XML 그룹 {model.groups}개 · 확인된 대상 {model.targets.size}개
      {' · '}동일 구성 그룹 {repeatedCompositions(model)}개 · 유사 관계 {model.relationshipTotal}개</p>
    <p>검토용 SQL 생성 가능 {model.eligible}개 · 생성 보류 {model.proposals.length - model.eligible}개 ·
      {' '}그룹 Impact {model.impactRange ? model.impactRange.join('–') + '%' : '미기록'}</p>
    <p>Impact는 XML 그룹의 컴파일 시 추정치입니다. 실제 성능, 기존 인덱스와 쓰기 비용을 따로 확인하세요.</p>
    <div className="plan-view-modes" role="group" aria-label="인덱스 분석 보기">
      <button type="button" aria-pressed={view === 'proposals'} onClick={() => setView('proposals')}>원본 제안</button>
      <button type="button" aria-pressed={view === 'access'} onClick={() => setView('access')}>접근 근거</button>
      <button type="button" aria-pressed={view === 'relationships'} onClick={() => setView('relationships')}>유사 관계</button>
    </div>
    {view === 'proposals' && <>
      <div className="report-field-grid">
        <label>대상 테이블 <select value={table} onChange={event => { setTable(event.target.value); resetPage(); }}>
          <option value="">모든 대상</option>{[...model.targets].map(([key, value]) => <option key={key} value={key}>{value.join(' / ')}</option>)}
        </select></label>
        <label>제안 유형 <select value={filter} onChange={event => { setFilter(event.target.value); resetPage(); }}>
          <option value="all">모든 제안</option><option value="same">동일 구성 그룹</option>
          <option value="lookup">Lookup 관측</option><option value="ready">초안 생성 가능</option><option value="held">초안 생성 보류</option>
        </select></label>
        <label>제안 정렬 <select value={order} onChange={event => { setOrder(event.target.value); resetPage(); }}>
          <option value="source">XML 기록 순서</option><option value="impact">그룹 Impact 내림차순</option>
        </select></label>
      </div>
      <p aria-live="polite">표시 대상 {shown.length}개</p>
      {shown.slice(page * pageSize, (page + 1) * pageSize).map(item => <article className="index-card" key={item.key}>
        <strong>{targetLabel(item)}</strong>
        <p>{position(item)} · {item.raw.estimatedImpact == null ? 'Impact 미기록 또는 유효하지 않음' : '그룹 Impact ' + item.raw.estimatedImpact + '%'}
          {' · '}{item.hold ? '초안 보류' : '초안 검토 가능'}{item.hasLookup ? ' · Lookup 관측' : ''}</p>
        <button type="button" aria-expanded={opened === item.key} onClick={() => setOpened(opened === item.key ? undefined : item.key)}>
          제안 상세 보기
        </button>
        {opened === item.key && <ProposalDetails item={item} model={model} build={result.planInformation.build} navigate={navigate}
          linked={linkedDiagnostics?.get(item.statement.statementKey ?? '')} />}
      </article>)}
      <Pager label="인덱스 제안" page={page} count={shown.length} onPage={setPage} />
    </>}
    {view === 'access' && <AccessList model={model} navigate={navigate} requested={requested} />}
    {view === 'relationships' && <section aria-label="인덱스 유사 관계 목록">
      <p>같은 파일과 대상의 원본 구성만 대조합니다. 실제 대체 가능성과 기존 인덱스는 미확인입니다.</p>
      <ul>{Object.entries(model.relationshipCounts).map(([kind, count]) => <li key={kind}>
        {relationshipLabels[kind as keyof typeof relationshipLabels]} {count}개</li>)}</ul>
      {model.unreviewedPairs > 0 && <p>비교 한도로 미검토한 구성 쌍 {model.unreviewedPairs}개</p>}
      {model.possiblePairs > 0 && <p>가능한 구성 쌍 {model.possiblePairs}개 · 검토 {model.reviewedPairs}개 · 대상 외 {model.ineligiblePairs}개</p>}
      {model.relationshipTotal > model.relationships.length && <p>관계 상세는 처음 {model.relationships.length}개를 표시합니다.</p>}
      {model.relationships.slice(relationPage * pageSize, (relationPage + 1) * pageSize).map(row =>
        <article className="index-card" key={row.left.key + '/' + row.right.key}>
          <strong>{relationshipLabels[row.kind]}</strong>
          <p>{targetLabel(row.left)} · {position(row.left)} ↔ {position(row.right)}</p>
          <p>공통 {row.common.join(', ') || '없음'} · 왼쪽만 {row.leftOnly.join(', ') || '없음'}
            {' · 오른쪽만 '}{row.rightOnly.join(', ') || '없음'}</p>
        </article>)}
      <Pager label="유사 관계" page={relationPage} count={model.relationships.length} onPage={setRelationPage} />
    </section>}
    <h4>인덱스 적용 전 검증</h4>
    <ul>{indexGuide.map(text => <li key={text}>{text}</li>)}</ul>
  </section>;
}
