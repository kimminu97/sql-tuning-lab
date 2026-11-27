import { useEffect, useMemo, useRef, useState } from 'react';
import type { Finding, SqlRange } from '../types/analysis';
import type { ProcedureStructure, StructureObject, StructureReference, StructureStatement } from '../types/structure';
import {
  callLabels, controlLabels, flagLabels, inScope, objectLabels, objectUsage, referenceLabels, reviewGuide,
  statementLabels, structureIndex, structureLimitations, summarizeStructure,
} from '../procedureStructure';
import { ProcedureFlowGraph, StructurePager } from './ProcedureFlowGraph';
import type { PlanStatement } from '../api/executionPlanApi';

type Tab = 'statements' | 'tree' | 'objects' | 'reviews' | 'flow';
type PlanDestination = 'plan' | 'bottleneck' | 'index';
type PlanLink = { kind: 'automatic' | 'manual'; plan: PlanStatement };
const tabs: { id: Tab; label: string }[] = [
  { id: 'statements', label: '문장 목록' }, { id: 'tree', label: '문장 트리' }, { id: 'objects', label: '객체 및 임시 객체' },
  { id: 'reviews', label: '구조 검토 후보' }, { id: 'flow', label: '데이터 흐름' },
];
const limit = 25;
const localKinds = new Set(['local-temp', 'global-temp', 'table-variable', 'table-parameter', 'cte']);
const statementName = (item: StructureStatement) => `문장 ${item.lexicalOrder} · ${statementLabels[item.kind] ?? '기타 문장'}`;
const position = (range: SqlRange) => `${range.startLine}:${range.startColumn}`;

export function ProcedureStructurePanel({ model, findings, onLocate, requested, matchingPlan, openPlan }: {
  model: ProcedureStructure; findings: Finding[]; onLocate: (range: SqlRange) => void; requested?: { key: string };
  matchingPlan: (key: string) => PlanLink | undefined; openPlan: (key: string, destination: PlanDestination) => void;
}) {
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!requested) return;
    setOpen(true);
    heading.current?.focus();
  }, [requested]);
  return <section className="panel procedure-panel" aria-labelledby="procedure-heading">
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary id="procedure-heading" ref={heading} tabIndex={0}>프로시저 구조 분석</summary>
      {open && <ProcedureWorkspace model={model} findings={findings} onLocate={onLocate} requested={requested}
        matchingPlan={matchingPlan} openPlan={openPlan} />}
    </details>
  </section>;
}

