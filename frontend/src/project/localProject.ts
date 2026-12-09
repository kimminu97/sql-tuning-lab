import { integratedCountGroups } from '../integrated/integratedSummary';
import { bindingKeys, indexRelationKeys, requirementKeys, schemaCountKeys } from '../schema/schemaSummary';

import { conditionKeys, metricKeys, parseMeasurement, type Measurements } from '../report/measurements';
import { indexHoldLabels, relationshipKinds } from '../indexAnalysis';
import { bottleneckPolicyVersion, metrics } from '../bottleneckAnalysis';
import { bottleneckGroups, comparisonModes, counterStates, holdReasons, operatorLabels, ruleIds, runtimeStates, warningLabels,
  type AnalysisSnapshot } from './analysisSnapshot';
import { hasSideValues, hasSsmsValues, maxRuns, runStates, type SsmsSummary } from '../statistics/ssmsMeasurements';
import { maxCounter, maxMessageBytes, maxRecords } from '../statistics/ssmsParser';
import { patternLabels, reasonLabels, rewriteCountKeys } from '../rewriteCandidates';
import { objectLabels, reviewGuide, statementLabels, structureCountKeys } from '../procedureStructure';
import { cardinalityHoldCodes, planRuleIds, spillKinds, statWarningKinds } from '../planDiagnostics';

export const projectFormat = 'sql-tuning-lab-project';
export const projectVersion = 2;
export const applicationVersion = '0.1.0';
export const projectExtension = '.sqltuning.json';
export const maxProjectBytes = 128 * 1024;
export const maxDepth = 12;
export const maxArrayLength = 64;
export const defaultProjectTitle = 'SQL 튜닝 분석 보고서';
const maxCount = 1_000_000;
const reservedKeys = new Set(['__proto__', 'constructor', 'prototype']);
const sides = ['before', 'after'] as const;
const metadataLengths = {
  measuredAt: 24, method: 300, context: 1500, aggregation: 32, serverVersion: 150, dataScope: 300, changes: 1500,
} as const;
const measurementMetadata = Object.keys(metadataLengths) as (keyof typeof metadataLengths)[];
const aggregations = ['', '단일 관측', '평균', '중앙값', '최솟값', '최댓값', '95번째 백분위', '기타'];
const unitOptions = ['ms', 's'] as const;
const conditionOptions = ['unconfirmed', 'confirmed', 'different'];

export type ProjectIdentity = { projectId: string; createdAt: string };
export type ProjectDraft = { title: string; purpose: string; memo: string; measurements: Measurements; ssms?: SsmsSummary };
type SavedValue = { input: string; canonical: number | null };
type StoredMeasurements = Omit<Measurements, 'values' | 'repetitions'> & {
  values: Record<(typeof metricKeys)[number], Record<typeof sides[number], SavedValue>>;
  repetitions: SavedValue;
};
export type LocalProject = ProjectIdentity & {
  format: typeof projectFormat;
  schemaVersion: 1 | typeof projectVersion;
  applicationVersion: string;
  projectTitle: string;
  updatedAt: string;
  content: { purpose: string; memo: string; measurements: StoredMeasurements; snapshot: AnalysisSnapshot | null; ssms?: SsmsSummary };
};

export class ProjectError extends Error {}

