import { useContext, useMemo, useState } from 'react';
import type { PlanOperator } from '../api/executionPlanApi';
import { indexHoldLabels, type IndexHold } from '../indexAnalysis';
import { SinglePlanSchemaContext, useSchema } from './schemaContext';
import type { SchemaIndexAssessment } from './schemaModels';
import { indexRelationLabel, PageControls } from './SchemaPanel';

const holds: Record<string, string> = {
  'schema-environment': '실행계획과 스키마의 수집 환경을 확인하세요.',
  'schema-target': '대상 객체 바인딩을 확인하세요.',
  'schema-column': '대상 컬럼을 정확히 확인할 수 없습니다.',
  'schema-column-id': 'Showplan과 카탈로그의 ColumnId가 다릅니다.',
  'schema-version': 'Showplan 빌드와 카탈로그의 주요 버전이 다릅니다.',
  'schema-key-type': '이 자료형은 검토하는 rowstore Key에 사용할 수 없습니다.',
  'schema-include-type': '이 자료형은 검토하는 rowstore INCLUDE에 사용할 수 없습니다.',
  'schema-key-limit': 'Key 개수 또는 고정 길이가 서버 상한을 초과합니다.',
  'schema-key-unknown': 'Key 자료형, 계산 열 또는 선언 길이를 확인하세요.',
  'schema-index-name': '제안한 이름이 기존 인덱스와 충돌합니다.',
  'schema-existing-index': '일치하거나 INCLUDE를 포함하는 기존 인덱스를 먼저 검토하세요.',
};
export const schemaIndexHold = (reason?: string | null) => reason
  ? holds[reason] ?? indexHoldLabels[reason as IndexHold] ?? '근거를 확인할 수 없어 생성을 보류했습니다.' : null;
