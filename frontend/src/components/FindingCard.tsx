import { memo, useState, type ReactNode } from 'react';
import type { Finding, ImprovementSuggestion } from '../types/analysis';

export const FindingCard = memo(function FindingCard({ finding, index, selected, compact, onSelect, renderLink }: {
  finding: Finding;
  index: number;
  selected: boolean;
  compact: boolean;
  onSelect: (index: number, finding: Finding) => void;
  renderLink?: (finding: Finding) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const improvement = finding.improvement;
  const candidate = improvement?.suggestionType === 'conditional-sql' ? improvement.candidateSql : null;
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
        {candidate && <Candidate sql={candidate} ruleId={finding.ruleId} />}
      </>}
      {(compact || improvement) && <details className="improvement-details" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>적용 조건과 검증 체크리스트</summary>
        {expanded && <>
          {compact && shortGuide}
          {compact && candidate && <Candidate sql={candidate} ruleId={finding.ruleId} />}
          {improvement && <ImprovementDetails improvement={improvement} />}
          {compact && renderLink?.(finding)}
        </>}
      </details>}
      {!compact && renderLink?.(finding)}
    </li>
  );
});

function Candidate({ sql, ruleId }: { sql: string; ruleId: string }) {
  const [copyStatus, setCopyStatus] = useState('');
  async function copyCandidate() {
    try {
      await navigator.clipboard.writeText(sql);
      setCopyStatus('후보 SQL을 복사했습니다.');
    } catch {
      setCopyStatus('클립보드에 복사할 수 없습니다. 코드 영역에서 직접 복사하세요.');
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