function invalid(message = '프로젝트 데이터 형식 또는 입력 범위를 확인하세요.'): never {
  throw new ProjectError(message);
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function shape(value: unknown, keys: readonly string[]) {
  const fields = object(value);
  if (Object.keys(fields).length !== keys.length || keys.some(key => !Object.hasOwn(fields, key)))
    invalid('프로젝트에 누락되었거나 지원하지 않는 속성이 있습니다.');
  return fields;
}

// Check bounds without following inherited properties or recursively walking untrusted data.
function checkTree(root: unknown) {
  const queue = [{ value: root, depth: 1 }];
  let count = 0;
  while (queue.length) {
    const { value, depth } = queue.pop()!;
    if (++count > 4096 || depth > maxDepth) invalid('프로젝트 구조가 너무 깊거나 항목이 너무 많습니다.');
    if (Array.isArray(value)) {
      if (value.length > maxArrayLength) invalid('프로젝트 배열 길이 한도를 초과했습니다.');
      for (const item of value) queue.push({ value: item, depth: depth + 1 });
    } else if (value !== null && typeof value === 'object') {
      const entries = Object.entries(value);
      if (entries.length > maxArrayLength) invalid('프로젝트 속성 수 한도를 초과했습니다.');
      for (const [key, item] of entries) {
        if (reservedKeys.has(key)) invalid('프로젝트에 허용되지 않는 속성이 있습니다.');
        queue.push({ value: item, depth: depth + 1 });
      }
    }
  }
}

function boundedText(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value))
    invalid('프로젝트 문자열 길이 또는 형식을 확인하세요.');
  return value;
}

function enumValue<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== 'string' || !values.includes(value as T)) invalid('프로젝트에 지원하지 않는 선택값이 있습니다.');
  return value as T;
}

function nonnegative(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid('프로젝트의 수치가 유효하지 않습니다.');
  return value;
}

function countValue(value: unknown) {
  const result = nonnegative(value);
  if (!Number.isSafeInteger(result) || result > maxCount) invalid('프로젝트의 요약 건수가 범위를 벗어났습니다.');
}

function optionalNumber(value: unknown) {
  if (value !== null) nonnegative(value);
}

function utc(value: unknown) {
  const timestamp = boundedText(value, 24);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp) ||
    !Number.isFinite(Date.parse(timestamp)) || new Date(timestamp).toISOString() !== timestamp)
    invalid('프로젝트의 ISO 8601 날짜를 확인하세요.');
  return timestamp;
}

function localTimestamp(value: string) {
  if (!value) return;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match) invalid('측정 시점의 날짜 형식을 확인하세요.');
  utc(match[1] + ':' + (match[2] ?? '00') + '.' + (match[3] ?? '').padEnd(3, '0') + 'Z');
}

function appVersion(value: unknown) {
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(boundedText(value, 32))) invalid('앱 버전 표기를 확인하세요.');
}

type InputUnit = Parameters<typeof parseMeasurement>[1];
function checkSavedValue(value: unknown, unit: InputUnit) {
  const record = shape(value, ['input', 'canonical']);
  const input = boundedText(record.input, 64);
  optionalNumber(record.canonical);
  const parsed = parseMeasurement(input, unit);
  if (parsed.error || parsed.value !== record.canonical) invalid('입력 단위와 표준 수치가 일치하지 않거나 값이 유효하지 않습니다.');
}

function validateMeasurements(value: unknown) {
  const m = shape(value, ['values', 'elapsedUnit', 'cpuUnit', 'conditions', 'repetitions', ...measurementMetadata]);
  const elapsedUnit = enumValue(m.elapsedUnit, unitOptions);
  const cpuUnit = enumValue(m.cpuUnit, unitOptions);
  const conditions = shape(m.conditions, conditionKeys);
  for (const key of conditionKeys) enumValue(conditions[key], conditionOptions);
  for (const key of measurementMetadata) boundedText(m[key], metadataLengths[key]);
  localTimestamp(m.measuredAt as string);
  enumValue(m.aggregation, aggregations);
  checkSavedValue(m.repetitions, 'runs');

  const values = shape(m.values, metricKeys);
  for (const metric of metricKeys) {
    const pair = shape(values[metric], sides);
    const unit = metric === 'elapsed' ? elapsedUnit : metric === 'cpu' ? cpuUnit : 'pages';
    for (const side of sides) checkSavedValue(pair[side], unit);
  }
}

function validateCountRows(value: unknown, names: readonly string[], keys: readonly string[]) {
  if (!Array.isArray(value) || value.length > names.length) invalid('프로젝트 요약 항목 수를 확인하세요.');
  const used = new Set<string>();
  for (const item of value) {
    const row = shape(item, ['name', ...keys]);
    const name = enumValue(row.name, names);
    if (used.has(name)) invalid('프로젝트에 중복된 요약 항목이 있습니다.');
    used.add(name);
    for (const key of keys) countValue(row[key]);
  }
}

