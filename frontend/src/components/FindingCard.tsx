import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { rewriteKey, type GenerateRewrite, type RewriteOption } from '../rewriteCandidates';
import { useSchema } from '../schema/schemaContext';
import { requiresBlock } from '../schema/schemaModels';
import { DiagnosticEvidence } from '../schema/SchemaEvidence';
import { RewriteDetails } from './RewriteDetails';
import type { Finding, ImprovementSuggestion, SqlRange } from '../types/analysis';

export const FindingCard = memo(function FindingCard({ finding, index, selected, compact, onSelect, renderLink, options, generateRewrite, onLocate }: {
  finding: Finding;
  index: number;
  selected: boolean;
  compact: boolean;
  onSelect: (index: number, finding: Finding) => void;
  renderLink?: (finding: Finding) => ReactNode;
  options?: RewriteOption[];
  generateRewrite?: GenerateRewrite;
  onLocate?: (range: SqlRange) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const schema = useSchema();
  const evidence = schema?.diagnostics.get(index);
  const improvement = finding.improvement;
  const legacy = options?.find(option => option.state === 'eligible' && ['year-range', 'or-in'].includes(option.pattern));
  const schemaBlocks = legacy && requiresBlock(schema?.candidates.get(rewriteKey(legacy)));
  const candidate = improvement?.suggestionType === 'conditional-sql' && (!options || legacy) &&
    !schemaBlocks && !schema?.pending ? improvement.candidateSql : null;
  const verify = legacy && generateRewrite ? async (signal: AbortSignal) => {
    const preview = await generateRewrite(legacy, signal);
    return preview?.validation === 'passed' && preview.candidateSql === candidate;
  } : undefined;
  const shortGuide = (!compact || expanded) && <dl>
    <dt>개선 방향</dt><dd>{finding.suggestion}</dd>
    <dt>검증 방법</dt><dd>{finding.verification}</dd>
  </dl>;
  return (
    <li className="finding">
      <button className="finding-link" type="button" aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(index, finding)}>
        <span className="finding-meta">{finding.ruleId} · {finding.severity === 'warning' ? '경고' : '정보'}</span>
        <strong>{finding.title}</strong>
        <span className="location">{finding.startLine}행 {finding.startColumn}열 ↗</span>
      </button>
      <p>{finding.message}</p>
      {compact && <span className="finding-measurement">도구 실측 · 미측정</span>}
      {!compact && <>
        {shortGuide}
        {candidate && <Candidate key={schema?.revision} sql={candidate} ruleId={finding.ruleId} verify={verify} />}
      </>}
      {(compact || improvement) && <details className="improvement-details" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>적용 조건과 검증 체크리스트</summary>
        {expanded && <>
          {compact && shortGuide}
          {compact && candidate && <Candidate key={schema?.revision} sql={candidate} ruleId={finding.ruleId} verify={verify} />}
          {improvement && <ImprovementDetails improvement={improvement} />}
          {compact && renderLink?.(finding)}
        </>}
      </details>}
      {evidence && <DiagnosticEvidence key={schema?.revision} item={evidence} />}
      {options?.length && generateRewrite && onLocate
        ? <RewriteDetails options={options} ruleId={finding.ruleId} generate={generateRewrite} onLocate={onLocate} /> : null}
      {!compact && renderLink?.(finding)}
    </li>
  );
});

function Candidate({ sql, ruleId, verify }: { sql: string; ruleId: string; verify?: (signal: AbortSignal) => Promise<boolean> }) {
  const [copyStatus, setCopyStatus] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function copyCandidate() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      if (verify && !await verify(controller.signal)) {
        if (!controller.signal.aborted) setCopyStatus('현재 원문 범위의 후보를 구문 검증하지 못했습니다.');
        return;
      }
      if (controller.signal.aborted) return;
      await navigator.clipboard.writeText(sql);
      setCopyStatus('후보 SQL을 복사했습니다.');
    } catch {
      if (!controller.signal.aborted) setCopyStatus('후보를 검증하거나 클립보드에 복사할 수 없습니다.');
    }
  }
  return (
    <div className="candidate">
      <h3>조건부 SQL 후보 · 검증 전 예시</h3>
      <p>{ruleId === 'SQL002'
        ? '강조된 YEAR 호출과 비교 연도를 포함한 조건식 전체에 대한 예시입니다.'
        : '강조된 OR 조건 그룹 전체에 대한 예시입니다.'} 실행과 결과 동등성은 검증 전입니다.</p>
      <pre><code>{sql}</code></pre>
      <button type="button" className="copy-candidate" onClick={() => void copyCandidate()}>후보 SQL 복사</button>
      <span className="copy-status" role="status">{copyStatus}</span>
    </div>
  );
}

function ImprovementDetails({ improvement }: { improvement: ImprovementSuggestion }) {
  return <>
    <p>구문 패턴 인식 신뢰도 {improvement.confidence === 'high' ? '높음' : improvement.confidence} · 실행 성능 미측정</p>
    <dl>
      <dt>적용 전 확인사항</dt>
      <dd><ul>{improvement.preconditions.map(item => <li key={item}>{item}</li>)}</ul></dd>
      <dt>의미 변경 위험</dt>
      <dd><ul>{improvement.semanticRisks.map(item => <li key={item}>{item}</li>)}</ul></dd>
      <dt>검증 체크리스트</dt>
      <dd><ol>{improvement.verificationSteps.map(item => <li key={item}>{item}</li>)}</ol></dd>
    </dl>
  </>;
}
