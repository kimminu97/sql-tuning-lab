import { ExecutionPlanPanel, type PlanNavigation } from './components/ExecutionPlanPanel';
import type { PlanDiagnosticLink } from './components/BottleneckPanel';
import { PlanComparisonPanel } from './components/PlanComparisonPanel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rewriteKey, summarizeRewrites, type GenerateRewrite, type RewritePreview } from './rewriteCandidates';
import { analyzeSql, generateRewrite } from './api/analysisApi';
import { AnalysisPanel, type AnalysisState } from './components/AnalysisPanel';
import { SqlEditor, type SqlEditorHandle } from './components/SqlEditor';
import { describeLink, linkLabels, planStatementLabel, SqlPlanLinkPanel, sqlStatementLabel } from './components/SqlPlanLinkPanel';
import { useSqlPlanLinks, type PlanUpload } from './useSqlPlanLinks';
import type { AnalysisResult, Finding, SqlRange } from './types/analysis';
import { ProcedureStructurePanel } from './components/ProcedureStructurePanel';
import { TuningReportPanel } from './components/TuningReportPanel';
import { type ComparisonReport, type SqlPlanLinkKind } from './report/reportSources';
import type { LocalProject } from './project/localProject';
import type { PlanEvidence, SideMap } from './statistics/planStatistics';
import { SchemaContext, SinglePlanSchemaContext } from './schema/schemaContext';
import { SchemaPanel, type SchemaNavigation } from './schema/SchemaPanel';
import { evaluateSchema, readSchemaPlanObjects, summarizeSchemaIndexes } from './schema/schemaApi';
import { summarizeSchema, type IndexSummary } from './schema/schemaSummary';
import { assessmentKey, type PlanObjectIdentity, type SchemaUse, type SqlSchemaEvidence } from './schema/schemaModels';

import type { IntegratedInput, Navigation, IntegratedLink } from './integrated/integratedAnalysis';

const initialSql = 'SELECT *\nFROM dbo.Orders;';
type PlanDestination = 'plan' | 'bottleneck' | 'index';
type OpenLink = { analysis: AnalysisResult; upload: PlanUpload; sqlStatementKey: string; planStatementKey: string;
  destination: PlanDestination };

export default function App() {
  const [session, setSession] = useState<{ generation: number; project: LocalProject | null }>({ generation: 0, project: null });
  const openProject = useCallback((project: LocalProject) => {
    setSession(previous => ({ generation: previous.generation + 1, project }));
  }, []);
  return <Workspace key={session.generation} project={session.project} openProject={openProject} />;
}

