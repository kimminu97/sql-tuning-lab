import type { RewriteOption, RewritePreview } from '../rewriteCandidates';
import type { AnalysisResult } from '../types/analysis';
import type { SchemaUse } from '../schema/schemaModels';

export async function analyzeSql(sql: string, signal: AbortSignal): Promise<AnalysisResult> {
  let response: Response;
  try {
    response = await fetch('/api/analyze', {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql, dialect: 'tsql', includeStructure: true, includeRewrites: true }),
      signal,
    });
  } catch {
    throw new Error('분석 API에 연결할 수 없습니다. API 실행 상태를 확인하세요.');
  }

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? `분석 API에서 오류가 발생했습니다 (HTTP ${response.status}).`);
  }
  return response.json();
}

export async function generateRewrite(sql: string, option: RewriteOption, signal: AbortSignal,
  schema?: SchemaUse | null): Promise<RewritePreview> {
  if (!option.range) throw new Error('개선 후보 범위가 없습니다.');
  const { sourceStart, sourceLength } = option.range;
  const response = await fetch('/api/analyze/rewrite', {
    method: 'POST', mode: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, dialect: 'tsql', pattern: option.pattern, sourceStart, sourceLength, schema: schema ?? undefined }),
    signal,
  });
  if (!response.ok) throw new Error('개선 SQL 생성 요청을 완료하지 못했습니다.');
  return response.json();
}