function validateSchemaSummary(value: unknown) {
  const summary = shape(value, ['source', 'counts', 'bindings', 'requirements', 'indexes']);
  enumValue(summary.source, ['ddl', 'catalog']);
  const indexes = shape(summary.indexes, ['reviewed', 'unreviewed', 'keyChecks', 'relations']);
  for (const key of ['reviewed', 'unreviewed', 'keyChecks']) countValue(indexes[key]);
  if (Number(indexes.keyChecks) > Number(indexes.reviewed)) invalid();
  const relationKeys = Object.hasOwn(object(indexes.relations), 'availability-unknown')
    ? indexRelationKeys : indexRelationKeys.filter(key => key !== 'availability-unknown');
  for (const [group, keys] of [
    [summary.counts, schemaCountKeys], [summary.bindings, bindingKeys], [summary.requirements, requirementKeys],
    [indexes.relations, relationKeys],
  ] as const) for (const count of Object.values(shape(group, keys))) countValue(count);
}

function validateSnapshot(value: unknown) {
  if (value === null) return;
  const includesSchema = Object.hasOwn(object(value), 'schema');
  const includesIntegrated = Object.hasOwn(object(value), 'integrated');
  const snapshot = shape(value, ['capturedAt', 'applicationVersion', 'sql', 'plan', 'comparison',
    ...(includesSchema ? ['schema'] : []), ...(includesIntegrated ? ['integrated'] : [])]);
  if (includesSchema) validateSchemaSummary(snapshot.schema);
  if (includesIntegrated) {
    const summary = shape(snapshot.integrated, ['policy', ...Object.keys(integratedCountGroups)]);
    if (summary.policy !== 1) invalid();
    for (const [group, keys] of Object.entries(integratedCountGroups))
      for (const count of Object.values(shape(summary[group], keys))) countValue(count);
  }
  utc(snapshot.capturedAt);
  appVersion(snapshot.applicationVersion);
  if (snapshot.sql === null && snapshot.plan === null && snapshot.comparison === null && !includesSchema && !includesIntegrated) invalid();
  if (snapshot.sql !== null) {
    const summaries = ['structure', 'rewrites'].filter(key => Object.hasOwn(object(snapshot.sql), key));
    const sql = shape(snapshot.sql, ['diagnostics', ...summaries]);
    validateCountRows(sql.diagnostics, ruleIds, ['count']);
    if (summaries.includes('rewrites')) {
      const codes = { patterns: patternLabels, validatedPatterns: patternLabels, reasons: reasonLabels };
      const summary = shape(sql.rewrites, [...rewriteCountKeys, ...Object.keys(codes)]);
      for (const key of rewriteCountKeys) countValue(summary[key]);
      for (const [key, allowed] of Object.entries(codes))
        for (const [pattern, count] of Object.entries(object(summary[key]))) {
          if (!Object.hasOwn(allowed, pattern)) invalid();
          countValue(count);
        }
    }
    if (summaries.includes('structure')) {
      const maps = { statements: statementLabels, objects: objectLabels, reviews: reviewGuide };
      const summary = shape(sql.structure, [...structureCountKeys, ...Object.keys(maps)]);
      for (const key of structureCountKeys) countValue(summary[key]);
      for (const [key, allowed] of Object.entries(maps))
        for (const [code, count] of Object.entries(object(summary[key]))) {
          if (!Object.hasOwn(allowed, code)) invalid();
          countValue(count);
        }
    }
  }
  if (snapshot.plan !== null) {
    const optional = ['diagnostics', 'bottlenecks', 'indexReview'].filter(key => Object.hasOwn(object(snapshot.plan), key));
    const plan = shape(snapshot.plan, ['statements', 'operators', 'warnings', 'missingIndexCount', 'runtime', 'timeRecordCount', ...optional]);
    for (const key of ['statements', 'missingIndexCount', 'timeRecordCount']) countValue(plan[key]);
    enumValue(plan.runtime, runtimeStates);
    validateCountRows(plan.operators, operatorLabels, ['count']);
    validateCountRows(plan.warnings, warningLabels, ['count']);
    if (optional.includes('indexReview')) {
      const summary = shape(plan.indexReview, ['policy', 'suggestions', 'targets', 'repeated', 'eligible', 'relationships', 'holds']);
      if (summary.policy !== 1 || summary.suggestions !== plan.missingIndexCount) invalid();
      for (const key of ['suggestions', 'targets', 'repeated', 'eligible']) countValue(summary[key]);
      const relationships = shape(summary.relationships, relationshipKinds);
      for (const key of relationshipKinds) countValue(relationships[key]);
      const holds = object(summary.holds);
      for (const [key, count] of Object.entries(holds)) {
        if (!Object.hasOwn(indexHoldLabels, key)) invalid();
        countValue(count);
      }
      if (Object.values(holds).reduce<number>((sum, value) => sum + Number(value), Number(summary.eligible)) !== summary.suggestions) invalid();
    }
    if (optional.includes('bottlenecks')) {
      const summary = shape(plan.bottlenecks, ['policy', 'candidates', 'groups', 'coverage']);
      if (summary.policy !== bottleneckPolicyVersion) invalid();
      countValue(summary.candidates);
      const groups = shape(summary.groups, bottleneckGroups);
      for (const group of bottleneckGroups) countValue(groups[group]);
      if (Object.values(groups).reduce<number>((sum, value) => sum + Number(value), 0) !== summary.candidates) invalid();
      const coverage = shape(summary.coverage, metrics);
      for (const metric of metrics) {
        const counts = shape(coverage[metric], ['comparable', 'held']);
        countValue(counts.comparable);
        countValue(counts.held);
      }
    }
    if (optional.includes('diagnostics')) {
      const details = shape(plan.diagnostics, ['rules', 'warnings', 'holds']);
      validateCountRows(details.rules, planRuleIds, ['count']);
      validateCountRows(details.holds, cardinalityHoldCodes, ['count']);
      const warnings = [...spillKinds, ...statWarningKinds, 'PlanAffectingConvert', 'MemoryGrantWarning'];
      if (!Array.isArray(details.warnings) || details.warnings.length > warnings.length ||
        new Set(details.warnings).size !== details.warnings.length) invalid();
      for (const warning of details.warnings) enumValue(warning, warnings);
    }
  }
  if (snapshot.comparison !== null) {
    const optional = Object.hasOwn(object(snapshot.comparison), 'diagnostics') ? ['diagnostics'] : [];
    const cmp = shape(snapshot.comparison, ['mode', 'operators', 'costs', 'matches', 'runtime', ...optional]);
    const mode = enumValue(cmp.mode, comparisonModes);
    const costs = shape(cmp.costs, sides);
    for (const side of sides) optionalNumber(costs[side]);
    validateCountRows(cmp.operators, operatorLabels, sides);
    if (cmp.matches !== null) {
      const keys = ['candidates', 'uncertain', 'beforeOnly', 'afterOnly', 'confirmed'];
      const counts = shape(cmp.matches, keys);
      for (const key of keys) countValue(counts[key]);
    }
    const runtime = shape(cmp.runtime, ['state', 'reason']);
    const state = enumValue(runtime.state, counterStates);
    if (state === 'held') enumValue(runtime.reason, holdReasons);
    else if (runtime.reason !== null) invalid();
    if (mode === 'pending' && (state !== 'not-selected' || cmp.matches !== null ||
      costs.before !== null || costs.after !== null || (cmp.operators as unknown[]).length > 0 || optional.length)) invalid();
    if (optional.length) validateCountRows(cmp.diagnostics, planRuleIds, sides);
  }
}

