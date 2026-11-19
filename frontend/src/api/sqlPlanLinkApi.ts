export interface AutomaticLink {
  sqlStatementKey: string;
  planStatementKey: string | null;
  status: 'automatic' | 'uncertain' | 'unlinked';
  reason: string;
}

export async function matchSqlPlan(sql: string, snapshot: Blob, signal: AbortSignal): Promise<AutomaticLink[]> {
  const body = new FormData();
  body.append('sql', new Blob([sql], { type: 'text/plain;charset=utf-8' }), 'input.sql');
  body.append('plan', snapshot, 'execution.sqlplan');
  const response = await fetch('/api/sql-plan-links', { method: 'POST', mode: 'same-origin', redirect: 'error', body, signal });
  if (!response.ok) throw new Error('문장 일치를 확인할 수 없습니다.');
  return response.json();
}
