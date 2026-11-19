import { useState } from 'react';
import type { PlanStatement } from '../api/executionPlanApi';
import type { SqlStatementSpan } from '../types/analysis';
import type { StatementLink } from '../useSqlPlanLinks';

export const linkLabels = { automatic: '자동 확인된 일치', manual: '사용자 지정 연결',
  unlinked: '연결되지 않음', uncertain: '연결 불확실' };

const reasons: Record<string, string> = {
  'exact-text': 'SQL 원문 범위와 Showplan 문장 텍스트가 양쪽에서 한 번씩 정확히 일치했습니다.',
  manual: '사용자가 이 두 문장을 검토용으로 직접 연결했습니다.',
  'no-exact-match': '정확히 일치하는 문장 텍스트를 찾지 못했습니다.',
  'no-plan-text': '실행계획에 비교할 문장 텍스트가 없습니다.',
  'duplicate-sql': '같은 문장이 SQL 입력에 여러 번 나타납니다.',
  'duplicate-plan': '같은 문장이 실행계획에 여러 번 나타납니다.',
  'sql-context': '이 SQL 문맥은 자동 연결을 보류합니다.',
  'plan-context': '이 실행계획 문맥은 자동 연결을 보류합니다.',
  checking: '로컬 API에서 문장 일치를 확인하고 있습니다.',
  'check-failed': '자동 일치 확인에 실패했습니다. 수동 연결을 사용할 수 있습니다.',
};

export function describeLink(link: StatementLink) {
  return reasons[link.reason];
}

export function sqlStatementLabel(statement: SqlStatementSpan) {
  return `배치 ${statement.batchIndex} · 문장 ${statement.statementIndex} · ${statement.kind} · ${statement.startLine}행 ${statement.startColumn}열`;
}

export function planStatementLabel(statement: PlanStatement) {
  return `배치 ${statement.batch} · 문장 ${statement.id} · ${statement.statementType ?? statement.elementType}`;
}

export function SqlPlanLinkPanel({ statements, plans, linkFor, setManual, open }: {
  statements: SqlStatementSpan[];
  plans: PlanStatement[];
  linkFor: (key: string) => StatementLink;
  setManual: (key: string, plan: string | null) => void;
  open: (key: string) => void;
}) {
  const [sqlKey, setSqlKey] = useState(statements[0].statementKey);
  const currentSql = statements.find(statement => statement.statementKey === sqlKey) ?? statements[0];
  const link = linkFor(currentSql.statementKey);
  return (
    <section className="panel plan-link-panel" aria-labelledby="plan-link-heading">
      <header className="panel-header"><h2 id="plan-link-heading">SQL · 실행계획 문장 연결</h2></header>
      <div className="analysis-body">
        <label>SQL 문장 선택 <select value={currentSql.statementKey} onChange={event => setSqlKey(event.target.value)}>
          {statements.map(statement => <option key={statement.statementKey} value={statement.statementKey}>
            {sqlStatementLabel(statement)} · {linkLabels[linkFor(statement.statementKey).status]}
          </option>)}
        </select></label>
        <LinkControls key={currentSql.statementKey} link={link} plans={plans}
          onSave={plan => setManual(currentSql.statementKey, plan)} onOpen={() => open(currentSql.statementKey)} />
      </div>
    </section>
  );
}

function LinkControls({ link, plans, onSave, onOpen }: {
  link: StatementLink; plans: PlanStatement[]; onSave: (key: string | null) => void; onOpen: () => void;
}) {
  const [target, setTarget] = useState('');
  const linked = plans.find(plan => plan.statementKey === link.planStatementKey);
  return (
    <>
      <div role="status">
        <strong>{linkLabels[link.status]}</strong>
        <p>{describeLink(link)}</p>
        {linked && <p>실행계획 문장 · {planStatementLabel(linked)}</p>}
      </div>
      <label>연결할 실행계획 문장 <select value={target} onChange={event => setTarget(event.target.value)}>
        <option value="">문장을 선택하세요</option>
        {plans.filter(plan => plan.statementKey).map(plan => (
          <option key={plan.statementKey} value={plan.statementKey}>{planStatementLabel(plan)}</option>
        ))}
      </select></label>
      <div className="plan-link-actions">
        <button type="button" disabled={!target} onClick={() => onSave(target)}>사용자 지정 연결 저장</button>
        {link.status === 'manual' && <button type="button" onClick={() => onSave(null)}>수동 연결 해제</button>}
        {linked && <button type="button" onClick={onOpen}>연결된 실행계획 열기</button>}
      </div>
    </>
  );
}