function ProcedureWorkspace({ model, findings, onLocate, requested, matchingPlan, openPlan }: {
  model: ProcedureStructure; findings: Finding[]; onLocate: (range: SqlRange) => void; requested?: { key: string };
  matchingPlan: (key: string) => PlanLink | undefined; openPlan: (key: string, destination: PlanDestination) => void;
}) {
  const index = useMemo(() => structureIndex(model), [model]);
  const [scope, setScope] = useState('script');
  const [tab, setTab] = useState<Tab>('statements');
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<string>();
  const [objectSelection, setObjectSelection] = useState<string>();
  const [objectKind, setObjectKind] = useState('');
  const [role, setRole] = useState('');
  const [treeParent, setTreeParent] = useState('');
  const [flowSelection, setFlowFilter] = useState('');
  const flowFilter = flowSelection === selection || flowSelection === objectSelection ? flowSelection : '';
  const statements = useMemo(() => model.statements.filter(item => inScope(item, scope)), [model, scope]);
  const loopMembers = useMemo(() => {
    const members = new Map<string, StructureStatement[]>();
    for (const item of model.statements) for (const frame of item.context) if (frame.kind === 'while') {
      const group = members.get(frame.statementKey);
      if (group) group.push(item); else members.set(frame.statementKey, [item]);
    }
    return members;
  }, [model]);
  const graphActors = useMemo(() => new Set([...index.statements.keys(), ...index.queries.keys()]), [index]);
  const visibleKeys = useMemo(() => new Set(statements.map(item => item.key)), [statements]);
  const scopeNames = useMemo(() => new Map(model.scopes.map(item => [item.key,
    item.kind === 'procedure' ? `프로시저 ${item.name ?? item.key}` : item.kind === 'batch' ? item.key : '전체 스크립트',
  ])), [model]);
  const totals = useMemo(() => summarizeStructure(model, scope), [model, scope]);
  const objects = useMemo(() => model.objects.filter(object => !objectKind || object.kind === objectKind ||
    objectKind === 'local' && localKinds.has(object.kind)).filter(object => scope === 'script' && !role ||
    index.refsByObject.get(object.key)?.some(ref => visibleKeys.has(ref.statementKey) && (!role || ref.role === role))),
  [index, model, objectKind, role, scope, visibleKeys]);
  const reviews = useMemo(() => model.reviews.filter(review => review.statementKeys.some(key => visibleKeys.has(key))), [model, visibleKeys]);
  const queries = useMemo(() => {
    const grouped = new Map<string, typeof model.queries>();
    for (const query of model.queries) {
      const group = grouped.get(query.statementKey);
      if (group) group.push(query); else grouped.set(query.statementKey, [query]);
    }
    return grouped;
  }, [model]);
  const edges = useMemo(() => tab === 'flow' ? model.edges.filter(edge => visibleKeys.has(edge.statementKey) &&
    (!flowFilter || edge.statementKey === flowFilter || edge.from === flowFilter || edge.to === flowFilter)) : [],
  [model, tab, flowFilter, visibleKeys]);
  const shown = selection ? index.statements.get(selection) : undefined;
  const activeObject = objectSelection ? index.objects.get(objectSelection) : undefined;
  const activePlan = shown?.linkStatementKey ? matchingPlan(shown.linkStatementKey) : undefined;
  useEffect(() => {
    if (requested && index.statements.has(requested.key)) {
      const item = index.statements.get(requested.key)!;
      setScope('script');
      setTab('statements');
      setSelection(item.key);
      setPage(Math.floor((item.lexicalOrder - 1) / limit));
    }
  }, [index, requested]);

  function changeTab(id: Tab) { setTab(id); setPage(0); }
  function locate(item: StructureStatement) { setSelection(item.key); onLocate(item.range); }
  function goToStatement(key: string) {
    const item = index.statements.get(key);
    if (!item) return;
    changeTab('statements');
    setPage(Math.floor(Math.max(0, statements.indexOf(item)) / limit));
    locate(item);
  }
  function pickScope(value: string) {
    setScope(value); setSelection(undefined); setObjectSelection(undefined); setFlowFilter(''); setTreeParent(''); setPage(0);
    setObjectKind(''); setRole('');
  }
  function label(key: string) {
    const statement = index.statements.get(key);
    if (statement) return statementName(statement);
    const object = index.objects.get(key);
    if (object) return object.name ?? objectLabels[object.kind];
    const query = index.queries.get(key);
    if (query) return `${query.kind === 'cte-definition' ? 'CTE 정의' : '쿼리 블록'} · ${position(query.range)}`;
    return key.startsWith('result-') ? '결과 반환 가능' : '범위 미확인';
  }
  function nodeType(key: string) {
    const object = index.objects.get(key);
    if (object) return objectLabels[object.kind];
    if (index.statements.has(key)) return '문장';
    if (index.queries.has(key)) return 'CTE 정의';
    return '결과';
  }
  function followNode(key: string) {
    if (index.statements.has(key)) goToStatement(key);
    else if (index.objects.has(key)) { changeTab('objects'); setObjectKind(''); setRole(''); setObjectSelection(key); }
    else if (index.queries.has(key)) onLocate(index.queries.get(key)!.range);
    else if (key.startsWith('result-')) goToStatement(key.slice(7));
  }
  const treeRows = statements.filter(item => treeParent ? item.parentStatementKey === treeParent :
    !item.parentStatementKey || !visibleKeys.has(item.parentStatementKey));
  return <div className="analysis-body structure-workspace">
    <label>구조 분석 범위 <select value={scope} onChange={event => pickScope(event.target.value)}>
      {model.scopes.map(item => <option key={item.key} value={item.key}>{scopeNames.get(item.key)}</option>)}
    </select></label>
    <dl className="structure-totals">
      {([
        ['Batch', totals.batches], ['프로시저 정의', totals.procedures], ['문장 노드', totals.statementCount],
        ['데이터 문장', totals.dataStatements], ['제어 문장', totals.controlStatements], ['컨테이너', totals.containers],
        ['쿼리 블록', totals.queryBlocks], ['참조 객체', totals.objectCount], ['읽기 참조 위치', totals.readPositions],
        ['쓰기 대상 문장', totals.writeStatements], ['임시 테이블', (totals.objects['local-temp'] ?? 0) + (totals.objects['global-temp'] ?? 0)],
        ['테이블 변수', totals.objects['table-variable'] ?? 0], ['CTE', totals.objects.cte ?? 0], ['반복문', totals.loopCount],
        ['커서 정의', totals.cursorDefinitions], ['동적 호출', totals.dynamicCalls],
        ['구조 검토 후보', totals.reviewCount], ['보류 표시 문장·객체', totals.holds],
      ] as const).map(([name, count]) => <div key={name}><dt>{name}</dt><dd>{count}</dd></div>)}
    </dl>
    <div className="plan-view-modes" role="group" aria-label="프로시저 구조 보기">
      {tabs.map(item => <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => changeTab(item.id)}>{item.label}</button>)}
    </div>
    {(tab === 'statements' || tab === 'tree') && <>
      {tab === 'tree' && treeParent && <button type="button" onClick={() => {
        setTreeParent(index.statements.get(treeParent)?.parentStatementKey ?? ''); setPage(0);
      }}>상위 문장 보기</button>}
      <ul className="structure-rows" aria-label={tab === 'tree' ? '문장 계층' : '구조 문장 목록'}>
        {(tab === 'tree' ? treeRows : statements).slice(page * limit, (page + 1) * limit).map(item => {
          const children = index.children.get(item.key)?.length ?? 0;
          return <li key={item.key}><button type="button" aria-current={selection === item.key || undefined}
            onClick={() => locate(item)}>{statementName(item)}</button>
            {' · '}{position(item.range)}{item.context.length > 0 && ` · ${item.context.map(frame => controlLabels[frame.kind]).join(' › ')}`}
            {tab === 'tree' && children > 0 && <button type="button" onClick={() => { setTreeParent(item.key); setPage(0); }}>
              하위 문장 {children}개 보기</button>}</li>;
        })}
      </ul>
      <StructurePager count={tab === 'tree' ? treeRows.length : statements.length} page={page} setPage={setPage} />
      {shown && <div key={shown.key} className="structure-detail" aria-label="선택한 문장 상세">
        <h3>{statementName(shown)}</h3>
        {shown.parentStatementKey && <button type="button" onClick={() => goToStatement(shown.parentStatementKey!)}>부모 {label(shown.parentStatementKey)}</button>}
        {shown.role === 'unsupported' && <p>ScriptDom 유형 · {shown.kind}</p>}
        <p>원문 깊이 {shown.depth} · 쿼리 블록 {queries.get(shown.key)?.length ?? 0}개
          {shown.possibleResult && ' · 결과 반환 가능'}{shown.callKind && ` · ${callLabels[shown.callKind]}`}</p>
        {shown.condition && <button type="button" onClick={() => onLocate(shown.condition!)}>조건식 위치</button>}
        {shown.context.length > 0 && <ul>{shown.context.map(frame => <li key={frame.statementKey}>
          <button type="button" onClick={() => goToStatement(frame.statementKey)}>{controlLabels[frame.kind]} · {label(frame.statementKey)}</button>
        </li>)}</ul>}
        <Notes flags={shown.flags} />
        {shown.modifiedColumns && <details><summary>UPDATE 대상 컬럼 기록</summary>
          <PagedColumns columns={shown.modifiedColumns.map(name => ({ name, type: null }))} />
        </details>}
        {shown.kind === 'WhileStatement' && <details><summary>WHILE 내부 문장 {loopMembers.get(shown.key)?.length ?? 0}개</summary>
          <p>실제 반복과 문장 실행 횟수는 미확인입니다.</p>
          <ReviewStatements keys={(loopMembers.get(shown.key) ?? []).map(item => item.key)} label={label} goTo={goToStatement} />
        </details>}
        <ReferenceRows rows={index.refsByStatement.get(shown.key) ?? []} label={label} onLocate={onLocate} />
        <details><summary>쿼리 블록 범위</summary><RangeRows rows={queries.get(shown.key) ?? []} onLocate={onLocate} /></details>
        <details><summary>관련 SQL 진단 {shown.findingIndexes.length}개</summary>
          <RangeRows rows={shown.findingIndexes.map(id => ({ kind: findings[id]?.ruleId, range: findings[id] })).filter(item => item.range)}
            onLocate={onLocate} /></details>
        {activePlan && shown.linkStatementKey && <LinkedPlan key={activePlan.plan.statementKey} link={activePlan}
          open={destination => openPlan(shown.linkStatementKey!, destination)} />}
      </div>}
    </>}
    {tab === 'objects' && <>
      <div className="structure-filters">
        <label>객체 유형 <select value={objectKind} onChange={event => { setObjectKind(event.target.value); setPage(0); setObjectSelection(undefined); }}>
          <option value="">모든 유형</option><option value="local">임시 객체·변수·CTE</option>
          {Object.entries(objectLabels).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
        </select></label>
        <label>참조 역할 <select value={role} onChange={event => { setRole(event.target.value); setPage(0); setObjectSelection(undefined); }}>
          <option value="">모든 역할</option>
          {Object.entries(referenceLabels).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
        </select></label>
      </div>
      <p>{objects.length}개 객체</p>
      <ul className="structure-rows">{objects.slice(page * limit, (page + 1) * limit).map(object => <li key={object.key}>
        <button type="button" aria-current={objectSelection === object.key || undefined} onClick={() => setObjectSelection(object.key)}>{label(object.key)}</button>
        {' · '}{objectLabels[object.kind]}</li>)}</ul>
      <StructurePager count={objects.length} page={page} setPage={setPage} />
      {activeObject && <ObjectDetails key={activeObject.key} object={activeObject} label={label} scopeName={scopeNames.get(activeObject.scopeKey)}
        rows={(index.refsByObject.get(activeObject.key) ?? []).filter(ref => visibleKeys.has(ref.statementKey))}
        onLocate={onLocate} goTo={goToStatement} statements={index.statements} />}
    </>}
    {tab === 'reviews' && <>
      <p>후보는 정적 검토 항목입니다. 실제 성능 미측정 · 독립적인 문제 개수로 해석할 수 없습니다.</p>
      {!reviews.length && <p>이 범위의 구조 검토 후보가 없습니다.</p>}
      <ul className="structure-rows">{reviews.slice(page * limit, (page + 1) * limit).map((review, i) => {
        const guide = reviewGuide[review.kind];
        if (!guide) return null;
        return <li key={i}><details><summary>{guide.title} · 근거 {review.evidenceCount}개</summary>
          <p>{scopeNames.get(review.scopeKey)}{review.objectKey && ` · ${label(review.objectKey)}`}</p>
          <p>구조 개선 가이드 · 실제 성능 미측정</p>
          <p>{guide.steps}</p><p>{guide.risk}</p>
          <p>관련 SQL 진단 {new Set(review.statementKeys.flatMap(key => index.statements.get(key)?.findingIndexes ?? [])).size}개 · 문장 상세에서 위치와 기존 계획 근거를 확인하세요.</p>
          <ReviewStatements keys={review.statementKeys.filter(key => visibleKeys.has(key))} label={label} goTo={goToStatement} />
        </details></li>;
      })}</ul>
      <StructurePager count={reviews.length} page={page} setPage={setPage} />
    </>}
    {tab === 'flow' && <>
      <label>관계 범위 <select value={flowFilter} onChange={event => setFlowFilter(event.target.value)}>
        <option value="">현재 범위의 전체 관계</option>
        {shown && <option value={shown.key}>{statementName(shown)}</option>}
        {activeObject && <option value={activeObject.key}>{label(activeObject.key)}</option>}
      </select></label>
      <p>문장이나 객체를 먼저 선택하면 해당 노드로 관계를 좁힐 수 있습니다.</p>
      <ProcedureFlowGraph key={scope + flowFilter} edges={edges} actorsByKey={graphActors} label={label} nodeType={nodeType} navigate={followNode} />
    </>}
    <details><summary>구조 해석의 한계</summary><ul>{structureLimitations.map(text => <li key={text}>{text}</li>)}</ul></details>
  </div>;
}

function Notes({ flags }: { flags: string[] }) {
  return flags.length > 0 && <ul>{flags.map(flag => <li key={flag}>{flagLabels[flag] ?? flag}</li>)}</ul>;
}

function ReviewStatements({ keys, label, goTo }: { keys: string[]; label: (key: string) => string; goTo: (key: string) => void }) {
  const [page, setPage] = useState(0);
  return <><ul>{keys.slice(page * limit, (page + 1) * limit).map(key =>
    <li key={key}><button type="button" onClick={() => goTo(key)}>{label(key)}</button></li>)}</ul>
    <StructurePager count={keys.length} page={page} setPage={setPage} /></>;
}

function RangeRows({ rows, onLocate }: { rows: { kind?: string; range: SqlRange }[]; onLocate: (range: SqlRange) => void }) {
  const [page, setPage] = useState(0);
  return <><ul>{rows.slice(page * limit, (page + 1) * limit).map(({ kind, range }, i) =>
    <li key={i}><button type="button" onClick={() => onLocate(range)}>{kind} · {position(range)}</button></li>)}</ul>
    <StructurePager count={rows.length} page={page} setPage={setPage} /></>;
}

function ReferenceRows({ rows, label, onLocate, goTo, statements }: {
  rows: StructureReference[]; label: (key: string) => string; onLocate: (range: SqlRange) => void; goTo?: (key: string) => void;
  statements?: Map<string, StructureStatement>;
}) {
  const [page, setPage] = useState(0);
  return <><ul className="structure-rows">{rows.slice(page * limit, (page + 1) * limit).map((item, i) =>
    <li key={i}><button type="button" onClick={() => onLocate(item.range)}>
      {referenceLabels[item.role]} · {label(item.objectKey)} · {position(item.range)}
    </button>{item.alias && ` · 별칭 ${item.alias}`}
      {statements?.get(item.statementKey)?.context.map(frame => ' · ' + controlLabels[frame.kind]).join('')}
      {goTo && <button type="button" onClick={() => goTo(item.statementKey)}>{label(item.statementKey)}</button>}</li>)}</ul>
    <StructurePager count={rows.length} page={page} setPage={setPage} /></>;
}

function ObjectDetails({ object, label, scopeName, rows, onLocate, goTo, statements }: {
  object: StructureObject; label: (key: string) => string; scopeName?: string; rows: StructureReference[];
  onLocate: (range: SqlRange) => void; goTo: (key: string) => void; statements: Map<string, StructureStatement>;
}) {
  const usage = objectUsage(rows);
  return <div className="structure-detail">
    <h3>{label(object.key)} · {objectLabels[object.kind]}</h3>
    {scopeName && <p>식별 범위 · {scopeName}</p>}
    <p>읽기 위치 {usage.readPositions}곳 · 읽기 문장 {usage.readStatements}개</p>
    <ul>{Array.from(usage.roles, ([role, scopes]) => <li key={role}>{referenceLabels[role]} · 문장 {scopes.size}개</li>)}</ul>
    <Notes flags={object.flags} />
    {object.columns && <details><summary>선언 속성</summary>
      <p>제약 {object.constraints}개 · 인덱스 선언 {object.declaredIndexes}개</p>
      <PagedColumns columns={object.columns} />
    </details>}
    {object.cursorOptions && <p>커서 옵션 · {object.cursorOptions.join(', ') || '명시된 옵션 없음'}</p>}
    <ReferenceRows rows={rows} label={label} onLocate={onLocate} goTo={goTo} statements={statements} />
  </div>;
}

function PagedColumns({ columns }: { columns: NonNullable<StructureObject['columns']> }) {
  const [page, setPage] = useState(0);
  return <><ul>{columns.slice(page * limit, (page + 1) * limit).map((column, i) =>
    <li key={i}>{column.name} · {column.type ?? '형식 미확인'}</li>)}</ul>
    <StructurePager count={columns.length} page={page} setPage={setPage} /></>;
}

function LinkedPlan({ link, open }: { link: PlanLink; open: (destination: PlanDestination) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const plan = link.plan;
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>연결된 실행계획 근거 · {link.kind === 'manual' ? '사용자 확인' : '기존 자동 연결'}</summary>
    {expanded && <>
      <p>이 문장의 QueryPlan 범위별 기록입니다. 실측값과 SSMS 범위는 기존 확인 절차에 따릅니다.</p>
      <p>PLAN 진단 {plan.diagnostics?.length ?? 0}개 · Missing Index {plan.missingIndexes.length}개</p>
      <ul>{(plan.queryPlans ?? []).slice(page * limit, (page + 1) * limit).map(query => <li key={query.planKey}>
        QueryPlan {query.planIndex} · CPU {query.timeStats?.cpuTimeMs ?? '미기록'} ms · 경과 {query.timeStats?.elapsedTimeMs ?? '미기록'} ms
      </li>)}</ul>
      <StructurePager count={plan.queryPlans?.length ?? 0} page={page} setPage={setPage} />
      <div className="plan-view-modes">
        <button type="button" onClick={() => open('plan')}>연결된 계획·연산자 열기</button>
        <button type="button" onClick={() => open('bottleneck')}>연결된 병목·읽기 근거 열기</button>
        <button type="button" onClick={() => open('index')}>연결된 인덱스 검토 열기</button>
      </div>
    </>}
  </details>;
}