const states: Record<string, string> = {
  bound: '같은 환경 확인 · 수집된 객체 정의', 'name-only': '이름만 일치 · 환경 미확인', conflict: '객체 정의 또는 환경 충돌',
  'not-recorded': '스키마에 객체 미기록', 'unknown-context': '환경 또는 객체 범위 미확인', unsupported: '지원 범위 밖',
  ambiguous: '객체 식별 모호',
};
const keyStatuses: Record<string, string> = {
  'unsupported-key': '지원 자료형 범위 밖', 'hard-limit': '키 상한 초과', 'type-unknown': '자료형 또는 길이 미확인',
  'version-unknown': '서버 상한 미확인', 'declared-over-variable': '선언 길이가 상한을 넘을 수 있음',
  'within-declared-limit': '확인한 선언 길이와 개수가 상한 이내',
};
export function IndexSchemaEvidence({ assessment, failed }: { assessment?: SchemaIndexAssessment; failed: boolean }) {
  const [page, setPage] = useState(0);
  if (!assessment) return <p role={failed ? 'alert' : 'status'}>{failed ? '스키마 비교를 완료하지 못했습니다.' : '스키마 인덱스를 비교하는 중…'}</p>;
  return <section className="schema-index-result" aria-label="스키마 인덱스 비교">
    <h5>스키마 인덱스 비교</h5>
    <p>{states[assessment.state] ?? assessment.state}</p>
    {assessment.holdReason && <p>생성 보류 · {schemaIndexHold(assessment.holdReason)}</p>}
    {assessment.state === 'bound' && <>
      <p>Key 검토 · {keyStatuses[assessment.keyStatus] ?? assessment.keyStatus} · 선언 최대 {assessment.keyBytes ?? '미확인'} bytes
        · 고정 길이 {assessment.fixedBytes ?? '미확인'} bytes · {assessment.keyCount ?? '미확인'}개</p>
      <p>서버 Key 상한 · {assessment.keyByteLimit ?? '미확인'} bytes · {assessment.keyCountLimit ?? '미확인'}개</p>
      {assessment.indexesComplete !== true && <p>기존 인덱스의 수집 범위가 부분적이거나 미확인입니다.</p>}
      {!!assessment.relations.length && <>
        <PageControls page={page} count={assessment.relations.length} change={setPage} label="기존 인덱스" />
        <ul>{assessment.relations.slice(page * 25, page * 25 + 25).map((row, index) => <li key={index}>
          {row.name ?? '이름 미기록'} · {indexRelationLabel(row.relation)} · 공통 Key {row.commonKeys}개 · {row.kind}
          {row.filtered && ' · 필터 있음'}{row.unique && ' · UNIQUE'}{row.disabled && ' · 비활성'}{row.hypothetical && ' · 가상'}
          {!!row.missingIncludes?.length && <span> · 명시적 구성에 없는 후보 INCLUDE {row.missingIncludes.join(', ')}</span>}
        </li>)}</ul>
      </>}
      {!!assessment.implicitLocatorKeys.length && <p>클러스터링 행 로케이터 참고 · {assessment.implicitLocatorKeys.join(', ')}</p>}
      {!!assessment.unreviewed && <p>비교 한도로 보류된 기존 인덱스 {assessment.unreviewed}개</p>}
      <p>기존 인덱스를 활용할 수 있는지 검토하세요. 새 인덱스의 효과, 쓰기 비용, 유지 비용은 실제 워크로드에서 확인하세요.</p>
    </>}
    <p>수집 시점, 조회 권한, 이후 객체 변경을 확인하세요.</p>
  </section>;
}
export function SchemaPlanEvidence({ op }: { op: PlanOperator }) {
  const schema = useSchema();
  const active = schema?.active;
  const access = op.indexAccess;
  const objects = useContext(SinglePlanSchemaContext);
  const identity = op.operatorKey ? objects?.get(op.operatorKey) : undefined;
  const found = useMemo(() => {
    if (!active || !identity) return [];
    const normalize = (value?: string | null) => value?.toUpperCase();
    return active.snapshot.objects.filter(item =>
      (normalize(item.database) === normalize(identity.database) || item.database === null && active.database === identity.database) &&
      normalize(item.schema) === normalize(identity.schema) && normalize(item.name) === normalize(identity.table));
  }, [active, identity]);
  if (!active || !access || !op.operatorKey || !objects) return null;
  const object = found.length === 1 ? found[0] : undefined;
  const major = active.snapshot.serverEnvironment?.productMajorVersion;
  const planMajor = schema?.planBuild && /^\d+(?=\.)/.exec(schema.planBuild)?.[0];
  const conflict = found.length > 1 || object?.state === 'conflict' || object &&
    (object.name !== identity?.table || object.schema !== identity?.schema || object.database !== null && object.database !== identity?.database) ||
    active.planConfirmed && planMajor && major != null && Number(planMajor) !== major &&
    [2, 3, 4].includes(active.snapshot.serverEnvironment?.engineEdition ?? 0);
  const index = identity?.index && object?.indexes.find(item => item.name === identity.index);
  const status = !identity ? '정확한 객체 범위 미기록' : conflict ? states.conflict : !object ? states['not-recorded']
    : !active.planConfirmed ? states['name-only'] : object.state === 'provided' ? states.bound : '객체 정의 일부 보류';
  return <details className="schema-details">
    <summary>실행계획의 스키마 근거 · {status}</summary>
    <p>{op.statementKey ?? '미기록'} · {op.planKey ?? '미기록'} · {op.operatorKey}</p>
    {identity && <p>{identity.database}.{identity.schema}.{identity.table}{identity.index && ' · ' + identity.index}</p>}
    {active.planConfirmed && !conflict && object?.state === 'provided' && identity?.index && <p>인덱스 {index ? '정의 기록 · ' + index.kind : '수집된 스키마에 미기록'}</p>}
    <p>수집 시각 {active.snapshot.capturedAt ?? '미기록'} · 메타데이터 권한과 이후 정의 변경을 확인하세요.</p>
  </details>;
}
