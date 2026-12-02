import { indexRelationKeys, type SchemaSummary } from '../schema/schemaSummary';
import { indexRelationLabel } from '../schema/SchemaPanel';
import { tableBlock, textBlock } from './reportSources';

export function schemaReportBlocks(summary: SchemaSummary, previous = false) {
  const { counts, bindings, requirements, indexes } = summary;
  return [
    textBlock(previous ? '이전 스키마 분석 요약 · 전제조건을 재평가하려면 오프라인 스키마를 다시 입력하세요.' :
      '오프라인 스키마 · ' + (summary.source === 'ddl' ? 'DDL' : '카탈로그 JSON')),
    ...(previous ? [textBlock('이전 입력 유형 · ' + (summary.source === 'ddl' ? 'DDL' : '카탈로그 JSON'))] : []),
    tableBlock('기록된 스키마와 바인딩', ['항목', '건수'], [
      ['DB', counts.databases], ['객체', counts.objects], ['컬럼', counts.columns], ['인덱스', counts.indexes], ['제약조건', counts.constraints],
      ['자료형 확인 참조', counts.typedReferences], ['바인딩 확인', bindings.bound], ['모호', bindings.ambiguous],
      ['문맥 미확인', bindings['unknown-context']], ['미기록', bindings['not-recorded']], ['보류', bindings.unsupported], ['충돌', bindings.conflict],
    ].map(([label, count]) => [String(label), String(count)])),
    tableBlock('개선 후보 전제조건', ['상태', '건수'], [
      ['충족', requirements.satisfied], ['불충족', requirements['not-satisfied']],
      ['미확인', requirements.unknown], ['충돌', requirements['conflicting-evidence']],
    ].map(([label, count]) => [String(label), String(count)])),
    textBlock('Missing Index 제안 · 정의 비교 ' + indexes.reviewed + '건 · 보류 또는 미검토 ' + indexes.unreviewed +
      '건 · 선언 Key 제한 검토 ' + indexes.keyChecks + '건'),
    ...(indexes.reviewed ? [tableBlock('수집된 인덱스와의 관계', ['관계', '건수'], indexRelationKeys.map(key =>
      [indexRelationLabel(key), String(indexes.relations[key])]))] : []),
    textBlock('수집 범위와 SQL 문맥에 따라 보류된 항목이 있습니다. 실제 결과 동등성 미검증 · 실제 성능 미측정.'),
  ];
}
