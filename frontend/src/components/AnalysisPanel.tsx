import { memo, type ReactNode } from 'react';
import type { GenerateRewrite, RewriteSummary } from '../rewriteCandidates';
import type { AnalysisResult, Finding, SqlRange } from '../types/analysis';
import { FindingList } from './FindingList';

export type AnalysisState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'result'; result: AnalysisResult; revision: number };

export const AnalysisPanel = memo(function AnalysisPanel({ state, onSelect, onClear, renderLink, generateRewrite, rewriteSummary }: {
  state: AnalysisState;
  onSelect: (range: SqlRange) => void;
  generateRewrite?: GenerateRewrite;
  rewriteSummary?: RewriteSummary;
  onClear: () => void;
  renderLink?: (finding: Finding) => ReactNode;
}) {
  const result = state.kind === 'result' ? state.result : null;
  return (
    <section className="panel" aria-labelledby="analysis-heading" aria-busy={state.kind === 'loading'}>
      <header className="panel-header">
        <h2 id="analysis-heading" tabIndex={-1}>분석 결과</h2>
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
        {rewriteSummary && <p className="rewrite-summary" aria-label="개선 후보 전체 집계">
          생성 가능 진단 {rewriteSummary.eligibleFindings}개 · 후보 {rewriteSummary.eligible}개 · 구문 검증 완료 {rewriteSummary.validated}개
          {' · '}메타데이터 확인 필요 {rewriteSummary.metadata}개 · 구조 개선 가이드 {rewriteSummary.guidance}개
          {' · '}생성 보류 {rewriteSummary.held}개 · 생성 검증 보류 {rewriteSummary.generationHeld}개
        </p>}
        {state.kind === 'result' && state.result.findings.length > 0 &&
          <FindingList key={state.revision} findings={state.result.findings}
            onSelect={onSelect} onClear={onClear} renderLink={renderLink} options={result?.rewrites} generateRewrite={generateRewrite} />}
        {result && <p className="disclaimer">{result.disclaimer}</p>}
      </div>
    </section>
  );
});