function Workspace({ project, openProject }: { project: LocalProject | null; openProject: (project: LocalProject) => void }) {
  const startingSql = project ? '' : initialSql;
  const [sql, setSql] = useState(startingSql);
  const [state, setState] = useState<AnalysisState>({ kind: 'idle' });
  const [upload, setUpload] = useState<PlanUpload | null>(null);
  const [integratedPlanRequest, setIntegratedPlanRequest] = useState<{ upload: PlanUpload; target: PlanNavigation }>();
  const [integratedSchemaRequest, setIntegratedSchemaRequest] = useState<{ schema: SchemaUse; target: SchemaNavigation }>();
  const [openLink, setOpenLink] = useState<OpenLink | null>(null);
  const [structureRequest, setStructureRequest] = useState<{ key: string; analysis: AnalysisResult }>();
  const [comparisonReport, setComparisonReport] = useState<ComparisonReport | null>(null);
  const [planEvidence, setPlanEvidence] = useState<SideMap<PlanEvidence | null>>({ before: null, after: null });
  const [planInputs, changePlanInput] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const activeResult = useRef<AnalysisResult | null>(null);
  const activeSchema = useRef<SchemaUse | null>(null);
  const [planObjects, setPlanObjects] = useState<{ upload: PlanUpload; identities: ReadonlyMap<string, PlanObjectIdentity> }>();
  const [schema, setSchema] = useState<SchemaUse | null>(null);
  const [schemaRevision, setSchemaRevision] = useState(0);
  const [indexSummary, setIndexSummary] = useState<{ schema: SchemaUse; upload: PlanUpload; result: IndexSummary }>();
  const [schemaResult, setSchemaResult] = useState<{ analysis: AnalysisResult; schema: SchemaUse; value?: SqlSchemaEvidence; error?: string }>();
  const [validations, setValidations] = useState<ReadonlyMap<string, RewritePreview['validation']>>(() => new Map());
  const editor = useRef<SqlEditorHandle>(null);
  const revision = useRef(0);
  const analysis = state.kind === 'result' && state.result.parseSucceeded ? state.result : null;
  const rewriteSummary = useMemo(() => analysis?.rewrites
    ? summarizeRewrites(analysis.findings.length, analysis.rewrites, validations, analysis.structure?.reviews.length)
    : undefined, [analysis, validations]);
  const updateSchema = useCallback((next: SchemaUse | null) => {
    if (next === activeSchema.current) return;
    activeSchema.current = next;
    setSchema(next);
    setSchemaRevision(previous => previous + 1);
    setValidations(new Map());
  }, []);
  useEffect(() => {
    setSchemaResult(undefined);
    if (!analysis || !schema) return;
    const request = new AbortController();
    void evaluateSchema(sql, schema, request.signal).then(value => {
      if (!request.signal.aborted && activeSchema.current === schema && activeResult.current === analysis)
        setSchemaResult({ analysis, schema, value });
    }, error => {
      if (!request.signal.aborted && activeSchema.current === schema && activeResult.current === analysis)
        setSchemaResult({ analysis, schema, error: error instanceof Error ? error.message : '스키마 평가를 완료하지 못했습니다.' });
    });
    return () => request.abort();
  }, [analysis, schema, sql]);
  const currentSchemaResult = schemaResult?.analysis === analysis && schemaResult?.schema === schema ? schemaResult : undefined;
  const schemaContext = useMemo(() => ({
    active: schema, revision: schemaRevision, planBuild: upload?.result.planInformation.build ?? null, pending: !!analysis && !!schema && !currentSchemaResult,
    diagnostics: new Map(currentSchemaResult?.value?.diagnostics.map(item => [item.findingIndex, item])),
    candidates: new Map(currentSchemaResult?.value?.candidates.map(item => [assessmentKey(item.pattern, item.sourceStart, item.sourceLength), item])),
  }), [analysis, currentSchemaResult, schema, schemaRevision, upload]);
  const hasSchema = schema !== null;
  useEffect(() => {
    if (!hasSchema || !upload) { setPlanObjects(undefined); return; }
    const request = new AbortController();
    void readSchemaPlanObjects(upload.snapshot, request.signal).then(rows => {
      if (!request.signal.aborted) setPlanObjects({ upload, identities: new Map(rows.map(row => [row.operatorKey, row.identity])) });
    }, () => {
      if (!request.signal.aborted) setPlanObjects({ upload, identities: new Map() });
    });
    return () => request.abort();
  }, [hasSchema, upload]);
  const missingIndexes = useMemo(() => upload?.result.statements.flatMap(statement => statement.missingIndexes) ?? [], [upload]);
  useEffect(() => {
    setIndexSummary(undefined);
    if (!schema?.planConfirmed || !upload || !missingIndexes.length) return;
    const request = new AbortController();
    void summarizeSchemaIndexes(schema, upload.result.planInformation.build, missingIndexes, request.signal).then(result => {
      if (!request.signal.aborted && activeSchema.current === schema) setIndexSummary({ schema, upload, result });
    }, () => { /* Summary retains the unreviewed count if the request fails. */ });
    return () => request.abort();
  }, [missingIndexes, schema, upload]);
  const schemaSummary = useMemo(() => schema ? summarizeSchema(schema.snapshot, currentSchemaResult?.value,
    indexSummary?.schema === schema && indexSummary.upload === upload ? indexSummary.result : undefined, missingIndexes.length) :
    undefined, [currentSchemaResult, indexSummary, missingIndexes.length, schema, upload]);
  const structureOwners = useMemo(() => {
    const result = new Map<Finding, string>();
    if (analysis?.structure) for (const statement of analysis.structure.statements)
      for (const id of statement.findingIndexes) if (analysis.findings[id]) result.set(analysis.findings[id], statement.key);
    return result;
  }, [analysis]);
  const reportScope = useMemo(() => ({}),
    [sql, state.kind, analysis, upload, planInputs, comparisonReport?.scope, schema]);
  const sqlScope = useMemo(() => ({}), [sql]);
  const links = useSqlPlanLinks(sql, analysis, upload);
  const session = links.current;
  const reportSqlPlanLinks = useMemo(() => {
    if (!session) return undefined;
    const connected = new Map<string, SqlPlanLinkKind>();
    for (const [key, match] of session.automatic)
      if (match.status === 'automatic' && match.planStatementKey) connected.set(key, 'automatic');
    for (const key of session.manual.keys()) connected.set(key, 'manual');
    return connected;
  }, [session]);
  const integratedLinks = useMemo(() => {
    const result = new Map<string, IntegratedLink>();
    if (session) {
      for (const [key, match] of session.automatic)
        if (match.status === 'automatic' && match.planStatementKey)
          result.set(key, { statement: match.planStatementKey, kind: 'automatic', identity: match });
      for (const [key, manual] of session.manual)
        result.set(key, { statement: manual.statement, kind: 'manual', identity: manual });
    }
    return result;
  }, [session?.automatic, session?.manual]);
  const linkedDiagnostics = useMemo(() => {
    if (!session) return undefined;
    const counts = new Map<string, Map<string, number>>();
    for (const finding of session.analysis.findings) {
      if (!finding.statementKey) continue;
      let found = counts.get(finding.statementKey);
      if (!found) counts.set(finding.statementKey, found = new Map());
      found.set(finding.ruleId, (found.get(finding.ruleId) ?? 0) + 1);
    }
    const byPlan = new Map<string, PlanDiagnosticLink>();
    for (const statement of session.analysis.statements ?? []) {
      const link = links.linkFor(statement.statementKey);
      if (!link.planStatementKey || (link.status !== 'manual' && link.status !== 'automatic')) continue;
      let entries = byPlan.get(link.planStatementKey);
      if (!entries) byPlan.set(link.planStatementKey, entries = []);
      entries.push({ kind: link.status, counts: [...(counts.get(statement.statementKey) ?? [])].map(([rule, count]) => ({ rule, count })) });
    }
    return byPlan;
  }, [session, links.linkFor]);
  const navigation = openLink && session && openLink.analysis === session.analysis && openLink.upload === session.upload &&
    links.linkFor(openLink.sqlStatementKey).planStatementKey === openLink.planStatementKey ? openLink : null;

  useEffect(() => () => {
    activeRequest.current?.abort();
    activeResult.current = null;
    activeSchema.current = null;
  }, []);

  const changeSql = useCallback((value: string) => {
    activeRequest.current?.abort();
    setSql(value);
    activeResult.current = null;
    setState({ kind: 'idle' });
    setOpenLink(null);
    setStructureRequest(undefined);
  }, []);

  const changeUpload = useCallback((value: PlanUpload | null) => {
    setUpload(value);
    setOpenLink(null);
    setIntegratedPlanRequest(undefined);
    if (activeSchema.current?.planConfirmed) updateSchema({ ...activeSchema.current, planConfirmed: false });
    if (value === null) changePlanInput(previous => previous + 1);
  }, [updateSchema]);
  const changeComparisonInput = useCallback(() => changePlanInput(previous => previous + 1), []);
  const selectFinding = useCallback((range: SqlRange) => editor.current?.highlight(range), []);
  const clearFinding = useCallback(() => editor.current?.clearHighlight(), []);

  async function analyze() {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    clearFinding();
    setOpenLink(null);
    setStructureRequest(undefined);
    activeResult.current = null;
    setValidations(new Map());
    setState({ kind: 'loading' });
    try {
      const result = await analyzeSql(sql, controller.signal);
      if (!controller.signal.aborted) {
        activeResult.current = result;
        setState({ kind: 'result', result, revision: ++revision.current });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : 'SQL 분석 요청에 실패했습니다.';
        setState({ kind: 'error', message });
      }
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
    }
  }

  const requestRewrite: GenerateRewrite = useCallback(async (option, signal) => {
    if (!analysis || activeResult.current !== analysis || activeSchema.current !== schema ||
        option.state !== 'eligible' || !option.range) return;
    const preview = await generateRewrite(sql, option, signal, schema);
    if (signal.aborted || activeResult.current !== analysis || activeSchema.current !== schema) return;
    if (preview.validation === 'passed' && (preview.range?.sourceStart !== option.range.sourceStart ||
        preview.range.sourceLength !== option.range.sourceLength ||
        sql.slice(option.range.sourceStart, option.range.sourceStart + option.range.sourceLength) !== preview.originalSql))
      return;
    setValidations(previous => new Map(previous).set(rewriteKey(option), preview.validation));
    return preview;
  }, [analysis, schema, sql]);

  const openPlan = useCallback((sqlStatementKey: string, destination: PlanDestination = 'plan') => {
    const target = links.linkFor(sqlStatementKey).planStatementKey;
    if (!session || !target) return;
    setIntegratedPlanRequest(undefined);
    setOpenLink({ analysis: session.analysis, upload: session.upload, sqlStatementKey, planStatementKey: target, destination });
    document.getElementById('plan-heading')?.focus();
  }, [links.linkFor, session]);

  const navigateIntegrated = useCallback((target: Navigation) => {
    if (target.kind === 'sql') { selectFinding(target.range); return; }
    if (target.kind === 'structure') {
      if (analysis && analysis.structure?.statements.some(item => item.key === target.key)) {
        setStructureRequest({ key: target.key, analysis });
        document.getElementById('procedure-heading')?.focus();
      }
      return;
    }
    if (target.kind === 'plan') {
      if (!upload || !upload.result.statements.some(row => row.statementKey === target.statement)) return;
      setOpenLink(null);
      setIntegratedPlanRequest({ upload, target: { planStatementKey: target.statement, plan: target.plan,
        operator: target.operator, proposal: target.proposal, destination: target.proposal ? 'index' : 'plan' } });
      document.getElementById('plan-heading')?.focus();
      return;
    }
    if (target.kind === 'schema' && schema) {
      setIntegratedSchemaRequest({ schema, target: { index: target.index, column: target.column } });
      return;
    }
    document.getElementById(target.kind === 'comparison' ? 'comparison-heading' : 'ssms-heading')?.focus();
  }, [analysis, schema, selectFinding, upload]);
  const integratedInput = useMemo(() => ({
    links: integratedLinks, assessments: schemaContext.candidates, schemaDiagnostics: schemaContext.diagnostics,
    validations, schema: !!schema, schemaScope: schema, schemaPending: schemaContext.pending, schemaError: !!currentSchemaResult?.error,
    environment: schema?.planConfirmed,
    sqlStatus: state.kind === 'loading' ? 'waiting' : state.kind === 'error' || state.kind === 'result' && !analysis ? 'error' :
      state.kind === 'idle' && sql !== startingSql ? 'invalidated' : undefined,
  }) satisfies Omit<IntegratedInput, 'analysis' | 'plan' | 'comparison' | 'correlation'>,
  [analysis, currentSchemaResult?.error, integratedLinks, schema, schemaContext, sql, startingSql, state.kind, validations]);
  const integratedControls = useMemo(() => ({ generate: requestRewrite, locate: selectFinding, navigate: navigateIntegrated }),
    [navigateIntegrated, requestRewrite, selectFinding]);

  const matchingPlan = useCallback((key: string) => {
    if (!session) return undefined;
    const link = links.linkFor(key);
    if (link.status !== 'manual' && link.status !== 'automatic') return undefined;
    const plan = session.upload.result.statements.find(item => item.statementKey === link.planStatementKey);
    return plan ? { kind: link.status, plan } : undefined;
  }, [links.linkFor, session]);

  const renderLink = useCallback((finding: Finding) => {
    const owner = structureOwners.get(finding);
    const structureButton = owner && analysis ? <button type="button" onClick={() => {
      setStructureRequest({ key: owner, analysis });
      selectFinding(finding);
    }}>구조에서 문장 열기</button> : null;
    if (!session) return structureButton;
    const statement = session.analysis.statements?.find(item => item.statementKey === finding.statementKey);
    if (!statement) return <div className="finding-plan-link">{structureButton}
      <p>연결 불확실 · 진단을 독립 SQL 문장 범위에 배정할 수 없습니다.</p></div>;
    const link = links.linkFor(statement.statementKey);
    const plan = session.upload.result.statements.find(item => item.statementKey === link.planStatementKey);
    const review = session.reviewed.get(statement.statementKey);
    const operator = review && plan?.operators.find(item => item.operatorKey === review.operatorKey && item.planKey === review.planKey);
    return (
      <div className="finding-plan-link">
        {structureButton}
        <p>SQL 문장 · {sqlStatementLabel(statement)}</p>
        <p><strong>{linkLabels[link.status]}</strong> · {describeLink(link)}</p>
        {plan && <p>실행계획 문장 · {planStatementLabel(plan)}</p>}
        {schema && finding.ruleId === 'SQL011' && !!plan?.queryPlans?.some(query => query.queryVariantId != null) &&
          <p>연결 문장의 QueryPlan에 변형 ID 기록이 있습니다. OPPO 적용 여부는 선택적 조건의 계획 근거로 확인하세요.</p>}
        {operator && <p>사용자가 지정한 검토 연산자 · {operator.physicalOp} · NodeId {operator.nodeId ?? '미기록'}</p>}
        {plan && <div className="rewrite-actions">
          <button type="button" onClick={() => openPlan(statement.statementKey)}>관련 실행계획 열기</button>
          {analysis?.rewrites && <>
            <button type="button" onClick={() => openPlan(statement.statementKey, 'bottleneck')}>연결 문장 병목 근거</button>
            <button type="button" onClick={() => openPlan(statement.statementKey, 'index')}>연결 문장 인덱스 근거</button>
          </>}
        </div>}
      </div>
    );
  }, [analysis, links.linkFor, openPlan, schema, selectFinding, session, structureOwners]);

  return (
    <SchemaContext.Provider value={schemaContext}>
    <main className="mx-auto max-w-[1440px] px-5 py-8 md:px-10 md:py-12">
      <header className="intro">
        <h1>SQL Tuning Lab</h1>
        <p>SQL Server용 T-SQL 분석 도구입니다. SQL만 붙여넣어 분석을 시작하세요. 실행계획과 스키마는 필요할 때 추가할 수 있습니다.</p>
        <p className="intro-note">DB 연결이나 SQL 실행 없이 검토용 초안을 제공합니다. 성능은 동일한 조건에서 별도로 측정하세요.</p>
        <nav className="workspace-links" aria-label="작업 영역">
          <a href="#analysis-heading">SQL 결과</a>
          <a href="#plan-heading">실행계획</a>
          <a href="#schema-heading">오프라인 스키마</a>
          <a href="#comparison-heading">전후 비교</a>
          <a href="#integrated-heading">종합 검토</a>
          <a href="#tuning-report-heading">보고서·프로젝트</a>
        </nav>
      </header>
      <div className="workspace grid gap-5 lg:grid-cols-[1.25fr_1fr]">
        <section className="panel min-w-0" aria-labelledby="editor-heading">
          <header className="panel-header">
            <h2 id="editor-heading">SQL 편집기</h2>
            <button className="analyze" type="button" onClick={analyze}
              disabled={!sql.trim() || state.kind === 'loading'}>
              {state.kind === 'loading' ? '분석 중…' : 'SQL 분석'}
            </button>
          </header>
          <SqlEditor initialSql={startingSql} onChange={changeSql} editorRef={editor} />
          <p className="editor-help">키보드로 편집기 밖으로 이동하려면 <kbd>Ctrl+M</kbd>을 누른 뒤 <kbd>Tab</kbd>을 누르세요.</p>
        </section>
        <AnalysisPanel state={state} onSelect={selectFinding} onClear={clearFinding}
          renderLink={session || analysis?.structure ? renderLink : undefined} generateRewrite={requestRewrite} rewriteSummary={rewriteSummary} />
      </div>
      <SchemaPanel active={schema} update={updateSchema} hasPlan={!!upload} pending={schemaContext.pending}
        requested={integratedSchemaRequest && integratedSchemaRequest.schema === schema ? integratedSchemaRequest.target : undefined} />
      {currentSchemaResult?.error && <p className="schema-error" role="alert">{currentSchemaResult.error}</p>}
      {analysis?.structure && state.kind === 'result' &&
        <ProcedureStructurePanel key={state.revision} model={analysis.structure} findings={analysis.findings}
          requested={structureRequest?.analysis === analysis ? structureRequest : undefined}
          onLocate={selectFinding} matchingPlan={matchingPlan} openPlan={openPlan} />}
      {session && <SqlPlanLinkPanel statements={session.analysis.statements!} plans={session.upload.result.statements}
        linkFor={links.linkFor} setManual={(key, target) => {
          links.setManual(key, target);
          setOpenLink(previous => previous?.sqlStatementKey === key ? null : previous);
        }} open={openPlan} />}
      <SinglePlanSchemaContext.Provider value={hasSchema && planObjects && planObjects.upload === upload ? planObjects.identities : null}>
      <ExecutionPlanPanel onUpload={changeUpload}
        navigation={integratedPlanRequest && integratedPlanRequest.upload === upload ? integratedPlanRequest.target : navigation} linkedDiagnostics={linkedDiagnostics}
        reviewed={navigation ? session?.reviewed.get(navigation.sqlStatementKey) : undefined}
        onReview={navigation ? review => links.markOperator(navigation.sqlStatementKey, review) : undefined} />
      </SinglePlanSchemaContext.Provider>
      <PlanComparisonPanel onReport={setComparisonReport} onInputChange={changeComparisonInput} onEvidence={setPlanEvidence} />
      <TuningReportPanel analysis={analysis} plan={upload?.result ?? null} comparison={comparisonReport} scope={reportScope}
        sqlPlanLinks={reportSqlPlanLinks} rewriteSummary={rewriteSummary} schemaSummary={schemaSummary}
        project={project} hasSessionWork={sql !== startingSql || state.kind !== 'idle' || planInputs > 0 || !!schema} onOpen={openProject}
        planEvidence={planEvidence} sqlScope={sqlScope} integratedInput={integratedInput} integratedControls={integratedControls} />
    </main>
    </SchemaContext.Provider>
  );
}
