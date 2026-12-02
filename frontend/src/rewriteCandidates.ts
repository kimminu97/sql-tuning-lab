import type { SqlRange } from './types/analysis';
import type { SchemaAssessment } from './schema/schemaModels';

export const rewriteStates = ['eligible', 'metadata', 'guidance', 'held'] as const;
export type RewriteState = typeof rewriteStates[number];
export const stateLabels: Record<RewriteState, string> = {
  eligible: '생성 가능', metadata: '메타데이터 확인 필요', guidance: '구조 개선 가이드', held: '생성 보류',
};
export const patternLabels: Readonly<Record<string, string>> = {
  'year-range': 'YEAR 연도 범위', 'month-range': 'YEAR·MONTH 월 범위', 'cast-date': 'CAST 날짜 범위',
  'convert-date': 'CONVERT 날짜 범위', 'not-in-exists': 'NOT IN → NOT EXISTS', 'or-in': 'OR → IN',
  'isnull-int': 'ISNULL 정수 비교', 'coalesce-int': 'COALESCE 정수 비교', 'optional-null': 'NULL 기반 IF/ELSE',
};
export const patternPrerequisites: Readonly<Record<string, string>> = {
  'year-range': '날짜 자료형과 연도 경계 확인',
  'month-range': '같은 컬럼·날짜 자료형과 월 경계 확인',
  'cast-date': '날짜 자료형, 리터럴 해석과 다음 날짜 확인',
  'convert-date': '날짜 자료형, 리터럴 해석과 다음 날짜 확인',
  'not-in-exists': '양쪽 NULL 불가, 컬럼 바인딩과 비교 의미 확인',
  'or-in': '동일 컬럼 바인딩, 비교 자료형과 Collation 확인',
  'isnull-int': '원본 컬럼의 int 자료형과 대체값 확인',
  'coalesce-int': '원본 컬럼의 int 자료형과 결과 형식 우선순위 확인',
  'optional-null': '파라미터와 배치 문맥, 결과 스키마 확인',
};
export const guideNotes: Readonly<Record<string, string>> = {
  SQL001: '실제 사용 컬럼과 결과 스키마를 확인하고 전송량과 커버링 인덱스 가능성을 검토하세요.',
  SQL003: '부분·접미어 검색과 토큰 검색은 결과가 달라질 수 있습니다. 검색 의미와 데이터 분포를 확인하세요.',
  SQL006: '중복 제거 요구사항과 PK·UNIQUE, JOIN에 의한 중복, 정렬·집계 영향을 확인하세요.',
  SQL007: '양쪽 자료형의 길이, 선행 0·공백, Collation, NULL과 변환 오류를 확인하세요.',
  SQL008: '계산 열·APPLY·파생 테이블에서의 재사용을 검토하세요. 실제 평가 횟수는 계획과 실측으로 확인하세요.',
  SQL010: '상수를 반대편으로 옮길 수 있는 형태라도 오버플로, 정수 나눗셈, 반올림과 문자열 연결을 대조하세요.',
};
export const reasonLabels: Readonly<Record<string, string>> = {
  metadata: '실제 자료형·값 범위·비교 방식 또는 객체 정의 확인이 필요합니다.',
  'unsupported-shape': '지원하는 AST 패턴 또는 조건 위치에 해당하지 않습니다.',
  'binding-or-subquery': '별칭, 비교 컬럼 또는 내부 SELECT의 범위를 안전하게 확인할 수 없습니다.',
  'date-boundary-or-column': '같은 컬럼과 유효한 연도·월 및 종료 경계가 필요합니다.',
  'date-literal': '유효한 yyyyMMdd 리터럴과 표현 가능한 다음 날짜가 필요합니다.',
  'combined-on-year': '같은 AND 그룹의 YEAR 진단에서 월 범위 후보를 검토하세요.',
  'control-context': '여러 선택 조건, 중첩 제어 흐름 또는 지원 범위를 벗어난 SELECT입니다.',
  'quoted-identifier': '스크립트의 QUOTED_IDENTIFIER 설정을 독립 미리보기에서 보존하기 어렵습니다.',
  'embedded-comment': '변경 범위에 포함된 주석을 보존해야 합니다.',
  'invalid-range': '원문 범위를 확인하지 못했습니다.',
  'source-syntax': '현재 SQL에서 구문 오류를 확인했습니다.',
  'stale-or-unsupported': '현재 SQL에서 이 위치의 후보를 다시 확인할 수 없습니다. 재분석하세요.',
  'schema-precondition': '스키마 전제조건의 불충족 또는 충돌로 생성을 보류했습니다.',
  'validation-failed': '생성 SQL이 ScriptDom 구문 또는 AST 검증을 통과하지 못했습니다.',
  sentinel: '0 또는 빈 문자열 센티널은 NULL 기반 분기 초안 범위 밖입니다.',
};
export type RewriteRange = SqlRange & { sourceStart: number; sourceLength: number };
export type RewriteOption = {
  findingIndex: number; state: RewriteState; pattern: string; reason?: string; range?: RewriteRange;
  queryStart?: number; overlapsAnother?: boolean;
};
export type RewritePreview = {
  validation: 'passed' | 'failed' | 'not-checked'; reason: string | null; scope: 'expression' | 'statement' | null;
  range: RewriteRange | null; originalSql: string | null; candidateSql: string | null;
  originalStatement: string | null; candidateStatement: string | null;
  preconditions: { code: string; status: 'unconfirmed'; description: string }[];
  semanticRisks: string[]; equivalence: 'unverified'; isPerformanceMeasured: false;
  schemaAssessment?: SchemaAssessment;
};
export type GenerateRewrite = (option: RewriteOption, signal: AbortSignal) => Promise<RewritePreview | undefined>;
export type RewriteValidations = ReadonlyMap<string, RewritePreview['validation']>;
export const rewriteKey = ({ pattern, range }: RewriteOption) => pattern + '/' + range?.sourceStart + '/' + range?.sourceLength;
export const rewriteCountKeys = ['findings', 'eligibleFindings', 'eligible', 'metadata', 'guidance', 'held', 'validated', 'generationHeld'] as const;
export type RewriteSummary = Record<typeof rewriteCountKeys[number], number> & {
  patterns: Record<string, number>; reasons: Record<string, number>; validatedPatterns: Record<string, number>;
};
export function summarizeRewrites(findings: number, options: RewriteOption[], validations?: RewriteValidations,
  structuralGuides = 0): RewriteSummary {
  const summary: RewriteSummary = {
    findings, eligibleFindings: 0, eligible: 0, metadata: 0, guidance: structuralGuides, held: 0,
    validated: 0, generationHeld: 0, patterns: {}, reasons: {}, validatedPatterns: {},
  };
  const indices = new Set<number>();
  const evaluated = new Set<string>();
  for (const item of options) {
    summary[item.state]++;
    if (item.state === 'eligible' && Object.hasOwn(patternLabels, item.pattern)) {
      indices.add(item.findingIndex);
      const pattern = item.pattern;
      summary.patterns[pattern] = (summary.patterns[pattern] ?? 0) + 1;
      const key = rewriteKey(item);
      const status = validations?.get(key);
      if (!status || evaluated.has(key)) continue;
      evaluated.add(key);
      if (status === 'passed') {
        summary.validated++;
        summary.validatedPatterns[pattern] = (summary.validatedPatterns[pattern] ?? 0) + 1;
      } else summary.generationHeld++;
    } else if (item.reason && Object.hasOwn(reasonLabels, item.reason)) {
      summary.reasons[item.reason] = (summary.reasons[item.reason] ?? 0) + 1;
    }
  }
  summary.eligibleFindings = indices.size;
  return summary;
}
