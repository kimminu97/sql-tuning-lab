import type { ProcedureStructure, StructureReference, StructureStatement } from './types/structure';

export const statementLabels: Readonly<Record<string, string>> = {
  CreateProcedureStatement: 'CREATE PROCEDURE', AlterProcedureStatement: 'ALTER PROCEDURE',
  CreateOrAlterProcedureStatement: 'CREATE OR ALTER PROCEDURE', BeginEndBlockStatement: 'BEGIN / END',
  IfStatement: 'IF', WhileStatement: 'WHILE', TryCatchStatement: 'TRY / CATCH',
  SelectStatement: 'SELECT', SelectIntoStatement: 'SELECT INTO', InsertStatement: 'INSERT',
  UpdateStatement: 'UPDATE', DeleteStatement: 'DELETE', MergeStatement: 'MERGE', CreateTableStatement: 'CREATE TABLE',
  AlterTableAddTableElementStatement: 'ALTER TABLE ADD', AlterTableAlterColumnStatement: 'ALTER TABLE ALTER COLUMN',
  AlterTableDropTableElementStatement: 'ALTER TABLE DROP', DropTableStatement: 'DROP TABLE',
  TruncateTableStatement: 'TRUNCATE TABLE', CreateIndexStatement: 'CREATE INDEX',
  DeclareTableVariableStatement: 'DECLARE TABLE', DeclareVariableStatement: 'DECLARE',
  SetVariableStatement: 'SET', ExecuteStatement: 'EXECUTE', ReturnStatement: 'RETURN', BreakStatement: 'BREAK',
  ContinueStatement: 'CONTINUE', ThrowStatement: 'THROW', GoToStatement: 'GOTO', LabelStatement: 'LABEL',
  BeginTransactionStatement: 'BEGIN TRANSACTION', CommitTransactionStatement: 'COMMIT',
  RollbackTransactionStatement: 'ROLLBACK', SaveTransactionStatement: 'SAVE TRANSACTION',
  DeclareCursorStatement: 'DECLARE CURSOR', OpenCursorStatement: 'OPEN CURSOR', FetchCursorStatement: 'FETCH',
  CloseCursorStatement: 'CLOSE CURSOR', DeallocateCursorStatement: 'DEALLOCATE CURSOR', UseStatement: 'USE',
  other: '기타 문장',
};
export const objectLabels: Readonly<Record<string, string>> = {
  named: '이름으로 표시된 객체', remote: '원격 참조', 'local-temp': '로컬 임시 테이블', 'global-temp': '전역 임시 테이블',
  'table-variable': '테이블 변수', 'table-parameter': '테이블 값 매개변수', cte: 'CTE', derived: '파생 테이블',
  'table-function': '테이블 반환 함수', cursor: '커서', 'procedure-call': '프로시저 호출 대상', unresolved: '바인딩 보류',
};
export const referenceLabels: Readonly<Record<string, string>> = {
  read: '읽기', insert: 'INSERT 대상', update: 'UPDATE 대상', delete: 'DELETE 대상', merge: 'MERGE 대상',
  output: 'OUTPUT INTO 대상', 'select-into': 'SELECT INTO 입력 대상', create: '생성', declare: '선언',
  'define-cte': 'CTE 정의', alter: '정의 변경', truncate: 'TRUNCATE', drop: '삭제', index: '인덱스 정의',
  call: '호출', open: 'OPEN', fetch: 'FETCH', close: 'CLOSE', deallocate: 'DEALLOCATE',
};
export const edgeLabels: Readonly<Record<string, string>> = {
  read: '읽기', 'cte-read': 'CTE 참조', write: '쓰기', create: '생성·정의', drop: '삭제', ddl: 'DDL',
  call: '호출', cursor: '커서 사용', 'possible-result': '결과 반환 가능', unresolved: '보류된 관계',
};
export const controlLabels = { if: 'IF 분기', else: 'ELSE 분기', while: 'WHILE 내부', try: 'TRY', catch: 'CATCH' } as const;
export const callLabels: Readonly<Record<string, string>> = {
  static: '이름이 기록된 프로시저 호출', remote: '원격 프로시저 호출',
  'sp-executesql': 'sp_executesql 호출', 'dynamic-literal': '상수 문자열 동적 호출',
  'dynamic-expression': '변수·식 동적 호출', unresolved: '호출 대상 연결 보류',
};
export const flagLabels: Readonly<Record<string, string>> = {
  unsupported: '이 문장 유형의 상세 해석은 지원 범위 밖입니다.',
  'external-body': '소스에서 프로시저 본문을 확인하지 못했습니다.',
  'possible-exit': '제어 이동 또는 조기 종료 가능성이 있습니다.',
  'flow-uncertain': '트랜잭션 또는 제어 이동 뒤의 실제 경로는 미확인입니다.',
  'binding-unconfirmed': '기본 데이터베이스·스키마 및 객체 정의 미확인',
  'definition-unconfirmed': '실제 테이블·뷰·Synonym 정의 미확인',
  'parameter-type-unknown': '사용자 정의 테이블 형식 미확인',
  'external-possible': '현재 소스에서 생성 정의를 확인하지 못했습니다. 호출자 또는 외부 배치가 준비했을 수 있습니다.',
  'declaration-unconfirmed': '현재 Batch 또는 Procedure에서 테이블 변수 선언 미확인',
  'reference-before-definition': '일부 참조가 원문상 첫 정의보다 앞섭니다.',
  'conditional-definition': '생성·선언이 분기·반복·예외 처리 안에 있습니다.',
  'lifetime-uncertain': '삭제·이름 재사용에 따른 실제 생존 범위 미확인',
  'dynamic-scope-uncertain': '동적 SQL에서의 사용과 수명 미확인',
  'recursive-reference': 'CTE 자기 참조가 기록됩니다.',
  'duplicate-definition': '동일 이름의 CTE 정의가 중복됐습니다.',
  'cte-binding': 'CTE 바인딩 보류',
  'nested-cte-unconfirmed': '중첩 CTE의 내부 범위는 해석을 보류했습니다.',
  'target-alias-unconfirmed': '쓰기 대상 별칭 바인딩 보류',
  'target-unconfirmed': '쓰기 대상 바인딩 보류',
  'read-only-target': 'READONLY 테이블 매개변수이거나 해당 이름과 충돌할 수 있어 쓰기 대상 바인딩을 보류했습니다.',
  'generated-rowset': '생성된 행 집합의 내부 원본 확인 불가',
  'remote-definition-unconfirmed': '원격 행 집합의 정의 미확인',
  'cursor-default-scope': '커서 LOCAL/GLOBAL 기본값은 DB 설정에 의존합니다.',
  'cursor-binding-unconfirmed': '커서 참조의 바인딩 미확인',
  'remote-context': '원격 실행 문맥이 기록됩니다.',
  'body-not-analyzed': '호출 본문과 부작용은 현재 정적 분석 범위 밖입니다.',
  'dynamic-body': '동적 SQL 내부에 추가 접근이 있을 수 있습니다.',
  'call-binding-unconfirmed': '호출 대상 확인 불가',
  'if-exists': '조건부 삭제 문법',
};
export const reviewGuide: Readonly<Record<string, { title: string; steps: string; risk: string }>> = {
  'repeated-read': { title: '여러 문장의 반복 읽기', steps: '각 조건·그룹화와 실제 IO, 중간 쓰기, 트랜잭션 및 결과 재사용 가능성을 대조하세요.',
    risk: '다른 분기나 중간 데이터 변경 때문에 합치면 결과가 달라질 수 있습니다.' },
  'same-statement-read': { title: '같은 문장 내 반복 참조', steps: '별칭별 조인 조건과 실제 계획을 확인하세요.',
    risk: 'Self Join은 서로 다른 관계를 나타낼 수 있습니다.' },
  'temp-repeated-update': { title: '임시 테이블 반복 UPDATE', steps: '각 수정 컬럼과 입력, 조건, 앞선 변경 의존성, 트리거, 수정 행 수·IO를 확인하세요.',
    risk: '컬럼 의존성, NULL, 조인 행 수, 트랜잭션·오류 경로에 따라 통합 시 의미가 달라질 수 있습니다.' },
  'temp-usage': { title: '임시 테이블 읽기·쓰기 검토', steps: '생성 범위, 입력 행, 인덱스와 삭제·재생성 위치를 살피세요.',
    risk: '호출자와 분기, 오류에 따라 객체의 수명이 달라질 수 있습니다.' },
  'table-variable': { title: '테이블 변수 사용 검토', steps: '자료량·인덱스, SQL Server 버전과 호환성 수준 150의 지연 컴파일, 실제 계획을 확인하세요.',
    risk: '임시 테이블로 바꾸면 범위와 트랜잭션 동작이 달라질 수 있습니다.' },
  'cte-repeated': { title: 'CTE 반복 참조', steps: '참조별 실제 계획과 옵티마이저의 재사용 여부를 확인하세요.',
    risk: '정적 참조가 물질화나 스캔 횟수를 결정하지 않습니다.' },
  'loop-write': { title: 'WHILE 내부 변경', steps: '행 단위 여부, 실제 반복, 데이터량, 의존성과 트랜잭션을 확인하세요.',
    risk: '집합 기반 변경은 순서·예외 처리·조기 종료 의미에 영향을 줄 수 있습니다.' },
  'cursor-processing': { title: '커서 처리 검토', steps: '옵션, 실제 행 수, 반복 비용, 행별 오류와 외부 호출을 확인하세요.',
    risk: '결과 순서와 커서 수명, 트랜잭션이 재작성에 영향을 줄 수 있습니다.' },
  'dynamic-call': { title: '동적 호출의 범위 제한', steps: '실제 전달 식과 결과 및 접근 범위를 실행 환경에서 확인하세요.',
    risk: '다른 배치의 이름 바인딩과 부작용이 현재 소스에 드러나지 않습니다.' },
  'external-call': { title: '외부 호출의 범위 제한', steps: '호출 대상의 정의, 접근과 부작용을 별도 자료로 확인하세요.',
    risk: '호출이 중간 상태와 트랜잭션, 반환 결과를 변경할 수 있습니다.' },
};
export const structureLimitations = [
  '원문 순서와 조건별 정적 참조를 표시합니다. 실제 실행 경로, 횟수, 처리량과 성능 영향은 미확인입니다.',
  '객체 관계는 문장이나 CTE 정의의 입력·대상 기록입니다. 컬럼 단위 의존성, 제어 경로 및 스키마는 별도 확인이 필요합니다.',
  '동적 SQL과 외부 프로시저 본문은 포함되지 않습니다. 실행계획과 SSMS 기록은 기존 사용자 확인 범위에서 해석하세요.',
];

