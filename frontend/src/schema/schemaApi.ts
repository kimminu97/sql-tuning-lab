import type { IndexSummary } from './schemaSummary';
import type { PlanObjectIdentity, ExistingPairs, SchemaIndexAssessment, SchemaSnapshot, SchemaUse, SqlSchemaEvidence } from './schemaModels';
import type { MissingIndex } from '../api/executionPlanApi';

export async function readSchemaPlanObjects(plan: Blob, signal: AbortSignal) {
  const response = await fetch('/api/schema/plan-objects', { method: 'POST', mode: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': 'application/xml' }, body: plan, signal });
  if (!response.ok) throw new Error('실행계획의 객체 근거를 확인하지 못했습니다.');
  return await response.json() as { operatorKey: string; identity: PlanObjectIdentity }[];
}

export const maxSchemaBytes = 10 * 1024 * 1024;
const errors: Record<string, string> = {
  size: '스키마 크기 한도를 초과했습니다.', 'empty-or-unicode': '스키마가 비어 있거나 문자 인코딩을 확인해야 합니다.',
  'invalid-json': 'JSON 형식, 중복 속성 또는 깊이를 확인하세요.', 'reserved-property': '지원하지 않는 예약 속성이 있습니다.',
  'ddl-syntax': 'DDL 구문을 확인하세요.', 'ddl-depth': 'DDL 중첩 구조가 한도를 초과했습니다.', format: '스키마 형식 또는 버전을 확인하세요.',
  object: '객체의 형식, 이름, 데이터베이스와 중복 기록을 확인하세요.', column: '컬럼 타입, 길이 또는 기록을 확인하세요.',
  'key-order': '인덱스 Key 순서를 확인하세요.', 'index-column': '인덱스의 컬럼 이름과 순서를 확인하세요.',
  'sql-syntax': '현재 SQL의 구문을 확인하세요.', 'evidence-limit': '스키마 분석 근거가 응답 한도를 초과했습니다.',
};

export async function decodeSchemaFile(file: File) {
  if (file.size > maxSchemaBytes) throw new Error(errors.size);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

export async function schemaRequest<T>(route: string, input: unknown, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/schema/' + route, { method: 'POST', mode: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(input) });
  if (response.ok) return response.json();
  const details = await response.json().catch(() => null);
  const code = typeof details?.code === 'string' ? details.code : null;
  const location = details?.line > 0 ? ' 위치 ' + details.line + '행' + (details.column > 0 ? ' ' + details.column + '열' : '') : '';
  throw new Error((response.status === 413 ? errors.size : code && Object.hasOwn(errors, code)
    ? errors[code] : '스키마 입력 또는 평가 범위를 확인하세요.') + (code ? ' (' + code + ')' : '') + location);
}

export const importSchema = (kind: 'ddl' | 'json', text: string, signal: AbortSignal) =>
  schemaRequest<{ snapshot: SchemaSnapshot }>('import', { kind, text }, signal);
export const evaluateSchema = (sql: string, schema: SchemaUse, signal: AbortSignal) =>
  schemaRequest<SqlSchemaEvidence>('evaluate', { sql, schema: { ...schema, planConfirmed: false } }, signal);
export const existingSchemaIndexes = (schema: SchemaUse, objectIndex: number, signal: AbortSignal) =>
  schemaRequest<ExistingPairs>('existing-indexes', { schema, objectIndex }, signal);

export function canCompareSchemaIndex(item: MissingIndex) {
  const hold = item.review?.draft.holdReason;
  return hold == null || hold === 'column-limit';
}

function proposal(item: MissingIndex, build?: string | null) {
  return {
    database: item.database, schema: item.schema, table: item.table, build: build ?? null,
    columnGroups: item.review?.columnGroups ?? [
      { usage: 'EQUALITY', columns: item.equality.map(name => ({ name, columnId: null })) },
      { usage: 'INEQUALITY', columns: item.inequality.map(name => ({ name, columnId: null })) },
      { usage: 'INCLUDE', columns: item.include.map(name => ({ name, columnId: null })) },
    ].filter(group => group.columns.length),
  };
}
export const schemaIndexRequest = (schema: SchemaUse, build: string | null | undefined, item: MissingIndex, generate: boolean, signal: AbortSignal) =>
  schemaRequest<SchemaIndexAssessment>('index', { schema, generate, proposal: proposal(item, build) }, signal);

export async function summarizeSchemaIndexes(schema: SchemaUse, build: string | null, items: MissingIndex[], signal: AbortSignal) {
  const eligible = items.filter(canCompareSchemaIndex).slice(0, 512);
  if (!eligible.length) return { reviewed: 0, unreviewed: items.length, keyChecks: 0, relations: {} };
  const result = await schemaRequest<IndexSummary>('index-summary',
    { schema, proposals: eligible.map(item => proposal(item, build)) }, signal);
  return { ...result, unreviewed: result.unreviewed + items.length - eligible.length };
}