function validateSsms(value: unknown) {
  const summary = shape(value, ['source', 'targetConfirmed', 'conditions', 'sides']);
  enumValue(summary.source, ['ssms-selected']);
  if (typeof summary.targetConfirmed !== 'boolean') invalid();
  const conditions = shape(summary.conditions, conditionKeys);
  for (const key of conditionKeys) enumValue(conditions[key], conditionOptions);
  const records = shape(summary.sides, sides);
  for (const side of sides) {
    const data = shape(records[side], ['runs', 'metrics']);
    if (!Array.isArray(data.runs) || data.runs.length > maxRuns) invalid();
    let times = 0;
    let reads = 0;
    data.runs.forEach((run, index) => {
      const row = shape(run, ['id', 'state', 'timeLine', 'ioCount']);
      const state = enumValue(row.state, runStates);
      const ioCount = nonnegative(row.ioCount);
      if (row.id !== index + 1 || !Number.isSafeInteger(ioCount) || ioCount > maxRecords) invalid();
      if (row.timeLine !== null) {
        const timeLine = nonnegative(row.timeLine);
        if (!Number.isSafeInteger(timeLine) || timeLine < 1 || timeLine > maxMessageBytes) invalid();
      }
      if (state === 'chosen') {
        if (row.timeLine === null && ioCount === 0) invalid();
        if (row.timeLine !== null) times++;
        if (ioCount) reads++;
      } else if (row.timeLine !== null || ioCount !== 0) invalid();
    });

    const metrics = shape(data.metrics, metricKeys);
    for (const key of metricKeys) {
      const range = shape(metrics[key], ['n', 'median', 'min', 'max']);
      const n = nonnegative(range.n);
      if (!Number.isSafeInteger(n) || n > (key === 'cpu' || key === 'elapsed' ? times : reads)) invalid();
      if (n === 0) {
        if (range.min !== null || range.max !== null || range.median !== null) invalid();
        continue;
      }
      const min = nonnegative(range.min);
      const max = nonnegative(range.max);
      const median = nonnegative(range.median);
      if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max > maxCounter || median < min || median > max ||
        !Number.isSafeInteger(median * 2) || (n % 2 && !Number.isSafeInteger(median)) ||
        (n === 1 && min !== max) || (n === 2 && median !== (min + max) / 2)) invalid();
    }
  }
  // All fields above have been validated before interpreting the numerical summary.
  const ssms = value as SsmsSummary;
  if (!hasSsmsValues(ssms.sides) || (ssms.targetConfirmed && !sides.every(side => hasSideValues(ssms.sides[side])))) invalid();
}