export const writeRoles = new Set(['insert', 'update', 'delete', 'merge', 'output', 'select-into']);
export function isStructureHold(flags: string[]) {
  return flags.some(flag => flag.includes('unconfirmed') || flag.includes('uncertain') ||
    ['unsupported', 'external-possible', 'body-not-analyzed', 'external-body', 'conditional-definition'].includes(flag));
}
export function inScope(statement: StructureStatement, scope: string) {
  return scope === 'script' || statement.batchKey === scope || statement.procedureKey === scope;
}

const cached = new WeakMap<ProcedureStructure, ReturnType<typeof indexStructure>>();
function grouped<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row); else groups.set(id, [row]);
  }
  return groups;
}
export function indexStructure(model: ProcedureStructure) {
  return {
    statements: new Map(model.statements.map(statement => [statement.key, statement])),
    objects: new Map(model.objects.map(object => [object.key, object])),
    queries: new Map(model.queries.map(query => [query.key, query])),
    refsByStatement: grouped(model.references, ref => ref.statementKey),
    refsByObject: grouped(model.references, ref => ref.objectKey),
    children: grouped(model.statements.filter(statement => statement.parentStatementKey), statement => statement.parentStatementKey!),
  };
}
export function structureIndex(model: ProcedureStructure) {
  let index = cached.get(model);
  if (!index) { index = indexStructure(model); cached.set(model, index); }
  return index;
}

