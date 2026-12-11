import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import exportSql from './export-schema-metadata.sql?raw';
import { decodeSchemaFile, existingSchemaIndexes, importSchema } from './schemaApi';
import type { ExistingPairs, SchemaObject, SchemaType, SchemaUse } from './schemaModels';

const pageSize = 25;
const yesNo = (value: boolean | null | undefined) => value == null ? '미기록' : value ? '예' : '아니요';
export const typeLabel = (type?: SchemaType | null) => type?.name ? type.name +
  (type.alias && type.systemName ? ' (' + type.systemName + ')' : '') : '미기록';
export const coverageLabel = (value: string) => ({ provided: '제공됨', partial: '부분 수집',
  missing: '미수집', unsupported: '지원 범위 밖', conflict: '충돌', invalid: '잘못된 기록' }[value] ?? value);

export type SchemaNavigation = { index: number; column?: string };
export function SchemaPanel({ active, update, hasPlan, pending, requested }: {
  active: SchemaUse | null; update: (next: SchemaUse | null) => void; hasPlan: boolean; pending: boolean; requested?: SchemaNavigation;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => { if (requested && panel.current) panel.current.open = true; }, [requested]);
  const [catalogVersion, changeCatalogVersion] = useState(0);
  const [kind, setKind] = useState<'ddl' | 'json'>('ddl');
  const [source, setSource] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function apply(read: () => Promise<string>, format: typeof kind) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setStatus('');
    setBusy(true);
    try {
      const input = await read();
      if (controller.signal.aborted) return;
      const { snapshot } = await importSchema(format, input, controller.signal);
      if (controller.signal.aborted) return;
      const database = snapshot.databases.length === 1 ? snapshot.databases[0].name : null;
      update({ snapshot, database, defaultSchema: null, planConfirmed: false });
      changeCatalogVersion(previous => previous + 1);
      setSource('');
      setStatus('오프라인 스키마를 적용했습니다.');
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '스키마를 읽을 수 없습니다.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function copyExport() {
    try {
      await navigator.clipboard.writeText(exportSql);
      setStatus('SSMS 메타데이터 추출 SQL을 복사했습니다.');
    } catch {
      setStatus('클립보드를 사용할 수 없습니다. 아래 SQL을 선택해 복사하세요.');
    }
  }

  return <details className="panel schema-panel" ref={panel}>
    <summary id="schema-heading">오프라인 스키마 {active && '· 적용됨'}</summary>
    <p>DDL 또는 SSMS 카탈로그 JSON으로 SQL 문맥과 인덱스 정의를 확인합니다. 스키마는 현재 탭에서만 사용합니다.</p>
    <div className="schema-input-grid">
      <label>스키마 형식<select value={kind} onChange={event => setKind(event.target.value === 'json' ? 'json' : 'ddl')}>
        <option value="ddl">DDL</option><option value="json">메타데이터 JSON</option>
      </select></label>
      <label>스키마 파일 적용<input accept=".sql,.json" type="file" onChange={event => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        input.value = '';
        if (file) void apply(() => decodeSchemaFile(file), file.name.toLowerCase().endsWith('.json') ? 'json' : 'ddl');
      }} /></label>
    </div>
    <label>스키마 텍스트<textarea rows={5} spellCheck={false} value={source} onChange={event => {
      setSource(event.target.value);
      if (request.current) { request.current.abort(); setBusy(false); }
    }} /></label>
    <div className="rewrite-actions">
      <button type="button" disabled={!source.trim() || busy} onClick={() => void apply(async () => source, kind)}>스키마 적용</button>
      {active && <button type="button" onClick={() => {
        request.current?.abort(); setBusy(false); setError(''); update(null); setStatus('오프라인 스키마를 제거했습니다.');
      }}>스키마 제거</button>}
    </div>
    {busy && <p role="status">스키마 확인 중…</p>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error} {active ? '기존 스키마를 유지합니다.' : '입력 내용을 확인한 뒤 다시 적용하세요.'}</p>}
    <details className="schema-details">
      <summary>SSMS에서 메타데이터 추출</summary>
      <p>대상 데이터베이스를 선택하고 복사한 카탈로그 조회를 SSMS에서 실행하세요. 결과의 JSON 한 개를 저장한 뒤 업로드하세요.
        헤더를 제외하고 전체 값을 복사하세요. SQL Server 2016 이상에서 지원합니다. 권한과 이름 필터에 따라 일부 정의가 빠질 수 있습니다.</p>
      <button type="button" onClick={() => void copyExport()}>메타데이터 추출 SQL 복사</button>
      <details className="schema-details" onToggle={event => setShowExport(event.currentTarget.open)}>
        <summary>추출 SQL 보기</summary>{showExport && <pre><code>{exportSql}</code></pre>}</details>
    </details>
    {active && <SchemaCatalog key={catalogVersion} active={active} update={update} hasPlan={hasPlan} pending={pending} requested={requested} />}
  </details>;
}

