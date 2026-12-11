
import { cloneElement, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { buildReport, linkLabels, measurementLink, type ReportDocument, type ReportSources, type ReportSsms } from '../report/reportDocument';
import { downloadReport } from '../report/reportExport';
import { conditionKeys, conditionLabels, emptyMeasurements, evaluateMeasurements, metricLabels, statuses,
  type ConditionStatus, type Measurements, type TimeUnit } from '../report/measurements';
import type { ReportBlock } from '../report/reportSources';
import { captureSnapshot, withBottleneckSnapshot, withIndexSnapshot } from '../project/analysisSnapshot';
import { applicationVersion, restoreDraft, type LocalProject } from '../project/localProject';
import { snapshotBlocks } from '../report/snapshotReport';
import { LocalProjectControls } from './LocalProjectControls';
import { SsmsStatisticsPanel } from './SsmsStatisticsPanel';
import { ssmsReportBlocks } from '../report/ssmsReport';
import type { SsmsSummary } from '../statistics/ssmsMeasurements';
import { correlate, makeLink, type LinkEvidence, type PlanEvidence, type PlanStatisticsLink, type SideMap,
  type StatisticsEvidence } from '../statistics/planStatistics';
import { measurementSides, type MeasurementSide } from '../statistics/ssmsMeasurements';
import { PlanStatisticsLinks } from './PlanStatisticsLinks';
import type { SchemaIndexAssessment } from '../schema/schemaModels';
import { IntegratedTuningPanel, type IntegratedControls } from '../integrated/IntegratedTuningPanel';
import { integrateTuning, type IntegratedInput } from '../integrated/integratedAnalysis';
import { integratedReportBlocks, retainProgress, summarizeIntegrated, type ProgressMap } from '../integrated/integratedSummary';
import { correlationBlocks } from '../report/planStatisticsReport';

const noPlanEvidence = { before: null, after: null };

function useIndexReviews(plan: ReportSources['plan'], schema: IntegratedInput['schemaScope']) {
  const [reviews, setReviews] = useState<{ plan: typeof plan; schema: typeof schema; rows: ReadonlyMap<string, SchemaIndexAssessment> }>();
  const current = reviews?.plan === plan && reviews?.schema === schema ? reviews : undefined;
  const expired = !!reviews && !current;
  useLayoutEffect(() => {
    if (expired) setReviews(undefined);
  }, [expired]);
  // Keep the assessment callback scoped to these inputs so it cannot capture an old report's controls.
  const indexAssessment = useCallback((key: string, value: SchemaIndexAssessment) => {
    setReviews(previous => {
      const rows = previous?.plan === plan && previous?.schema === schema ? previous?.rows : undefined;
      return { plan, schema, rows: new Map(rows).set(key, value) };
    });
  }, [plan, schema]);
  return { rows: current?.rows, indexAssessment };
}

function Text({ value }: { value: string }) {
  return <span className="report-text">{value}</span>;
}

function PreviewBlock({ block }: { block: ReportBlock }) {
  switch (block.kind) {
    case 'text': return <p><Text value={block.text} /></p>;
    case 'list': return <ul>{block.items.map((item, index) => <li key={index}><Text value={item} /></li>)}</ul>;
    case 'table': return <div className="plan-table-scroll" role="region" tabIndex={0} aria-label={block.caption}>
      <table>
        <caption>{block.caption}</caption>
        <thead><tr>{block.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, index) => <tr key={index}>{row.map((cell, column) =>
          column === 0 ? <th key={column} scope="row"><Text value={cell} /></th>
            : <td key={column}><Text value={cell} /></td>)}</tr>)}</tbody>
      </table>
    </div>;
  }
}

function Preview({ report }: { report: ReportDocument }) {
  return (
    <article className="report-preview">
      <h4>{report.title}</h4>
      <p>작성 시각 (UTC) · <time dateTime={report.authoredAt}>{report.authoredAt}</time></p>
      {report.sections.map(section => <section key={section.title}>
        <h5>{section.title}</h5>
        {section.blocks.map((block, index) => <PreviewBlock key={index} block={block} />)}
      </section>)}
    </article>
  );
}

function Field({ label, children, error }: {
  label: string; children: ReactElement<{ id?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }>; error?: string;
}) {
  const id = useId();
  return <div className="report-field">
    <label htmlFor={id}>{label}</label>
    {cloneElement(children, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? id + '-error' : undefined })}
    {error && <span className="error" id={id + '-error'}>{error}</span>}
  </div>;
}

