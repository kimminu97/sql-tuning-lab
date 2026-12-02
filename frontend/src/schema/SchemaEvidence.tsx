import { useState } from 'react';
import type { SchemaAssessment, SchemaBinding, SchemaDiagnostic } from './schemaModels';
import { typeLabel } from './SchemaPanel';

const states = { satisfied: '충족', 'not-satisfied': '불충족', unknown: '미확인', 'conflicting-evidence': '충돌' };
const bindingLabels: Record<string, string> = { bound: '바인딩 확인', ambiguous: '바인딩 모호',
  'unknown-context': 'DB·스키마 문맥 미확인', 'not-recorded': '수집 자료에 미기록', unsupported: '바인딩 보류', conflict: '정의 충돌' };
const reasonLabels: Record<string, string> = {
  'possible-null': '현재 쿼리에서 NULL 가능', 'non-null-context': '현재 쿼리에서 NULL 확장 근거 없음',
  'nullability-unrecorded': 'NULL 여부 미기록', 'builtin-int': '기본 제공 int',
  'type-mismatch': '지원 자료형 범위 밖', 'date-type-and-boundary': '날짜 자료형과 경계 확인',
  'date-out-of-range': '자료형에서 표현할 수 없는 날짜 경계', 'binding-unconfirmed': '컬럼 바인딩 미확인',
  'recorded-comparison': '기록된 자료형과 비교 속성이 일치', 'comparison-type-mismatch': '양쪽 자료형이 다름',
  'collation-unconfirmed': 'Collation 비교 미확인', 'comparison-unconfirmed': '비교 의미 미확인',
  'integer-literal-range': '정수 리터럴이 컬럼 자료형 범위 안에 있음', 'binding-conflict': '바인딩 정의가 충돌',
  'direct-binding': '직접 컬럼 바인딩', 'type-unrecorded': '자료형 미기록',
  'alias-type-outside-policy': '별칭 자료형의 변환 의미 미확인', 'computed-expression': '계산 열 검토 필요',
  'runtime-context': '실제 데이터·결과 스키마 또는 실행 환경 확인 필요',
};
const requirementLabels: Record<string, string> = {
  RequiresObjectBinding: '컬럼 바인딩', RequiresNonNullableOperand: '피연산자 NULL 불가',
  RequiresCompatibleComparison: '비교 자료형과 Collation', RequiresColumnType: '컬럼 자료형',
  RequiresValueRange: '값 범위', RequiresExecutionContext: '실행 환경과 결과 검증',
};
function Binding({ row }: { row: SchemaBinding }) {
  return <li>{bindingLabels[row.state] ?? row.state} · {[row.database, row.schema, row.object, row.column].filter(Boolean).join('.') || '대상 미확인'}
    {' · '}{typeLabel(row.type)} · 선언 {row.declaredNullable == null ? 'NULL 미기록' : row.declaredNullable ? 'NULL 허용' : 'NOT NULL'}
    {' · '}쿼리 문맥 {row.effectiveNull === 'possible' ? 'NULL 가능' : row.effectiveNull === 'not-null' ? 'NULL 불가' : '미확인'}
    {row.type?.maxLength != null && ' · ' + (row.type.maxLength === -1 ? 'MAX' : row.type.maxLength + ' bytes')}
    {row.type?.precision != null && ' · precision ' + row.type.precision}
    {row.type?.scale != null && ' · scale ' + row.type.scale}
    {row.collation && ' · ' + row.collation}{row.scope && ' · ' + row.scope}{row.computed && ' · 계산 열'}
    {!!row.indexKeyCount && ' · 관련 Key 기록 ' + row.indexKeyCount + '건'}
    {!!row.checkCount && ' · CHECK 기록 ' + row.checkCount + '건'}
    {row.reason && ' · ' + (reasonLabels[row.reason] ?? row.reason)}
  </li>;
}
export function DiagnosticEvidence({ item }: { item: SchemaDiagnostic }) {
  const [open, setOpen] = useState(false);
  const note: Record<string, string> = {
    'comparison-metadata': '양쪽 컬럼, 변환 대상, 길이·Collation을 검토하세요. 명시적 변환 이후 두 피연산자의 자료형이 다르면 우선순위가 낮은 쪽을 SQL Server가 변환할 수 있습니다. 잘림·변환 오류·선행 0이나 공백의 영향을 확인하세요.',
    'arithmetic-range': '자료형 경계, 오버플로, 정수 나눗셈과 반올림을 확인하세요.',
    'oppo-eligibility-recorded': 'OPPO에 필요한 서버·호환성·설정이 기록되어 있습니다. 실제 적용 여부는 실행계획으로 확인하세요.',
    'oppo-requirement-missing': '수집된 환경에 OPPO 검토 조건을 충족하지 않는 항목이 있습니다.',
    'oppo-unknown': 'OPPO 지원 환경과 설정이 아직 확인되지 않았습니다.',
  };
  return <details className="schema-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>오프라인 스키마 근거 · 컬럼 {item.evidenceCount}개</summary>
    {open && <>
      {item.note && <p>{note[item.note] ?? item.note}</p>}
      {item.conversionTarget && <p>변환 대상 자료형 · {item.conversionTarget}</p>}
      {item.literalType && <p>리터럴 자료형 분류 · {item.literalType}</p>}
      {item.contextAssessment ? <RequirementEvidence assessment={item.contextAssessment} /> :
        <ul>{item.evidence.map((row, index) => <Binding key={index} row={row} />)}</ul>}
      {item.evidenceCount > item.evidence.length && <p>표시 범위를 초과한 참조 {item.evidenceCount - item.evidence.length}개</p>}
    </>}
  </details>;
}
export function RequirementEvidence({ assessment }: { assessment: SchemaAssessment }) {
  return <div className="schema-requirements">
    <h5>스키마 전제조건</h5>
    <ul>{assessment.requirements.map(item => <li key={item.code} data-schema-state={item.state}>
      <strong>{requirementLabels[item.code] ?? item.code} · {states[item.state]}</strong>
      <p>{reasonLabels[item.reason] ?? item.reason} · {item.source} · {item.context}</p>
      {!!item.evidence.length && <details className="schema-details"><summary>바인딩과 NULL 문맥</summary>
        <ul>{item.evidence.map((row, index) => <Binding key={index} row={row} />)}</ul>
      </details>}
    </li>)}</ul>
  </div>;
}
