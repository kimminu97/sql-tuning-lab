import './integrated.css';
import { useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { DraftControls } from '../components/IndexReviewPanel';
import { RewriteCandidate } from '../components/RewriteDetails';
import { DiagnosticEvidence } from '../schema/SchemaEvidence';
import type { GenerateRewrite } from '../rewriteCandidates';
import { patternLabels } from '../rewriteCandidates';
import { useSchema } from '../schema/schemaContext';
import type { SchemaIndexAssessment } from '../schema/schemaModels';
import type { SqlRange } from '../types/analysis';
import { metricDefinitions, type Metric } from '../bottleneckAnalysis';
import { availabilityLabels, hasExplicitWarning, kinds, priorities, progressLabels, relationLabels, sourceLabels, type IntegratedAnalysis,
  type Navigation, type Progress, type ReviewItem } from './integratedAnalysis';
import { coverage, coverageLabels, coverageStates, outcomeBlocks, progressBasis, progressFor, summarizeIntegrated,
  type IntegratedSummary, type ProgressMap } from './integratedSummary';

export type IntegratedControls = { generate: GenerateRewrite; locate: (range: SqlRange) => void; navigate: (target: Navigation) => void;
  indexAssessment?: (key: string, value: SchemaIndexAssessment) => void };
const pageSize = 25;
const actionNames = {
  sql: 'SQL 검토', rewrite: '조건부 개선 SQL', 'index-review': '기존 인덱스 활용·확장 검토',
  'index-draft': '검토용 인덱스 초안', plan: '계획 근거 검토', procedure: '프로시저 구조 검토', verify: '결과와 성능 검증',
} as const;

function Filter({ label, value, onChange, options }: {
  label: string; value: string; onChange: (value: string) => void; options: readonly (readonly [string, string])[];
}) {
  return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">모두</option>{options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>;
}
const blank = { group: '', kind: '', statement: '', plan: '', source: '', requirement: '', progress: '', available: '', warning: '', metric: '' };
const requirementLabels = { satisfied: '충족', 'not-satisfied': '불충족', unknown: '미확인', 'conflicting-evidence': '충돌' };

export function IntegratedTuningPanel({ model, active, toggle, progress, setProgress, controls, history }: {
  model: IntegratedAnalysis | null; active: boolean; toggle: (open: boolean) => void; progress: ProgressMap;
  setProgress: Dispatch<SetStateAction<ProgressMap>>; controls: IntegratedControls; history?: IntegratedSummary;
}) {
  return <details className="panel integrated-panel" aria-labelledby="integrated-heading" onToggle={event => toggle(event.currentTarget.open)}>
    <summary id="integrated-heading">종합 튜닝 분석</summary>
    {active && (model && (model.items.length > 0 || model.input.schema || !history)
      ? <IntegratedView model={model} progress={progress} setProgress={setProgress} controls={controls} history={history} />
      : history && <History history={history} />)}
  </details>;
}
function History({ history }: { history: IntegratedSummary }) {
  return <p>이전 종합 분석 스냅샷 · 검토 {history.counts.items}건 · 개선 행동 {history.counts.actions}건.
    현재 검토와 생성에는 SQL·실행계획·스키마를 다시 입력하세요.</p>;
}

function IntegratedView({ model, progress, setProgress, controls, history }: {
  model: IntegratedAnalysis; progress: ProgressMap; setProgress: Dispatch<SetStateAction<ProgressMap>>;
  controls: IntegratedControls; history?: IntegratedSummary;
}) {
  const [filters, setFilters] = useState(blank);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string>();
  const details = useRef<HTMLElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const moveToDetail = useRef(false);
  const summary = useMemo(() => summarizeIntegrated(model, progress), [model, progress]);
  const status = coverage(model.input);
  const choices = useMemo(() => {
    const statements = new Set<string>(), plans = new Set<string>();
    for (const row of model.items) {
      if (row.statement) statements.add(row.statement);
      if (row.plan) plans.add(row.plan);
    }
    return { statements: [...statements].map(key => [key, key] as const), plans: [...plans].map(key => [key, key] as const) };
  }, [model]);
  const filtered = useMemo(() => {
    const rows = model.items.filter(row =>
      (!filters.group || row.priority === filters.group) && (!filters.kind || row.kind === filters.kind) &&
      (!filters.statement || filters.statement === row.statement) && (!filters.plan || filters.plan === row.plan) &&
      (!filters.source || row.evidence.some(fact => fact.source === filters.source)) &&
      (!filters.metric || row.evidence.some(fact => fact.metric === filters.metric)) &&
      (!filters.progress || progressFor(model, row, progress) === filters.progress) &&
      (!filters.available || row.actions.some(action => action.availability === filters.available)) &&
      (!filters.warning || row.evidence.some(fact => fact.source === 'plan' && fact.origin && 'evidenceType' in fact.origin &&
        hasExplicitWarning(fact.origin)) === (filters.warning === 'yes')) &&
      (!filters.requirement || row.actions.some(action => action.assessment?.requirements.some(check => check.state === filters.requirement) ||
        filters.requirement === 'unknown' && action.type === 'rewrite' && !action.assessment) ||
        row.evidence.some(fact => fact.origin && 'contextAssessment' in fact.origin &&
          fact.origin.contextAssessment?.requirements.some(check => check.state === filters.requirement))));
    if (filters.statement && filters.plan && filters.metric) {
      const ranks = new Map(rows.map(row => [row.key, row.evidence.find(fact => fact.metric === filters.metric)?.rank ?? Infinity]));
      rows.sort((a, b) => (ranks.get(a.key)! - ranks.get(b.key)!) || a.ordinal - b.ordinal);
    }
    return rows;
  }, [filters, model, progress]);
  const shownPage = Math.max(0, Math.min(page, Math.ceil(filtered.length / pageSize) - 1));
  const current = selected ? model.byKey.get(selected) : undefined;
  useLayoutEffect(() => {
    if (!moveToDetail.current) return;
    moveToDetail.current = false;
    details.current?.focus();
  }, [selected]);
  const relationsByTarget = new Map<string, ReviewItem['related']>();
  for (const relation of current?.related ?? []) {
    if (!model.byKey.has(relation.target)) continue;
    const related = relationsByTarget.get(relation.target);
    if (related) related.push(relation);
    else relationsByTarget.set(relation.target, [relation]);
  }
  const update = (key: keyof typeof blank, value: string) => {
    setFilters(old => ({ ...old, [key]: value })); setPage(0); setSelected(undefined);
  };
  function openDetail(key: string) {
    moveToDetail.current = true;
    setSelected(key);
  }
  function follow(key: string) {
    const row = model.byKey.get(key);
    if (!row) return;
    setFilters(blank);
    setPage(Math.floor(model.items.indexOf(row) / pageSize));
    openDetail(key);
  }
  const counts = summary.counts;
  const advancedActive = [filters.statement, filters.plan, filters.metric, filters.source,
    filters.requirement, filters.progress, filters.warning].filter(Boolean).length;
  return <div className="integrated-body">
    {history && <History history={history} />}
    <p aria-label="종합 분석 전체 집계">SQL 진단 {counts.sql}건 · PLAN 진단 {counts.plan}건 · 고유 근거 {counts.evidence}건 · 검토 {counts.items}건 · 행동 {counts.actions}건</p>
    <p>개선 SQL {counts.rewrites}건 · Missing Index {counts.proposals}건 · 생성 가능 {summary.availability.conditional + summary.availability.supported}건
      · 생성 차단 {summary.availability.blocked}건 · 선행 확인 {summary.availability.pending}건 · 중복 참조 {counts.repeated}건</p>
    {model.editPairs.candidates > 0 && <p>변경 범위 비교 · 확인한 겹침 {model.editPairs.overlaps}쌍 · 검사 한도 보류 {model.editPairs.skipped}쌍</p>}
    <ul className="report-inventory" aria-label="종합 분석 자료 현황">
      {(Object.keys(status) as (keyof typeof status)[]).map(key => <li key={key}>{coverageLabels[key]} · {coverageStates[status[key]]}</li>)}
    </ul>
    {!model.input.plan && <p>실행계획 런타임 근거가 없습니다.</p>}
    {model.input.plan?.planInformation.runtimeStatus !== 'present' && model.input.plan && <p>계획에서 확인된 런타임 기록이 없습니다.</p>}
    {!model.input.correlation?.evidence && <p>실제 성능 미측정 · SSMS 실측 자료 없음</p>}
    <p>검토 그룹은 조사 순서를 안내합니다. 같은 문장에 기록된 근거의 원인 관계는 별도 검증이 필요합니다.</p>
    <div className="integrated-filters">
      <Filter label="검토 그룹" value={filters.group} onChange={value => update('group', value)} options={Object.entries(priorities)} />
      <Filter label="검토 유형" value={filters.kind} onChange={value => update('kind', value)} options={Object.entries(kinds)} />
      <Filter label="생성 상태" value={filters.available} onChange={value => update('available', value)} options={Object.entries(availabilityLabels)} />
    </div>
    <details className="integrated-advanced">
      <summary>상세 필터{advancedActive > 0 && ' · ' + advancedActive + '개 적용'}</summary>
      <div className="integrated-filters">
      <Filter label="검토 문장" value={filters.statement} onChange={value => update('statement', value)} options={choices.statements} />
      <Filter label="검토 QueryPlan" value={filters.plan} onChange={value => update('plan', value)} options={choices.plans} />
      <Filter label="검토 지표" value={filters.metric} onChange={value => update('metric', value)}
        options={Object.entries(metricDefinitions).map(([key, info]) => [key, info.label])} />
      <Filter label="근거 출처" value={filters.source} onChange={value => update('source', value)} options={Object.entries(sourceLabels)} />
      <Filter label="전제조건 상태" value={filters.requirement} onChange={value => update('requirement', value)} options={Object.entries(requirementLabels)} />
      <Filter label="검토 진행 필터" value={filters.progress} onChange={value => update('progress', value)} options={Object.entries(progressLabels)} />
      <Filter label="명시적 경고" value={filters.warning} onChange={value => update('warning', value)} options={ [['yes', '있음'], ['no', '없음']] } />
      </div>
    </details>
    <div className="plan-pages">
      <button type="button" disabled={!shownPage} onClick={() => { setPage(shownPage - 1); setSelected(undefined); }}>이전 검토 페이지</button>
      <span aria-live="polite">{filtered.length ? shownPage * pageSize + 1 : 0}–{Math.min((shownPage + 1) * pageSize, filtered.length)} / {filtered.length} · 전체 {counts.items}</span>
      <button type="button" disabled={(shownPage + 1) * pageSize >= filtered.length} onClick={() => { setPage(shownPage + 1); setSelected(undefined); }}>다음 검토 페이지</button>
    </div>
    <ul className="integrated-items" aria-label="종합 검토 목록">
      {filtered.slice(shownPage * pageSize, (shownPage + 1) * pageSize).map(row =>
        <li key={row.key}><button type="button" ref={selected === row.key ? selectedButton : undefined}
          aria-expanded={selected === row.key} onClick={() => {
            if (selected === row.key) setSelected(undefined);
            else openDetail(row.key);
          }}>
          {kinds[row.kind]} · {priorities[row.priority]}{row.evidence.some(fact => fact.rule) &&
            ' · ' + [...new Set(row.evidence.flatMap(fact => fact.rule ? [fact.rule] : []))].join(', ')} · {progressLabels[progressFor(model, row, progress)]}
        </button></li>)}
    </ul>
    {current && <section className="integrated-detail" ref={details} tabIndex={-1} aria-label="종합 검토 상세">
      <h3>{kinds[current.kind]}</h3>
      <button type="button" onClick={() => {
        selectedButton.current?.focus();
        setSelected(undefined);
      }}>검토 목록으로 돌아가기</button>
      <p>{[current.statement, current.plan].filter(Boolean).join(' · ') || '분석 세션 범위'}</p>
      <label>사용자 검토 진행 상태<select value={progressFor(model, current, progress)} onChange={event => {
        const value = event.target.value as Progress;
        setProgress(previous => new Map(previous).set(current.key, { status: value, basis: progressBasis(model, current) }));
      }}>{Object.entries(progressLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label>
      <p>진행 상태는 사용자 기록입니다. 기술적 검증과 생성 조건은 따로 표시합니다.</p>
      <h4>관련 근거</h4>
      <ul>{current.evidence.map(fact => <li key={fact.key}>
        <strong>{sourceLabels[fact.source]} · {fact.rule ? fact.rule + ' · ' : ''}{fact.description}</strong>
        <p>{fact.scope} {fact.plan && ' · ' + fact.plan}{fact.operator && ' · ' + fact.operator} · {fact.views.join(' / ')}</p>
        {fact.value !== undefined && <p>{fact.metric ? metricDefinitions[fact.metric].label + ' · ' : ''}{fact.value} {fact.unit}
          {fact.rank !== undefined && ' · 이 QueryPlan 지표 ' + fact.rank + '위'}</p>}
        {fact.limitation && <p>{fact.limitation}</p>}
        {fact.origin && 'findingIndex' in fact.origin && <DiagnosticEvidence item={fact.origin} />}
        {fact.navigation && <button type="button" onClick={() => controls.navigate(fact.navigation!)}>{fact.navigation.kind === 'sql'
          ? 'Monaco 원문으로 이동' : fact.navigation.kind === 'plan' ? '해당 계획 범위로 이동' :
            fact.navigation.kind === 'schema' ? '스키마 객체 확인' : '관련 분석으로 이동'}</button>}
      </li>)}</ul>
      {relationsByTarget.size > 0 && <>
        <h4>관련 검토와 개선안</h4>
        <ul>{[...relationsByTarget].map(([target, relations]) => <li key={target}>
          <ul>{relations.map((row, index) => <li key={index}>
            {relationLabels[row.type]}{row.count && ' · 관련 ' + row.count + '건'}
            {row.edits && ' · ' + row.edits.map(edit => patternLabels[edit.pattern] + ' (' +
              edit.range?.startLine + '행 ' + edit.range?.startColumn + '열)').join(' ↔ ')}
          </li>)}</ul>
          {target !== current.key ? <button type="button" onClick={() => follow(target)}>관련 검토 열기</button> :
            <span> · 이 항목의 행동을 각각 검토하세요.</span>}</li>)}</ul>
      </>}
      <h4>개선 행동과 검증 계획</h4>
      {current.actions.map(action => <details key={action.key} className="integrated-action">
        <summary>{actionNames[action.type]} · {availabilityLabels[action.availability]}</summary>
        <ActionDetails action={action} controls={controls} build={model.input.plan?.planInformation.build ?? null}
          rule={current.evidence.find(row => row.source === 'sql')?.rule ?? ''} />
      </details>)}
      {current.kind === 'measurement' && <details className="integrated-action"><summary>전후 계획과 실측 수치</summary>
        {outcomeBlocks(model.input, true).map((block, i) => block.kind === 'text' ? <p key={i}>{block.text}</p> :
          block.kind === 'table' ? <div className="plan-table-scroll" key={i}><table>
            <caption>{block.caption}</caption><thead><tr>{block.headers.map(value => <th key={value} scope="col">{value}</th>)}</tr></thead>
            <tbody>{block.rows.map((row, j) => <tr key={j}>{row.map((value, k) => <td key={k}>{value}</td>)}</tr>)}</tbody>
          </table></div> : null)}
      </details>}
    </section>}
  </div>;
}

function ActionDetails({ action, controls, build, rule }: {
  action: ReviewItem['actions'][number]; controls: IntegratedControls; build: string | null; rule: string;
}) {
  const [open, setOpen] = useState(false);
  const revision = useSchema()?.revision;
  return <>
    {action.validation && <p>ScriptDom 기록 · {action.validation === 'passed' ? '검증 통과' : '보류 또는 실패'}</p>}
    <p>{action.limit}</p>
    {[...new Set(action.reasons)].map(reason => <p key={reason}>{reason}</p>)}
    <ol>{action.steps.filter(Boolean).map((step, i) => <li key={i}>{step}</li>)}</ol>
    {action.option && <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>SQL 초안 검토 열기</summary>
      {open && <RewriteCandidate key={revision} option={action.option} ruleId={rule} generate={controls.generate} onLocate={controls.locate} />}
    </details>}
    {action.type === 'index-draft' && action.proposal && <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>인덱스 정의 및 초안 열기</summary>
      {open && <DraftControls key={revision} item={action.proposal} build={build} onAssessment={controls.indexAssessment} />}
    </details>}
  </>;
}