export function TuningReportPanel({ analysis, plan, comparison, sqlPlanLinks, rewriteSummary, schemaSummary, scope, project = null, hasSessionWork = false, onOpen,
  planEvidence = noPlanEvidence, sqlScope = scope, integratedInput, integratedControls }: ReportSources & {
  scope: object; project?: LocalProject | null; hasSessionWork?: boolean; onOpen?: (project: LocalProject) => void;
  planEvidence?: SideMap<PlanEvidence | null>; sqlScope?: object;
  integratedInput?: Omit<IntegratedInput, 'analysis' | 'plan' | 'comparison' | 'correlation'>;
  integratedControls?: IntegratedControls;
}) {
  const [initial] = useState(() => project ? restoreDraft(project) : { title: '', purpose: '', memo: '', measurements: emptyMeasurements });
  const [title, setTitle] = useState(initial.title);
  const [purpose, setPurpose] = useState(initial.purpose);
  const [memo, setMemo] = useState(initial.memo);
  const [authoredAt] = useState(() => project?.createdAt ?? new Date().toISOString());
  const [measurements, setMeasurements] = useState<Measurements>(initial.measurements);
  const [linkedScope, setLinkedScope] = useState<object | null>(null);
  const [ssms, setSsms] = useState<SsmsSummary | null>(() => project?.content.ssms ?? null);
  const [ssmsScope, setSsmsScope] = useState<object | null>(null);
  const [ssmsRestored, setSsmsRestored] = useState(!!project?.content.ssms);
  const [ssmsWork, setSsmsWork] = useState(false);
  const [statisticsEvidence, setStatisticsEvidence] = useState<StatisticsEvidence | null>(null);
  const [links, setLinks] = useState<SideMap<PlanStatisticsLink | null>>({ before: null, after: null });
  const correlation = useMemo(() => correlate(planEvidence, statisticsEvidence, links, sqlScope),
    [planEvidence, statisticsEvidence, links, sqlScope]);
  const integratedBlocks = useMemo(() => correlationBlocks(correlation), [correlation]);
  const exportCorrelation = ssms && !ssmsRestored && statisticsEvidence?.summary === ssms ? integratedBlocks : undefined;
  useLayoutEffect(() => {
    const expired = measurementSides.filter(side => correlation.status[side] === 'stale' && !links[side]?.stale);
    if (expired.length) setLinks(previous => {
      const next = { ...previous };
      for (const side of expired) if (next[side] === links[side] && next[side]) next[side] = { ...next[side]!, stale: true };
      return next;
    });
  }, [correlation, links]);
  const [open, setOpen] = useState(false);
  const previewRegion = useRef<HTMLElement>(null);
  const [integratedOpen, openIntegrated] = useState(false);
  const [progress, setProgress] = useState<ProgressMap>(() => new Map());
  const { rows: currentIndexReviews, indexAssessment } = useIndexReviews(plan, integratedInput?.schemaScope);
  const controls = useMemo(() => integratedControls ? { ...integratedControls, indexAssessment } : undefined, [indexAssessment, integratedControls]);
  const input = useMemo(() => ({ ...integratedInput, analysis, plan, comparison, correlation, indexAssessments: currentIndexReviews }),
    [analysis, comparison, correlation, currentIndexReviews, integratedInput, plan]);
  const integrated = useMemo(() => !!integratedControls && (integratedOpen || open) ? integrateTuning(input) : null,
    [input, !!integratedControls, integratedOpen, open]);
  useLayoutEffect(() => {
    if (integrated) setProgress(previous => retainProgress(integrated, previous));
  }, [integrated]);
  const integratedReport = useMemo(() => integrated && open && (integrated.items.length || input.schema) ?
    integratedReportBlocks(integrated, summarizeIntegrated(integrated, progress)) : undefined, [integrated, open, input.schema, progress]);
  const [reviewed, setReviewed] = useState<ReportDocument | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<{ error: boolean; text: string }>();
  const association = project && !linkedScope ? 'reconnect' : measurementLink(scope, linkedScope);
  const ssmsAssociation = ssmsRestored && !ssmsScope ? 'reconnect' : measurementLink(scope, ssmsScope);
  const representative = useMemo<ReportSsms | undefined>(() => ssms ?
    { summary: ssms, association: ssmsAssociation, restored: ssmsRestored } : undefined, [ssms, ssmsAssociation, ssmsRestored]);
  const observed = useMemo(() => evaluateMeasurements(measurements), [measurements]);
  const past = project?.content.snapshot ?? null;
  const hasComparison = !!comparison && comparison.snapshot.mode !== 'pending';
  const hasSources = !!(analysis || plan || hasComparison);
  const needsSources = past ? !!((past.sql && !analysis) || (past.plan && !plan) || (past.comparison && !hasComparison) || (past.schema && !schemaSummary)) : !hasSources;
  const comparisonSnapshot = comparison?.snapshot ?? null;
  const currentSnapshot = useMemo(() => captureSnapshot(analysis, plan, comparisonSnapshot, applicationVersion,
    new Date().toISOString(), rewriteSummary, schemaSummary), [analysis, plan, comparisonSnapshot, rewriteSummary, schemaSummary]);
  const statisticsSnapshot = useMemo(() => !currentSnapshot && integratedControls && correlation.evidence
    ? captureSnapshot(null, null, null, applicationVersion, new Date().toISOString(), undefined, undefined,
      summarizeIntegrated(integrated ?? integrateTuning(input), progress)) : null,
    [correlation.evidence, currentSnapshot, input, integrated, integratedControls, progress]);
  function enrichSnapshot(snapshot: NonNullable<typeof currentSnapshot>) {
    const withPlan = plan ? withIndexSnapshot(withBottleneckSnapshot(snapshot, plan), plan) : snapshot;
    if (!integratedControls || snapshot === past) return withPlan;
    return { ...withPlan, integrated: summarizeIntegrated(integrated ?? integrateTuning(input), progress) };
  }
  const report = useMemo(() => open ? buildReport({ title, purpose, memo, authoredAt }, { analysis, plan, comparison, sqlPlanLinks, rewriteSummary, schemaSummary,
    archive: project ? { snapshot: past, needsSources } : undefined, integrated: integratedReport }, measurements, observed, association, representative, exportCorrelation) : null,
  [open, title, purpose, memo, authoredAt, analysis, plan, comparison, sqlPlanLinks, rewriteSummary, schemaSummary, project, past, needsSources, measurements, observed, association, representative,
    exportCorrelation, integratedReport]);
  const ready = reviewed === report && !observed.invalid;
  useLayoutEffect(() => {
    if (open) previewRegion.current?.focus();
  }, [open]);

  function requestDownload(format: 'md' | 'html') {
    if (!report || !ready) return;
    const label = format === 'md' ? 'Markdown' : 'HTML';
    try {
      downloadReport(report, format);
      setDownloadStatus({ error: false, text: label + ' 다운로드를 요청했습니다.' });
    } catch {
      setDownloadStatus({ error: true, text: label + ' 다운로드를 준비하지 못했습니다. 다시 시도하세요.' });
    }
  }

  function setField<K extends keyof Measurements>(key: K, value: Measurements[K]) {
    setMeasurements(previous => ({ ...previous, [key]: value }));
    if (key === 'conditions') invalidateSsms();
  }

  function invalidateSsms() {
    if (!ssmsRestored) {
      setSsms(null);
      setSsmsScope(null);
    }
  }

  function adoptSsms(summary: SsmsSummary | null) {
    setSsms(summary);
    setSsmsScope(null);
    setSsmsRestored(false);
  }

  function setCorrelationLink(side: MeasurementSide, evidence: LinkEvidence | null) {
    const link = evidence ? makeLink(planEvidence[side], statisticsEvidence?.runs[side] ?? [], sqlScope, evidence) : null;
    setLinks(previous => ({ ...previous, [side]: link }));
  }

  return (
    <>
    {controls && <IntegratedTuningPanel model={integrated} active={integratedOpen} toggle={openIntegrated} progress={progress}
      setProgress={setProgress} controls={controls} history={past?.integrated} />}
    <section className="panel tuning-report" aria-labelledby="tuning-report-heading">
      <header className="panel-header"><h2 id="tuning-report-heading" tabIndex={-1}>튜닝 보고서</h2></header>
      <div className="analysis-body report-body">
        <div className="report-field-grid">
          <Field label="분석 사례 제목"><input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} /></Field>
          <Field label="분석 목적 또는 메모"><textarea value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={4000} rows={2} /></Field>
          <Field label="별도 메모"><textarea value={memo} onChange={e => setMemo(e.target.value)} maxLength={4000} rows={2} /></Field>
        </div>
        {onOpen && <LocalProjectControls project={project} draft={{ title, purpose, memo, measurements, ssms: ssms ?? undefined }} authoredAt={authoredAt}
          snapshot={currentSnapshot ?? statisticsSnapshot ?? past} enrichSnapshot={enrichSnapshot}
          hasSessionWork={hasSessionWork || ssmsWork} invalid={observed.invalid} onOpen={onOpen} />}
        {project && <div className="project-history">
          <p>{needsSources ? '원본 재연결 필요 · SQL을 다시 입력하고 실행계획 파일을 다시 선택하세요.'
            : '현재 자료는 이 세션에서 새로 분석했습니다. 이전 기록은 별도로 표시됩니다.'}</p>
          {past?.schema && !schemaSummary && <p>이전 오프라인 스키마 집계를 표시합니다. 전제조건을 재평가하려면 스키마를 다시 입력하세요.</p>}
          <details className="report-group">
            <summary>이전 분석 스냅샷</summary>
            {past ? snapshotBlocks(past, needsSources).map((block, index) => <PreviewBlock key={index} block={block} />)
              : <p>자료 없음</p>}
          </details>
        </div>}
        <ul className="report-inventory" aria-label="분석 자료 포함 현황">
          <li>SQL 정적 분석 · <strong>{analysis ? '포함' : '자료 없음'}</strong></li>
          <li>실행계획 파일 · <strong>{plan ? '포함' : '자료 없음'}</strong></li>
          {schemaSummary && <li>오프라인 스키마 · <strong>집계 포함</strong></li>}
          <li>전후 실행계획 비교 · <strong>{comparison ? '포함' : '자료 없음'}</strong></li>
        </ul>
        <SsmsStatisticsPanel conditions={measurements.conditions} onAdopt={adoptSsms}
          onInvalidate={invalidateSsms} onWork={() => setSsmsWork(true)} onEvidence={setStatisticsEvidence} />
        <PlanStatisticsLinks model={correlation} restored={ssmsRestored} onLink={setCorrelationLink}>
          {integratedBlocks.map((block, index) => <PreviewBlock key={index} block={block} />)}
        </PlanStatisticsLinks>
        {ssms && <div className="report-link">
          <p>{ssmsRestored ? '프로젝트에서 복원한 SSMS 집계 · 원본 메시지 없이 저장된 수치' :
            '대표 측정값 · 사용자가 선택한 SSMS 집계'}</p>
          <p role="status">{linkLabels[ssmsAssociation]}</p>
          {ssmsRestored && <details className="report-group">
            <summary>저장된 SSMS 집계 보기</summary>
            {ssmsReportBlocks(ssms, linkLabels[ssmsAssociation]).map((block, index) => <PreviewBlock key={index} block={block} />)}
          </details>}
          <div className="report-actions">
            <button type="button" disabled={!hasSources || (ssmsRestored && needsSources) || ssmsAssociation === 'linked'}
              onClick={() => setSsmsScope(scope)}>
              {hasComparison ? '현재 선택한 전후 실행계획과 SSMS 측정 연결 확인' : '현재 분석 자료와 SSMS 측정 연결 확인'}
            </button>
            {ssmsScope && <button type="button" onClick={() => setSsmsScope(null)}>SSMS 측정 연결 해제</button>}
            <button type="button" onClick={() => adoptSsms(null)}>SSMS 대표 측정값 선택 해제</button>
          </div>
        </div>}
        <details className="report-group">
          <summary>사용자 실측 성능 입력</summary>
          <p>외부에서 측정한 수치를 입력하세요. 빈 값과 0은 따로 기록합니다.</p>
          <div className="report-field-grid">
            <Field label="실행시간 단위"><select value={measurements.elapsedUnit}
              onChange={e => setField('elapsedUnit', e.target.value as TimeUnit)}>
              <option value="ms">밀리초 (ms)</option><option value="s">초 (s)</option>
            </select></Field>
            <Field label="CPU 시간 단위"><select value={measurements.cpuUnit}
              onChange={e => setField('cpuUnit', e.target.value as TimeUnit)}>
              <option value="ms">밀리초 (ms)</option><option value="s">초 (s)</option>
            </select></Field>
          </div>
          <p>읽기 단위는 8 KiB 페이지입니다.</p>
          {observed.rows.map(row => <fieldset key={row.key}>
            <legend>{metricLabels[row.key]}</legend>
            <div className="report-field-grid">
              {(['before', 'after'] as const).map(side => {
                const label = (side === 'before' ? '튜닝 전 ' : '튜닝 후 ') + metricLabels[row.key];
                return <Field key={side} label={label} error={row[side].error}>
                  <input type="text" inputMode="decimal" maxLength={64} value={measurements.values[row.key][side]}
                    onChange={event => setField('values', { ...measurements.values,
                      [row.key]: { ...measurements.values[row.key], [side]: event.target.value } })} />
                </Field>;
              })}
            </div>
          </fieldset>)}
          <div className="report-field-grid">
            <Field label="측정 시점"><input type="datetime-local" value={measurements.measuredAt}
              onChange={e => setField('measuredAt', e.target.value)} /></Field>
            <Field label="측정 방법"><input value={measurements.method} maxLength={300}
              onChange={e => setField('method', e.target.value)} /></Field>
            <Field label="측정 조건 설명"><textarea value={measurements.context} maxLength={1500}
              onChange={e => setField('context', e.target.value)} rows={2} /></Field>
          </div>
          <details className="report-group">
            <summary>선택 측정 정보</summary>
            <div className="report-field-grid">
              <Field label="반복 실행 횟수" error={observed.repetitions.error}><input inputMode="numeric" maxLength={16}
                value={measurements.repetitions}
                onChange={e => setField('repetitions', e.target.value)} />
              </Field>
              <Field label="집계 방식"><select value={measurements.aggregation}
                onChange={e => setField('aggregation', e.target.value)}>
                <option value="">미입력</option><option>단일 관측</option><option>평균</option><option>중앙값</option>
                <option>최솟값</option><option>최댓값</option><option>95번째 백분위</option><option>기타</option>
              </select></Field>
              <Field label="SQL Server 버전"><input value={measurements.serverVersion} maxLength={150}
                onChange={e => setField('serverVersion', e.target.value)} /></Field>
              <Field label="데이터 규모 또는 조건"><input value={measurements.dataScope} maxLength={300}
                onChange={e => setField('dataScope', e.target.value)} /></Field>
              <Field label="적용한 튜닝 작업"><textarea value={measurements.changes} maxLength={1500}
                onChange={e => setField('changes', e.target.value)} rows={2} /></Field>
            </div>
          </details>
        </details>
        <details className="report-group">
          <summary>측정 조건 확인</summary>
          <p>조건 상태는 사용자가 선택한 확인 기록입니다.</p>
          <div className="report-field-grid">
            {conditionKeys.map(key => <Field key={key} label={conditionLabels[key]}>
              <select value={measurements.conditions[key]} onChange={e => setField('conditions',
                { ...measurements.conditions, [key]: e.target.value as ConditionStatus })}>
                {(Object.entries(statuses)).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select>
            </Field>)}
          </div>
        </details>
        {observed.hasValues && <div className="report-link">
          <p role="status">{linkLabels[association]}</p>
          <div className="report-actions">
            <button type="button" disabled={!hasSources || observed.invalid || association === 'linked'}
              onClick={() => setLinkedScope(scope)}>현재 분석 자료와 연결 확인</button>
            {linkedScope && <button type="button" onClick={() => setLinkedScope(null)}>실측 연결 해제</button>}
          </div>
        </div>}
        <div className="report-actions">
          <button type="button" className="analyze" aria-controls="report-preview" aria-expanded={open}
            onClick={() => { setOpen(value => !value); setReviewed(null); setDownloadStatus(undefined); }}>{open ? '미리보기 닫기' : '보고서 미리보기'}</button>
        </div>
        {report && <section id="report-preview" className="report-preview-region" aria-label="보고서 미리보기" tabIndex={-1} ref={previewRegion}>
          <h3>보고서 미리보기</h3>
          <Preview report={report} />
          <p>메모와 측정 설명을 확인한 후 로컬 파일로 내려받을 수 있습니다.</p>
          <label className="report-review">
            <input type="checkbox" checked={reviewed === report} disabled={observed.invalid}
              onChange={event => { setReviewed(event.target.checked ? report : null); setDownloadStatus(undefined); }} />
            미리보기에서 메모와 측정 정보의 민감정보를 확인했습니다.
          </label>
          {observed.invalid && <p className="error">잘못된 숫자 입력을 수정한 뒤 내보내세요.</p>}
          <div className="report-actions">
            <button type="button" disabled={!ready} onClick={() => requestDownload('md')}>Markdown 다운로드</button>
            <button type="button" disabled={!ready} onClick={() => requestDownload('html')}>HTML 다운로드</button>
          </div>
          {ready && downloadStatus && <p role={downloadStatus.error ? 'alert' : 'status'}
            className={downloadStatus.error ? 'error' : undefined}>{downloadStatus.text}</p>}
        </section>}
      </div>
    </section>
    </>
  );
}
