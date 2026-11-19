import type { ReactNode } from 'react';
import type { AnalysisResult, Finding, SqlRange } from '../types/analysis';
import { FindingCard } from './FindingCard';

export type AnalysisState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'result'; result: AnalysisResult };

export function AnalysisPanel({ state, onSelect, renderLink }: {
  state: AnalysisState; onSelect: (range: SqlRange) => void; renderLink?: (finding: Finding) => ReactNode;
}) {
  const result = state.kind === 'result' ? state.result : null;
  return (
    <section className="panel" aria-labelledby="analysis-heading" aria-busy={state.kind === 'loading'}>
      <header className="panel-header">
        <h2 id="analysis-heading">분석 결과</h2>
        {result?.parseSucceeded && <span className="count">검토 항목 {result.findings.length}개</span>}
      </header>
      <div className="analysis-body">
        <div role="status">
          {state.kind === 'idle' && <p>SQL을 입력하고 분석 버튼을 누르세요.</p>}
          {state.kind === 'loading' && <p>SQL을 분석하고 있습니다.</p>}
          {result?.parseSucceeded && result.findings.length === 0 &&
            <p>현재 지원하는 분석 규칙에서 검토 항목이 발견되지 않았습니다.</p>}
          {result?.parseSucceeded && result.findings.length > 0 &&
            <span className="sr-only">검토 항목 {result.findings.length}개를 발견했습니다.</span>}
        </div>
        {state.kind === 'error' && <p className="error" role="alert">{state.message}</p>}
        {result && !result.parseSucceeded && (
          <div className="error" role="alert">
            <h3>SQL 구문 오류</h3>
            <ul>{result.parseErrors.map((error, index) => (
              <li key={index}>{error.line}행 {error.column}열 · {error.message}</li>
            ))}</ul>
          </div>
        )}
        {result && result.findings.length > 0 && (
          <ul className="findings">{result.findings.map(finding => (
            <FindingCard key={`${finding.ruleId}-${finding.startLine}-${finding.startColumn}`}
              finding={finding} onSelect={() => onSelect(finding)} link={renderLink?.(finding)} />
          ))}</ul>
        )}
        {result && <p className="disclaimer">{result.disclaimer}</p>}
      </div>
    </section>
  );
}
