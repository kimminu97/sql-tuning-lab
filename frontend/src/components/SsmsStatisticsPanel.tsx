import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { metricLabels, type Measurements } from '../report/measurements';
import {
  comparisonStatus, hasSideValues, hasSsmsValues, maxRuns, measurementSides, sideLabels, ssmsRows, statValue, summarizeWithLob,
  type MeasurementRun, type MeasurementSide, type SsmsSummary,
} from '../statistics/ssmsMeasurements';
import {
  ioLabels, messageFits, parseStatistics, readStatisticsFile, StatisticsInputError, warningText, type IoMetric,
} from '../statistics/ssmsParser';
import type { RunReference, StatisticsEvidence } from '../statistics/planStatistics';

type Run = MeasurementRun & { description: string; reason: string; revision: object };
type Runs = Record<MeasurementSide, Run[]>;
const ioKeys = Object.keys(ioLabels) as IoMetric[];
const pageSize = 40;
const blankSelection = { timeLine: null, ioLines: new Set<number>(), confirmed: false };

function range(start: number, end: number) {
  return start === end ? start + '행' : start + '–' + end + '행';
}

function Pages({ page, count, name, change }: { page: number; count: number; name: string; change: (page: number) => void }) {
  if (count <= pageSize) return null;
  const pages = Math.ceil(count / pageSize);
  return <div className="report-actions">
    <button type="button" disabled={page === 0} onClick={() => change(page - 1)}>{name} 이전</button>
    <span>{page + 1} / {pages}</span>
    <button type="button" disabled={page + 1 === pages} onClick={() => change(page + 1)}>{name} 다음</button>
  </div>;
}

