import { useCallback, useEffect, useState } from 'react';
import type { PlanResult } from './api/executionPlanApi';
import { matchSqlPlan, type AutomaticLink } from './api/sqlPlanLinkApi';
import type { AnalysisResult } from './types/analysis';

export type PlanUpload = { snapshot: Blob; result: PlanResult };
export type StatementLink = Omit<AutomaticLink, 'status'> & { status: AutomaticLink['status'] | 'manual' };
export type ReviewedOperator = { planStatementKey: string; planKey: string; operatorKey: string };

interface Session {
  analysis: AnalysisResult;
  upload: PlanUpload;
  check: 'checking' | 'ready' | 'failed';
  automatic: Map<string, AutomaticLink>;
  manual: Map<string, string>;
  reviewed: Map<string, ReviewedOperator>;
}

export function useSqlPlanLinks(sql: string, analysis: AnalysisResult | null, upload: PlanUpload | null) {
  const [session, setSession] = useState<Session | null>(null);
  const current = session?.analysis === analysis && session.upload === upload ? session : null;

  useEffect(() => {
    if (!analysis?.statements?.length || !upload?.result.statements.some(statement => statement.statementKey)) {
      setSession(null);
      return;
    }

    const controller = new AbortController();
    const start: Session = { analysis, upload, check: 'checking', automatic: new Map(), manual: new Map(), reviewed: new Map() };
    setSession(start);
    const sqlKeys = new Set(analysis.statements.map(statement => statement.statementKey));
    const planKeys = new Set(upload.result.statements.map(statement => statement.statementKey));
    void matchSqlPlan(sql, upload.snapshot, controller.signal).then(matches => {
      if (controller.signal.aborted) return;
      const valid = matches.filter(match => sqlKeys.has(match.sqlStatementKey) &&
        (match.status !== 'automatic' || (match.planStatementKey && planKeys.has(match.planStatementKey))));
      setSession(previous => previous?.analysis === analysis && previous.upload === upload
        ? { ...previous, check: 'ready', automatic: new Map(valid.map(match => [match.sqlStatementKey, match])) } : previous);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setSession(previous => previous?.analysis === analysis && previous.upload === upload
        ? { ...previous, check: 'failed' } : previous);
    });
    return () => controller.abort();
  }, [sql, analysis, upload]);

  const linkFor = useCallback((key: string, state = current): StatementLink => {
    const manual = state?.manual.get(key);
    if (manual) return { sqlStatementKey: key, planStatementKey: manual, status: 'manual', reason: 'manual' };
    return state?.automatic.get(key) ?? {
      sqlStatementKey: key, planStatementKey: null,
      status: state?.check === 'failed' ? 'uncertain' : 'unlinked',
      reason: state?.check === 'checking' ? 'checking' : state?.check === 'failed' ? 'check-failed' : 'no-exact-match',
    };
  }, [current]);

  function setManual(key: string, planKey: string | null) {
    setSession(previous => {
      if (!current || previous?.analysis !== current.analysis || previous.upload !== current.upload) return previous;
      if (!previous.analysis.statements?.some(statement => statement.statementKey === key) ||
        (planKey && !previous.upload.result.statements.some(statement => statement.statementKey === planKey))) return previous;
      const manual = new Map(previous.manual);
      if (planKey) manual.set(key, planKey);
      else manual.delete(key);
      const reviewed = new Map(previous.reviewed);
      reviewed.delete(key);
      return { ...previous, manual, reviewed };
    });
  }

  function markOperator(key: string, review: ReviewedOperator) {
    setSession(previous => {
      if (!current || previous?.analysis !== current.analysis || previous.upload !== current.upload) return previous;
      if (linkFor(key, previous).planStatementKey !== review.planStatementKey) return previous;
      const statement = previous.upload.result.statements.find(item => item.statementKey === review.planStatementKey);
      const query = statement?.queryPlans?.find(item => item.planKey === review.planKey);
      if (!query?.operatorKeys.includes(review.operatorKey) ||
        !statement?.operators.some(op => op.operatorKey === review.operatorKey && op.planKey === review.planKey)) return previous;
      const reviewed = new Map(previous.reviewed);
      reviewed.set(key, review);
      return { ...previous, reviewed };
    });
  }

  return { current, linkFor, setManual, markOperator };
}
