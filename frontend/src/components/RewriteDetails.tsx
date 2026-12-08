import { useEffect, useRef, useState } from 'react';
import { guideNotes, patternLabels, patternPrerequisites, reasonLabels, rewriteKey, stateLabels, type GenerateRewrite, type RewriteOption, type RewritePreview } from '../rewriteCandidates';
import type { SqlRange } from '../types/analysis';
import { useSchema } from '../schema/schemaContext';
import { requiresBlock } from '../schema/schemaModels';
import { RequirementEvidence } from '../schema/SchemaEvidence';

export function RewriteDetails({ options, ruleId, generate, onLocate }: {
  options: RewriteOption[]; ruleId: string; generate: GenerateRewrite; onLocate: (range: SqlRange) => void;
}) {
  const [open, setOpen] = useState(false);
  const schema = useSchema();
  const available = options.filter(option => option.state === 'eligible')
    .map(option => schema?.candidates.get(rewriteKey(option))).filter(assessment => !requiresBlock(assessment));
  const confirmed = available.some(assessment => assessment?.requirements.length &&
    assessment.requirements.every(item => item.state === 'satisfied'));
  const summary = schema?.pending ? '스키마 확인 중' : confirmed ? '확인한 전제조건 충족' :
    available.length ? '조건부 생성 가능' :
    options[0].state === 'eligible' ? '스키마 전제조건 보류' : stateLabels[options[0].state];
  return <details className="rewrite-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>개선 SQL 검토 · {summary}</summary>
    {open && options.map(option => option.state === 'eligible'
      ? <RewriteCandidate key={rewriteKey(option) + '/' + schema?.revision} option={option} ruleId={ruleId} generate={generate} onLocate={onLocate} />
      : <div key={option.pattern}>
        {option.reason && <p>{reasonLabels[option.reason]}</p>}
        {guideNotes[option.pattern] && <p>{guideNotes[option.pattern]}</p>}
      </div>)}
  </details>;
}

export function RewriteCandidate({ option, ruleId, generate, onLocate }: {
  option: RewriteOption; ruleId: string; generate: GenerateRewrite; onLocate: (range: SqlRange) => void;
}) {
  const [preview, setPreview] = useState<RewritePreview>();
  const schema = useSchema();
  const assessment = preview?.schemaAssessment ?? schema?.candidates.get(rewriteKey(option));
  const blocked = requiresBlock(assessment);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [whole, setWhole] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function request() {
    if (blocked || schema?.pending) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setPreview(undefined);
    setCopied('');
    try {
      const next = await generate(option, controller.signal);
      if (!controller.signal.aborted) setPreview(next);
    } catch {
      if (!controller.signal.aborted) setError('개선 SQL 생성 요청을 완료하지 못했습니다.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function copy(value: string | null) {
    if (blocked || schema?.pending || preview?.validation !== 'passed' || active.current?.signal.aborted || value === null) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied('검토용 SQL을 복사했습니다.');
    } catch {
      setCopied('클립보드에 복사할 수 없습니다.');
    }
  }
  return <section className="rewrite-candidate" aria-label={patternLabels[option.pattern]}>
    <h4>{ruleId} · {patternLabels[option.pattern]}</h4>
    {assessment ? <RequirementEvidence assessment={assessment} /> : <p>{patternPrerequisites[option.pattern]} · 미확인</p>}
    {option.overlapsAnother && <p>변경 범위가 겹치는 대안입니다. 각각 같은 원문을 대상으로 검토하세요.</p>}
    <div className="rewrite-actions">
      <button type="button" disabled={busy || blocked || schema?.pending} onClick={() => void request()}>개선 SQL 생성 및 검증</button>
      {option.range && <button type="button" onClick={() => onLocate(option.range!)}>변경 범위로 이동</button>}
    </div>
    {blocked && <p>{reasonLabels['schema-precondition']}</p>}
    {busy && <p role="status">ScriptDom으로 검증 중입니다.</p>}
    {error && <p role="alert">{error}</p>}
    {preview?.validation === 'passed' && !blocked && !schema?.pending && <>
      <p>ScriptDom 구문·AST 검증 통과 · 결과 동등성 미검증 · 실제 성능 미측정</p>
      <p>변경 범위 · {preview.scope === 'statement' ? 'Statement 전체' : '조건식 조각'}</p>
      <div className="rewrite-diff" aria-label="변경 전후 비교">
        <div><h5>기존 SQL</h5><pre><code><del>{preview.originalSql}</del></code></pre></div>
        <div><h5>개선 SQL</h5><pre><code><ins>{preview.candidateSql}</ins></code></pre></div>
      </div>
      <div className="rewrite-actions">
        <button type="button" onClick={() => void copy(preview.candidateSql)}>
          {preview.scope === 'statement' ? '분기 초안 복사' : '개선 조건식 복사'}
        </button>
        {preview.scope === 'expression' && <>
          <button type="button" onClick={() => void copy(preview.candidateStatement)}>검토용 전체 문장 복사</button>
          <button type="button" aria-expanded={whole} onClick={() => setWhole(previous => !previous)}>전체 문장 비교</button>
        </>}
      </div>
      {whole && preview.scope === 'expression' && <div className="rewrite-diff" aria-label="전체 문장 전후 비교">
        <div><h5>기존 문장</h5><pre><code>{preview.originalStatement}</code></pre></div>
        <div><h5>검토용 문장</h5><pre><code>{preview.candidateStatement}</code></pre></div>
      </div>}
      {copied && <p role="status">{copied}</p>}
      <h5>실행 전 확인사항</h5>
      <ul>{preview.preconditions.map(choice => <li key={choice.code}>{choice.description}</li>)}</ul>
      <h5>의미 변경 위험</h5>
      <ul>{preview.semanticRisks.map(risk => <li key={risk}>{risk}</li>)}</ul>
      <p>같은 데이터·파라미터에서 NULL·경계·오류, 중복을 포함한 모든 결과 행과 형식·필요한 순서를 확인하세요.
        같은 조건으로 실제 계획과 STATISTICS IO/TIME을 반복 측정해 논리적 읽기·CPU·경과시간을 비교하세요.</p>
    </>}
    {preview && preview.validation !== 'passed' && <p role="alert">{reasonLabels[preview.reason ?? 'validation-failed']}</p>}
  </section>;
}