function SchemaCatalog({ active, update, hasPlan, pending, requested }: {
  active: SchemaUse; update: (next: SchemaUse) => void; hasPlan: boolean; pending: boolean; requested?: SchemaNavigation;
}) {
  const { snapshot } = active;
  const [query, setQuery] = useState('');
  const [schemaFilter, setSchemaFilter] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number>();
  const [selectedColumn, setSelectedColumn] = useState<string>();
  const selectedButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!requested || !snapshot.objects[requested.index]) return;
    setQuery(''); setSchemaFilter(''); setPage(Math.floor(requested.index / pageSize));
    setSelected(requested.index); setSelectedColumn(requested.column);
    const focus = requestAnimationFrame(() => selectedButton.current?.focus());
    return () => cancelAnimationFrame(focus);
  }, [requested, snapshot]);
  const [databaseText, setDatabaseText] = useState(active.database ?? '');
  const { objects, schemas, columns, indexes, constraints, conflicted, incomplete } = useMemo(() => {
    const schemas = new Set<string>();
    let columns = 0, indexes = 0, constraints = 0, conflicted = 0, incomplete = 0;
    const objects = snapshot.objects.map((object, index) => {
      if (object.schema) schemas.add(object.schema);
      columns += object.columns.length;
      indexes += object.indexes.length;
      constraints += object.constraints.length;
      if (object.state === 'conflict') conflicted++;
      if (object.state !== 'provided') incomplete++;
      return { object, index, label: [object.database, object.schema, object.name].filter(Boolean).join('.') };
    });
    return { objects, schemas: [...schemas].sort(), columns, indexes, constraints, conflicted, incomplete };
  }, [snapshot]);
  const filtered = useMemo(() => {
    const search = query.trim().toLowerCase();
    return objects.filter(item => (!schemaFilter || item.object.schema === schemaFilter) &&
      (!search || item.label.toLowerCase().includes(search)));
  }, [objects, query, schemaFilter]);
  const shownPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const changeFilter = () => { setPage(0); setSelected(undefined); };

  return <div className="schema-catalog">
    <h3>스키마 요약</h3>
    <p>{snapshot.sourceKind === 'ddl' ? 'DDL' : 'SSMS 카탈로그 JSON'} · DB {snapshot.databases.filter(row => row.name).length}개 · 객체 {objects.length}개 · 컬럼 {columns}개 · 인덱스 {indexes}개 · 제약조건 {constraints}개</p>
    <p>수집 시각 {snapshot.capturedAt ?? '미기록'} · 서버 버전 {snapshot.serverEnvironment?.productVersion ??
      snapshot.serverEnvironment?.productMajorVersion ?? '미기록'}</p>
    <p>객체 {coverageLabel(snapshot.coverage.objects)} · 컬럼 {coverageLabel(snapshot.coverage.columns)} ·
      인덱스 {coverageLabel(snapshot.coverage.indexes)} · 제약조건 {coverageLabel(snapshot.coverage.constraints)}
      {snapshot.coverage.accessMayBeLimited && ' · 메타데이터 조회 권한에 따라 누락 가능'}</p>
    <p>부분 또는 불명확한 객체 {incomplete}개 · 충돌 {conflicted}개 · 입력 검토 항목 {snapshot.issues?.length ?? 0}개</p>
    {!!snapshot.issues?.length && <details className="schema-details"><summary>지원 범위 및 입력 검토 항목</summary>
      <ul>{snapshot.issues.slice(0, 25).map((item, i) => <li key={i}>{item.code} {item.line && '· ' + item.line + '행 ' + (item.column ?? '?') + '열'}</li>)}</ul>
      {snapshot.issues.length > 25 && <p>추가 검토 항목 {snapshot.issues.length - 25}건</p>}
    </details>}
    <div className="schema-input-grid">
      {snapshot.databases.some(item => item.name) ? <label>대상 DB<select value={active.database ?? ''} onChange={event =>
        update({ ...active, database: event.target.value || null, planConfirmed: false })}>
        <option value="">확인되지 않음</option>
        {snapshot.databases.flatMap((item, index) => item.name
          ? [<option key={index} value={item.name}>{item.name}</option>] : [])}
      </select></label> : <label>대상 DB<input value={databaseText} maxLength={128}
        onChange={event => setDatabaseText(event.target.value)} onBlur={() => {
          const database = databaseText.trim() || null;
          if (database !== active.database) update({ ...active, database, planConfirmed: false });
        }} /></label>}
      <label>기본 스키마<select value={active.defaultSchema ?? ''} onChange={event =>
        update({ ...active, defaultSchema: event.target.value || null, planConfirmed: false })}>
        <option value="">확인되지 않음</option>
        {[...new Set(['dbo', ...schemas])].map(name => <option key={name}>{name}</option>)}
      </select></label>
    </div>
    <p>선택 DB 호환성 수준 {snapshot.databases.find(row => row.name === active.database)?.compatibilityLevel ?? '미기록'}</p>
    {hasPlan && <label className="schema-check"><input type="checkbox" checked={active.planConfirmed}
      onChange={event => update({ ...active, planConfirmed: event.target.checked })} />
      현재 단일 실행계획과 스키마가 같은 환경에서 수집되었음을 확인했습니다</label>}
    {pending && <p role="status">현재 SQL에 스키마 근거를 확인하는 중…</p>}
    <div className="schema-input-grid">
      <label>객체 검색<input type="search" value={query} onChange={event => { setQuery(event.target.value); changeFilter(); }} /></label>
      <label>객체 스키마 필터<select value={schemaFilter} onChange={event => { setSchemaFilter(event.target.value); changeFilter(); }}>
        <option value="">모든 스키마</option>{schemas.map(name => <option key={name}>{name}</option>)}
      </select></label>
    </div>
    <PageControls page={shownPage} count={filtered.length} change={next => { setPage(next); setSelected(undefined); }} label="객체" />
    <ul className="schema-list" aria-label="스키마 객체">
      {filtered.slice(shownPage * pageSize, (shownPage + 1) * pageSize).map(({ object, index, label }) =>
        <li key={index}><button type="button" ref={selected === index ? selectedButton : undefined} aria-expanded={selected === index}
          onClick={() => { setSelected(selected === index ? undefined : index); setSelectedColumn(undefined); }}>{label}</button>
          {selected === index && <ObjectDetails key={index} item={object} schema={active} index={index} column={selectedColumn} />}</li>)}
    </ul>
  </div>;
}

