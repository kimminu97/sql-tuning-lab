import { useState, type ReactNode } from 'react';
import type { Finding, ImprovementSuggestion } from '../types/analysis';

export function FindingCard({ finding, onSelect, link }: { finding: Finding; onSelect: () => void; link?: ReactNode }) {
  return (
    <li className="finding">
      <button className="finding-link" type="button" onClick={onSelect}>
        <span className="finding-meta">{finding.ruleId} · {finding.severity === 'warning' ? '경고' : '정보'}</span>
        <strong>{finding.title}</strong>
        <span className="location">{finding.startLine}행 {finding.startColumn}열 ↗</span>
      </button>
      <p>{finding.message}</p>
      <dl>
        <dt>개선 방향</dt>
        <dd>{finding.suggestion}</dd>
        <dt>검증 방법</dt>
        <dd>{finding.verification}</dd>
      </dl>
      {finding.improvement && <ImprovementDetails improvement={finding.improvement} ruleId={finding.ruleId} />}
      {link}
    </li>
  );
}

function ImprovementDetails({ improvement, ruleId }: { improvement: ImprovementSuggestion; ruleId: string }) {
  const [copyStatus, setCopyStatus] = useState('');
  const candidate = improvement.suggestionType === 'conditional-sql' ? improvement.candidateSql : null;

  async function copyCandidate(sql: string) {
    try {
      await navigator.clipboard.writeText(sql);
      setCopyStatus('후보 SQL을 복사했습니다.');
    } catch {
      setCopyStatus('클립보드에 복사할 수 없습니다. 코드 영역에서 직접 복사하세요.');
    }
  }

  return (
    <>
      {candidate && (
        <div className="candidate">
          <h3>조건부 SQL 후보 · 검증 전 예시</h3>
          <p>{ruleId === 'SQL002'
            ? '강조된 YEAR 호출과 비교 연도를 포함한 조건식 전체에 대한 예시입니다.'
            : '강조된 OR 조건 그룹 전체에 대한 예시입니다.'} 실행과 결과 동등성은 검증 전입니다.</p>
          <pre><code>{candidate}</code></pre>
          <button type="button" className="copy-candidate" onClick={() => void copyCandidate(candidate)}>
            후보 SQL 복사
          </button>
          <span className="copy-status" role="status">{copyStatus}</span>
        </div>
      )}
      <details className="improvement-details">
        <summary>적용 조건과 검증 체크리스트</summary>
        <p>구문 패턴 인식 신뢰도 {improvement.confidence === 'high' ? '높음' : improvement.confidence} · 실행 성능 미측정</p>
        <dl>
          <dt>적용 전 확인사항</dt>
          <dd><ul>{improvement.preconditions.map(item => <li key={item}>{item}</li>)}</ul></dd>
          <dt>의미 변경 위험</dt>
          <dd><ul>{improvement.semanticRisks.map(item => <li key={item}>{item}</li>)}</ul></dd>
          <dt>검증 체크리스트</dt>
          <dd><ol>{improvement.verificationSteps.map(item => <li key={item}>{item}</li>)}</ol></dd>
        </dl>
      </details>
    </>
  );
}
