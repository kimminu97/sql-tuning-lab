import type { AnalysisResult } from '../types/analysis';

export async function analyzeSql(sql: string, signal: AbortSignal): Promise<AnalysisResult> {
  let response: Response;
  try {
    response = await fetch('/api/analyze', {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql, dialect: 'tsql', includeStructure: true }),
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