export function PageControls({ page, count, change, label }: {
  page: number; count: number; change: (page: number) => void; label: string;
}) {
  return <div className="plan-pages schema-pages">
    {count > pageSize && <button type="button" disabled={!page} onClick={() => change(page - 1)}>이전 {label}</button>}
    <span aria-live="polite">{count ? page * pageSize + 1 : 0}–{Math.min((page + 1) * pageSize, count)} / {count}</span>
    {count > pageSize && <button type="button" disabled={(page + 1) * pageSize >= count} onClick={() => change(page + 1)}>다음 {label}</button>}
  </div>;
}

function PageList<T>({ title, rows, render, first = 0 }: {
  title: string; rows: readonly T[]; render: (item: T) => ReactNode; first?: number;
}) {
  const [page, setPage] = useState(first);
  useLayoutEffect(() => setPage(first), [first]);
  return <>
    <PageControls page={page} count={rows.length} change={setPage} label={title} />
    <ul className="schema-list">{rows.slice(page * pageSize, (page + 1) * pageSize).map((item, index) =>
      <li key={index}>{render(item)}</li>)}</ul>
  </>;
}

function ObjectDetails({ item, schema, index, column }: { item: SchemaObject; schema: SchemaUse; index: number; column?: string }) {
  const [showIndexes, setShowIndexes] = useState(false);
  const [showConstraints, setShowConstraints] = useState(false);
  const [compare, setCompare] = useState(false);
  const [results, setResults] = useState<ExistingPairs>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!compare) return;
    const request = new AbortController();
    void existingSchemaIndexes(schema, index, request.signal).then(value => {
      if (!request.signal.aborted) setResults(value);
    }, () => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, [compare, index, schema]);

  return <div className="schema-object">
    <p>{item.kind} · 정의 {coverageLabel(item.state)} · 기존 인덱스 기록 완전성 {yesNo(item.indexesComplete)}</p>
    <h4>컬럼</h4>
    <PageList title="컬럼" rows={item.columns} first={Math.floor(Math.max(0, item.columns.findIndex(row => row.name === column)) / pageSize)} render={column => <>
      <strong>{column.name}</strong> · {typeLabel(column.type)} · 선언 {column.nullable == null ? 'NULL 미기록' : column.nullable ? 'NULL 허용' : 'NOT NULL'}
      {column.type.maxLength != null && ' · ' + (column.type.maxLength === -1 ? 'MAX' : column.type.maxLength + ' bytes')}
      {column.type.precision != null && ' · precision ' + column.type.precision}
      {column.type.scale != null && ' · scale ' + column.type.scale}
      {column.collation && ' · ' + column.collation}
      {column.identity && ' · IDENTITY'}{column.computed && ' · 계산 열'}
      {column.expression && <p>계산식 <code>{column.expression}</code></p>}
      {column.default && <p>DEFAULT <code>{column.default}</code></p>}
    </>} />
    <details className="schema-details" onToggle={event => setShowIndexes(event.currentTarget.open)}>
      <summary>기존 인덱스 {item.indexes.length}개</summary>
      {showIndexes && <PageList title="인덱스" rows={item.indexes} render={metadata => <>
        <strong>{metadata.name ?? '이름 미기록'}</strong> · {metadata.kind} · UNIQUE {yesNo(metadata.unique)}
        {metadata.primaryKey && ' · PK'}{metadata.uniqueConstraint && ' · UNIQUE 제약조건'}
        <p>Key {metadata.columns.filter(column => column.keyOrdinal > 0).sort((a, b) => a.keyOrdinal - b.keyOrdinal)
          .map(column => column.keyOrdinal + '. ' + column.name + ' ' + (column.descending == null ? '방향 미기록' : column.descending ? 'DESC' : 'ASC')).join(', ') || '미기록'}</p>
        <p>INCLUDE {metadata.columns.filter(column => column.included).map(column => column.name).join(', ') || '기록 없음'}</p>
        <p>필터 {yesNo(metadata.filtered)} · Disabled {yesNo(metadata.disabled)} · Hypothetical {yesNo(metadata.hypothetical)}</p>
        {metadata.filter && <code>{metadata.filter}</code>}
      </>} />}
    </details>
    <details className="schema-details" onToggle={event => setShowConstraints(event.currentTarget.open)}>
      <summary>제약조건 {item.constraints.length}개</summary>
      {showConstraints && <PageList title="제약조건" rows={item.constraints} render={constraint => <>
        <strong>{constraint.name ?? '이름 미기록'}</strong> · {constraint.kind} · {constraint.columns.join(', ')}
        {constraint.indexId != null && ' · 지원 인덱스 ID ' + constraint.indexId}
        {constraint.kind === 'check' && <p>Disabled {yesNo(constraint.disabled)} · 신뢰 상태 {constraint.notTrusted == null ?
          '미기록' : constraint.notTrusted ? '신뢰 안 됨' : '신뢰됨'}</p>}
        {constraint.definition && <code>{constraint.definition}</code>}
      </>} />}
    </details>
    {item.indexes.length > 1 && <details className="schema-details" onToggle={event => {
      setCompare(event.currentTarget.open); setError(false);
    }}><summary>기존 인덱스 간 구성 비교</summary>
      {compare && (results ? <>
        <PageList title="비교" rows={results.rows} render={row =>
          <>{row.left ?? '?'} / {row.right ?? '?'} · {indexRelationLabel(row.relation)} · 공통 Key {row.commonKeys}개</>} />
        <p>가능한 쌍 {results.possible}개 · 검토 {results.reviewed}개 · 비교 대상 외 {results.ineligible}개 · 비교 한도로 보류 {results.unreviewed}개</p>
        <p>사용량, 쓰기 비용과 제약조건을 확인한 뒤 활용 여부를 검토하세요.</p>
      </> : <p role={error ? 'alert' : 'status'}>{error ? '비교 요청을 완료하지 못했습니다.' : '기존 인덱스를 비교하는 중…'}</p>)}
    </details>}
  </div>;
}

export const indexRelationLabel = (value: string) => ({
  exact: '명시적 구성 일치', 'includes-covered': '기존 INCLUDE 포함', 'includes-extension': '후보 INCLUDE 확장',
  'includes-different': 'INCLUDE 차이', 'key-prefix': 'Key 접두부', 'key-order': 'Key 순서 차이',
  'shared-key': '일부 Key 공유', 'direction-or-unknown': '정렬 방향 차이 또는 미확인',
  'filtered-or-unknown': '필터 차이 또는 미확인', inactive: '비활성 또는 가상', 'availability-unknown': '활성·가상 상태 미확인',
  'uniqueness-or-constraint': '유일성 또는 제약조건 차이',
  'special-index': '특수 인덱스',
}[value] ?? value);