export function summarizeStructure(model: ProcedureStructure, scope = 'script') {
  const statements = model.statements.filter(statement => inScope(statement, scope));
  const keys = new Set(statements.map(statement => statement.key));
  const references = scope === 'script' ? model.references : model.references.filter(ref => keys.has(ref.statementKey));
  const objectKeys = new Set(references.map(ref => ref.objectKey));
  const objects = scope === 'script' ? model.objects : model.objects.filter(object => objectKeys.has(object.key));
  const reviews = model.reviews.filter(review => review.statementKeys.some(key => keys.has(key)));
  const count = (rows: string[], allowed: Readonly<Record<string, unknown>>, fallback?: string) => {
    const counts: Record<string, number> = {};
    for (const row of rows) {
      const key = Object.hasOwn(allowed, row) ? row : fallback;
      if (key) counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };
  const writes = references.filter(ref => writeRoles.has(ref.role));
  const writeStatements = new Set(writes.map(ref => ref.statementKey)).size;
  const scopeParent = model.scopes.find(item => item.key === scope)?.parentKey;
  return { batches: model.scopes.filter(item => item.kind === 'batch' && (scope === 'script' || item.key === scope || scopeParent === item.key)).length,
    procedures: model.scopes.filter(item => item.kind === 'procedure' && (scope === 'script' || item.key === scope || item.parentKey === scope)).length,
    statementCount: statements.length, dataStatements: statements.filter(item => item.role === 'data').length,
    controlStatements: statements.filter(item => item.role === 'control').length,
    containers: statements.filter(item => item.role === 'container').length,
    queryBlocks: model.queries.filter(item => keys.has(item.statementKey)).length,
    readPositions: references.filter(ref => ref.role === 'read').length, writeStatements, writePositions: writes.length,
    objectCount: objects.length, loopCount: statements.filter(item => item.kind === 'WhileStatement').length,
    cursorDefinitions: statements.filter(item => item.kind === 'DeclareCursorStatement').length,
    dynamicCalls: statements.filter(item => item.callKind && !['static', 'remote'].includes(item.callKind)).length,
    reviewCount: reviews.length, holds: statements.filter(item => isStructureHold(item.flags)).length +
      objects.filter(item => item.kind === 'unresolved' || isStructureHold(item.flags)).length,
    statements: count(statements.map(item => item.kind), statementLabels, 'other'),
    objects: count(objects.map(item => item.kind), objectLabels),
    reviews: count(reviews.map(item => item.kind), reviewGuide),
  };
}
export type StructureSummary = ReturnType<typeof summarizeStructure>;
export const structureCountKeys = ['batches', 'procedures', 'statementCount', 'dataStatements', 'controlStatements', 'containers',
  'queryBlocks', 'readPositions', 'writePositions', 'writeStatements', 'objectCount', 'loopCount', 'cursorDefinitions', 'dynamicCalls', 'reviewCount', 'holds'] as const;
export function objectUsage(rows: StructureReference[]) {
  const grouped = new Map<string, Set<string>>();
  for (const row of rows) {
    let scopes = grouped.get(row.role);
    if (!scopes) grouped.set(row.role, scopes = new Set());
    scopes.add(row.statementKey);
  }
  return { readPositions: rows.filter(row => row.role === 'read').length,
    readStatements: grouped.get('read')?.size ?? 0, roles: grouped };
}