function RunEditor({ run, initialText, remember, update }: {
  run: Run; initialText: string; remember: (text: string) => void;
  update: (patch: Partial<Run>, invalidate?: boolean) => void;
}) {
  const [text, setText] = useState(initialText);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [timePage, setTimePage] = useState(0);
  const [ioPage, setIoPage] = useState(0);
  const generation = useRef(0);
  const inputId = useId();
  useEffect(() => () => { generation.current++; }, []);
  const parsed = run.parsed;
  const selected = run.timeLine !== null || run.ioLines.size > 0;
  const executionCount = parsed?.times.filter(record => record.kind === 'execution').length ?? 0;

  function changeText(next: string) {
    generation.current++;
    setReading(false);
    if (parsed) update({ parsed: null, ...blankSelection });
    const allowed = messageFits(next);
    setError(allowed ? '' : '메시지는 UTF-8 기준 2 MiB까지 입력할 수 있습니다.');
    const accepted = allowed ? next : '';
    remember(accepted);
    setText(accepted);
  }

  async function load(file: File) {
    const token = ++generation.current;
    setReading(true);
    setError('');
    setText('');
    remember('');
    update({ parsed: null, ...blankSelection });
    try {
      const next = await readStatisticsFile(file);
      if (generation.current === token) {
        setText(next);
        remember(next);
      }
    } catch (failure) {
      if (generation.current === token)
        setError(failure instanceof StatisticsInputError ? failure.message : '측정 파일을 읽을 수 없습니다.');
    } finally {
      if (generation.current === token) setReading(false);
    }
  }

  function parse() {
    setError('');
    setTimePage(0);
    setIoPage(0);
    try {
      const result = parseStatistics(text);
      update({ parsed: result, ...blankSelection });
      if (!result.times.length && !result.io.length) setError('지원되는 영문 TIME 또는 IO 기록을 찾지 못했습니다.');
    } catch (failure) {
      update({ parsed: null, ...blankSelection });
      setError(failure instanceof StatisticsInputError ? failure.message : '측정 메시지를 해석할 수 없습니다.');
    }
  }

  function toggleIo(line: number) {
    const next = new Set(run.ioLines);
    if (!next.delete(line)) next.add(line);
    update({ ioLines: next, confirmed: false });
  }

  return <div className="ssms-run">
    <div className="report-field-grid">
      <div className="report-field">
        <label htmlFor={inputId}>SSMS 메시지</label>
        <textarea id={inputId} value={text} onChange={event => changeText(event.target.value)} rows={5} spellCheck={false} />
      </div>
      <div className="ssms-run">
        <label className="report-field">측정 텍스트 파일
          <input type="file" accept=".txt,.log,text/plain" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void load(file);
          }} />
        </label>
        <label className="report-field">대상 문장 설명 (이 세션에서만 표시)
          <input value={run.description} maxLength={160} onChange={event => update({ description: event.target.value }, false)} />
        </label>
      </div>
    </div>
    <div className="report-actions">
      <button type="button" disabled={reading || !text.trim()} onClick={parse}>메시지 해석</button>
      {reading && <span role="status">파일 읽는 중</span>}
      {parsed && <span role="status">TIME {parsed.times.length}건 · IO {parsed.io.length}건</span>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {parsed && <>
      <p>출처 · SSMS 메시지에서 자동 추출</p>
      <p>{executionCount > 1 ? '복수 실행 기록 · 문장 대응 불확실' :
        executionCount === 1 ? '단일 측정 후보' : '실행 TIME 기록 없음'}</p>
      <p>{selected ? '선택한 기록의 실행 대상과 범위를 확인하세요.' :
        '사용자 선택 필요 · 실행 TIME 또는 대상 IO를 선택하세요.'}</p>
      {parsed.warnings.length > 0 && <details className="report-group">
        <summary>불완전한 메시지 및 인식 경고</summary>
        <ul>{parsed.warnings.map(item => <li key={item.code}>
          {warningText[item.code]} · {item.count}건 · 첫 위치 {item.line}행
        </li>)}</ul>
      </details>}
      {parsed.times.length > 0 && <details open className="report-group">
        <summary>컴파일·실행 TIME 기록</summary>
        <div className="plan-table-scroll" role="region" aria-label="컴파일 및 실행 시간" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">기록</th><th scope="col">CPU (ms)</th><th scope="col">경과 (ms)</th><th scope="col">선택</th></tr></thead>
            <tbody>{parsed.times.slice(timePage * pageSize, (timePage + 1) * pageSize).map(record => <tr key={record.start}>
              <th scope="row">{record.kind === 'compile' ? '구문 분석·컴파일' : '실행'} · {range(record.start, record.end)}</th>
              <td>{statValue(record.cpu)}</td><td>{statValue(record.elapsed)}</td>
              <td>{record.kind === 'execution' && (record.cpu !== null || record.elapsed !== null) &&
                <button type="button" aria-pressed={run.timeLine === record.start} onClick={() =>
                  update({ timeLine: run.timeLine === record.start ? null : record.start, confirmed: false })}>
                  실행 {record.start}행 선택
                </button>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <Pages page={timePage} count={parsed.times.length} name="TIME" change={setTimePage} />
        {run.timeLine !== null && <p>선택한 실행 TIME · {run.timeLine}행</p>}
      </details>}
      {parsed.io.length > 0 && <details className="report-group">
        <summary>테이블별 IO 기록 · {run.ioLines.size}건 선택</summary>
        <div className="report-actions">
          <button type="button" onClick={() => update({ ioLines: new Set(parsed.io.map(record => record.start)), confirmed: false })}>
            이 회차의 IO 모두 선택
          </button>
          {run.ioLines.size > 0 && <button type="button" onClick={() => update({ ioLines: new Set(), confirmed: false })}>IO 선택 해제</button>}
        </div>
        <div className="plan-table-scroll" role="region" aria-label="테이블별 IO 통계" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">선택</th><th scope="col">개체 · 메시지 위치</th>
              {ioKeys.map(key => <th scope="col" key={key}>{ioLabels[key]}</th>)}
            </tr></thead>
            <tbody>{parsed.io.slice(ioPage * pageSize, (ioPage + 1) * pageSize).map(record =>
              <tr key={record.start}>
                <td><input type="checkbox" aria-label={'IO ' + record.start + '행 선택'} checked={run.ioLines.has(record.start)}
                  onChange={() => toggleIo(record.start)} /></td>
                <th scope="row" className="ssms-object"><bdi>{record.table}</bdi> · {record.kind === 'table' ? '테이블' : '내부 작업 개체'} · {range(record.start, record.end)}</th>
                {ioKeys.map(key => <td key={key}>{statValue(record.fields[key] ?? null)}</td>)}
              </tr>)}</tbody>
          </table>
        </div>
        <Pages page={ioPage} count={parsed.io.length} name="IO" change={setIoPage} />
      </details>}
      <label className="report-review">
        <input type="checkbox" disabled={!selected || run.excluded} checked={run.confirmed && !run.excluded}
          onChange={event => update({ confirmed: event.target.checked })} />
        선택한 기록이 이 회차의 같은 실행 대상과 범위에 해당함을 확인했습니다.
      </label>
    </>}
    <label className="report-review">
      <input type="checkbox" checked={run.excluded} onChange={event => update({ excluded: event.target.checked })} />
      이 회차를 집계에서 제외
    </label>
    {run.excluded && <label className="report-field">집계 제외 이유 (이 세션에서만 표시)
      <input value={run.reason} maxLength={160} onChange={event => update({ reason: event.target.value }, false)} />
    </label>}
  </div>;
}

export function SsmsStatisticsPanel({ conditions, onAdopt, onInvalidate, onWork, onEvidence }: {
  conditions: Measurements['conditions']; onAdopt: (summary: SsmsSummary) => void; onInvalidate: () => void; onWork: () => void;
  onEvidence?: (evidence: StatisticsEvidence | null) => void;
}) {
  const [runs, setRuns] = useState<Runs>({ before: [], after: [] });
  const [active, setActive] = useState<{ side: MeasurementSide; id: number } | null>(null);
  const [targetConfirmed, setTargetConfirmed] = useState(false);
  const drafts = useRef(new Map<string, string>());
  const editor = active ? runs[active.side].find(run => run.id === active.id) : null;
  const before = useMemo(() => summarizeWithLob(runs.before), [runs.before]);
  const after = useMemo(() => summarizeWithLob(runs.after), [runs.after]);
  const sides = useMemo(() => ({ before: before.summary, after: after.summary }), [before, after]);
  const summary = useMemo<SsmsSummary>(() => ({ source: 'ssms-selected', targetConfirmed, sides, conditions }),
    [targetConfirmed, sides, conditions]);
  const references = useMemo(() => {
    const forSide = (side: MeasurementSide) => sides[side].runs.flatMap((row, i): RunReference[] => row.state === 'chosen'
      ? [{ id: row.id, timeLine: row.timeLine, ioLines: [...runs[side][i].ioLines], revision: runs[side][i].revision }] : []);
    return { before: forSide('before'), after: forSide('after') };
  }, [runs, sides]);
  useLayoutEffect(() => {
    onEvidence?.(runs.before.length || runs.after.length ? { summary, runs: references,
      lob: { before: before.lob, after: after.lob }, readAhead: { before: before.readAhead, after: after.readAhead } } : null);
  }, [onEvidence, summary, references, runs.before.length, runs.after.length, before, after]);
  const hasValues = hasSsmsValues(sides);
  const hasBothSides = measurementSides.every(side => hasSideValues(sides[side]));

  function invalidate() {
    setTargetConfirmed(false);
    onInvalidate();
  }

  function add(side: MeasurementSide) {
    const id = runs[side].length + 1;
    setRuns(previous => ({ ...previous, [side]: [...previous[side], {
      id, parsed: null, ...blankSelection, excluded: false, description: '', reason: '', revision: {},
    }] }));
    setActive({ side, id });
    onWork();
    invalidate();
  }

  return <section className="report-group ssms-panel" aria-labelledby="ssms-heading">
    <h3 id="ssms-heading" tabIndex={-1}>실측 성능 분석</h3>
    <p>SSMS 메시지를 회차별로 해석합니다. 같은 실행에 해당하는 TIME과 IO를 선택한 뒤 확인하세요.</p>
    <div className="report-field-grid">
      {measurementSides.map(side => <div key={side} className="ssms-run">
        <button type="button" disabled={runs[side].length >= maxRuns} onClick={() => add(side)}>{sideLabels[side]} 회차 추가</button>
        <label className="report-field">{sideLabels[side]} 회차 선택
          <select value={active?.side === side ? active.id : ''} onChange={event => {
            setActive(event.target.value ? { side, id: Number(event.target.value) } : null);
          }}>
            <option value="">미선택</option>
            {runs[side].map(run => <option key={run.id} value={run.id}>{run.id}회차{run.excluded ? ' · 집계 제외' : ''}</option>)}
          </select>
        </label>
        {runs[side].length > 0 && <p>{sideLabels[side]} 전체 {runs[side].length}회 · 선택 확인 {sides[side].runs.filter(run => run.state === 'chosen').length}회
          {' · 집계 제외 '}{sides[side].runs.filter(run => run.state === 'excluded').length}회</p>}
      </div>)}
    </div>
    {active && editor && <fieldset>
      <legend>{sideLabels[active.side]} {active.id}회차</legend>
      <RunEditor key={active.side + active.id} run={editor} initialText={drafts.current.get(active.side + active.id) ?? ''}
        remember={value => drafts.current.set(active.side + active.id, value)}
        update={(patch, affectsSummary = true) => {
          setRuns(previous => ({ ...previous, [active.side]: previous[active.side].map(run =>
            run.id === active.id ? { ...run, ...patch, revision: affectsSummary ? {} : run.revision } : run) }));
          if (affectsSummary) invalidate();
        }} />
    </fieldset>}
    {hasValues && <>
      <label className="report-review">
        <input type="checkbox" checked={targetConfirmed} disabled={!hasBothSides} onChange={event => {
          setTargetConfirmed(event.target.checked);
          onInvalidate();
        }} />
        튜닝 전후 선택한 회차의 측정 대상과 실행 범위가 대응함을 확인했습니다.
      </label>
      <p role="status">{comparisonStatus(summary)}</p>
      <div className="plan-table-scroll" role="region" aria-label="SSMS 반복 측정 비교" tabIndex={0}>
        <table>
          <caption>SSMS 반복 측정 · 중앙값과 지표별 표본</caption>
          <thead><tr><th scope="col">지표</th><th scope="col">튜닝 전</th><th scope="col">튜닝 후</th>
            <th scope="col">차이 · 후−전</th><th scope="col">감소율</th></tr></thead>
          <tbody>{ssmsRows(summary).map(row => <tr key={row.key}>
            <th scope="row">{metricLabels[row.key]} ({row.key === 'cpu' || row.key === 'elapsed' ? 'ms' : '페이지'})</th>
            {[row.before, row.after].map((sample, index) => <td key={index}>
              {statValue(sample.median)} · n={sample.n}
              {sample.n > 0 && <div>최소 {statValue(sample.min)} · 최대 {statValue(sample.max)}</div>}
            </td>)}
            <td>{row.delta === null ? '보류' : statValue(row.delta)}</td><td>{row.rate}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p>읽기 표본은 선택한 모든 IO 행에 해당 값이 있고 합계가 범위 안일 때만 계산합니다. 측정 조건은 아래의 확인 항목을 사용합니다.</p>
      <div className="report-actions"><button type="button" onClick={() => onAdopt(summary)}>SSMS 집계를 대표 측정값으로 선택</button></div>
    </>}
  </section>;
}