function validateVersion(value: unknown, version: 1 | 2): LocalProject {
  const project = shape(value, ['format', 'schemaVersion', 'applicationVersion', 'projectId', 'projectTitle', 'createdAt', 'updatedAt', 'content']);
  appVersion(project.applicationVersion);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(boundedText(project.projectId, 36)))
    invalid('프로젝트 ID 형식을 확인하세요.');
  if (!boundedText(project.projectTitle, 200).trim()) invalid('프로젝트 제목을 확인하세요.');
  if (utc(project.updatedAt) < utc(project.createdAt)) invalid('프로젝트 수정 시각이 작성 시각보다 이릅니다.');
  if (version === 2 && !Object.hasOwn(object(project.content), 'ssms')) invalid('프로젝트 버전과 SSMS 집계 필드가 일치하지 않습니다.');
  const content = shape(project.content, ['purpose', 'memo', 'measurements', 'snapshot', ...(version === 2 ? ['ssms'] : [])]);
  boundedText(content.purpose, 4000);
  boundedText(content.memo, 4000);
  validateMeasurements(content.measurements);
  validateSnapshot(content.snapshot);
  if (version === 2) validateSsms(content.ssms);
  return value as LocalProject;
}

export function validateProject(value: unknown): LocalProject {
  checkTree(value);
  const root = object(value);
  if (root.format !== projectFormat) invalid('SQL Tuning Lab 프로젝트 형식이 아닙니다.');
  switch (root.schemaVersion) {
    case 1: return validateVersion(value, 1);
    case 2: return validateVersion(value, 2);
    default: return invalid('지원하지 않는 프로젝트 스키마 버전입니다.');
  }
}

