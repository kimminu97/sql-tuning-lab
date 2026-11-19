import type { PlanResult } from './executionPlanApi';

export type ComparisonSide = 'before' | 'after';

export interface StatementMatch {
  beforeStatementKey: string;
  afterStatementKey: string | null;
  status: 'automatic' | 'unlinked' | 'uncertain';
  reason: string;
}

export interface PlanComparisonResult {
  beforePlanSummary: PlanResult;
  afterPlanSummary: PlanResult;
  statementMatches: StatementMatch[];
  comparisonLimitations: string[];
}

export class PlanComparisonError extends Error {
  constructor(message: string, readonly side: ComparisonSide | null) {
    super(message);
  }
}

export async function comparePlanFiles(before: Blob, after: Blob, signal: AbortSignal): Promise<PlanComparisonResult> {
  const body = new FormData();
  body.append('before', before, 'before.sqlplan');
  body.append('after', after, 'after.sqlplan');
  const response = await fetch('/api/execution-plan/compare', {
    method: 'POST', mode: 'same-origin', redirect: 'error', body, signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new PlanComparisonError(error?.message ?? '실행계획 비교 요청에 실패했습니다.',
      error?.side === 'before' || error?.side === 'after' ? error.side : null);
  }
  return response.json();
}