export function parseProjectJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return invalid('프로젝트 JSON 문법을 확인하세요.'); }
}

export async function readProject(file: File) {
  if (!file.name.toLowerCase().endsWith(projectExtension)) invalid('.sqltuning.json 파일을 선택하세요.');
  if (!file.size || file.size > maxProjectBytes) invalid('프로젝트 파일은 비어 있지 않은 128 KiB 이하의 JSON이어야 합니다.');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
  catch { return invalid('프로젝트 파일을 UTF-8로 읽을 수 없습니다.'); }
  return validateProject(parseProjectJson(text));
}

export function projectTitle(title: string) {
  return title.trim() ? title : defaultProjectTitle;
}

export function newProjectIdentity(createdAt: string): ProjectIdentity {
  return { projectId: crypto.randomUUID(), createdAt };
}

function saveValue(input: string, unit: InputUnit): SavedValue {
  const result = parseMeasurement(input, unit);
  if (result.error) invalid('잘못된 측정 수치를 수정한 뒤 저장하세요.');
  return { input, canonical: result.value };
}

export function makeProject(draft: ProjectDraft, identity: ProjectIdentity, snapshot: AnalysisSnapshot | null,
  updatedAt: string): LocalProject {
  const m = draft.measurements;
  const pair = (metric: (typeof metricKeys)[number], unit: InputUnit) => ({
    before: saveValue(m.values[metric].before, unit), after: saveValue(m.values[metric].after, unit),
  });
  return {
    format: projectFormat, schemaVersion: draft.ssms ? projectVersion : 1, applicationVersion, projectId: identity.projectId,
    createdAt: identity.createdAt, updatedAt, projectTitle: projectTitle(draft.title),
    content: { purpose: draft.purpose, memo: draft.memo, snapshot, ...(draft.ssms ? { ssms: draft.ssms } : {}), measurements: {
      elapsedUnit: m.elapsedUnit, cpuUnit: m.cpuUnit,
      values: { elapsed: pair('elapsed', m.elapsedUnit), cpu: pair('cpu', m.cpuUnit),
        logical: pair('logical', 'pages'), physical: pair('physical', 'pages') },
      repetitions: saveValue(m.repetitions, 'runs'),
      conditions: { server: m.conditions.server, parameters: m.conditions.parameters, scope: m.conditions.scope,
        statistics: m.conditions.statistics, execution: m.conditions.execution, method: m.conditions.method,
        cache: m.conditions.cache, repeat: m.conditions.repeat },
      measuredAt: m.measuredAt, method: m.method, context: m.context, aggregation: m.aggregation,
      serverVersion: m.serverVersion, dataScope: m.dataScope, changes: m.changes,
    } },
  };
}

export function restoreDraft(project: LocalProject): ProjectDraft {
  const { purpose, memo, measurements: m } = project.content;
  const pair = (key: (typeof metricKeys)[number]) => ({ before: m.values[key].before.input, after: m.values[key].after.input });
  return {
    title: project.projectTitle, purpose, memo,
    ...(project.content.ssms ? { ssms: project.content.ssms } : {}),
    measurements: { ...m, values: { elapsed: pair('elapsed'), cpu: pair('cpu'), logical: pair('logical'), physical: pair('physical') },
      repetitions: m.repetitions.input },
  };
}

export function projectFileName(title: string) {
  const slug = Array.from(title.replace(/[^\p{L}\p{N}_-]+/gu, '-')).slice(0, 60).join('').replace(/^[-_]+|[-_]+$/g, '');
  return 'sql-tuning-' + (slug || 'project') + projectExtension;
}

export function projectBlob(project: LocalProject) {
  const blob = new Blob([JSON.stringify(validateProject(project), null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
  if (blob.size > maxProjectBytes) invalid('프로젝트 저장 크기가 128 KiB를 초과했습니다.');
  return blob;
}
