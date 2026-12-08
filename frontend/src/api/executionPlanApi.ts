export const maxPlanBytes = 10 * 1024 * 1024;

export interface OperatorComparisonEvidence {
  object: number | null;
  index: number | null;
  output: number | null;
  predicate: number | null;
  seek: number | null;
  join: number | null;
  incomplete: boolean;
}

export type IndexColumn = { name: string | null; columnId: number | null };
export type IndexColumnGroup = { usage: 'EQUALITY' | 'INEQUALITY' | 'INCLUDE' | null; columns: IndexColumn[] };
export type MissingIndexGroupRecord = { groupKey: string; groupIndex: number; impact: number | null;
  impactStatus: 'recorded' | 'missing' | 'invalid'; suggestionCount: number };
export interface MissingIndex {
  database: string | null; schema: string | null; table: string | null; estimatedImpact: number | null;
  equality: string[]; inequality: string[]; include: string[];
  review?: { planKey: string; groupKey: string; suggestionKey: string; suggestionIndex: number; targetToken: number | null;
    columnGroups: IndexColumnGroup[]; draft: { holdReason: import('../indexAnalysis').IndexHold | null;
      keyColumns: number; includeColumns: number; duplicateColumns: number } };
}
export type IndexAccessColumns = { local: number; otherObject: number; unresolved: number; computed: number;
  complex: boolean; proposalColumnIds?: number[] };
export type IndexAccessEvidence = { targetToken: number | null; objectRecorded: boolean; indexRecorded: boolean; aliasRecorded: boolean;
  output?: IndexAccessColumns; residual?: IndexAccessColumns; seek?: IndexAccessColumns };

export interface PlanOperator {
  statementId: number;
  nodeId: number | null;
  physicalOp: string | null;
  logicalOp: string | null;
  category: string;
  estimateRows: number | null;
  estimatedTotalSubtreeCost: number | null;
  counterCount: number;
  actualRows: string | null;
  actualExecutions: string | null;
  actualRowsRead: string | null;
  actualRowsPerExecution: number | null;
  actualToEstimatedRatio: number | null;
  reviewCardinality: boolean;
  operatorKey?: string;
  statementKey?: string;
  planKey?: string;
  parentOperatorKey?: string | null;
  childOperatorKeys?: string[];
  depth?: number;
  siblingOrder?: number;
  estimateRowsWithoutRowGoal?: number | null;
  actualEndOfScans?: string | null;
  comparisonLimitation?: string | null;
  warningKinds?: string[];
  planDiagnosticRules?: PlanDiagnosticRule[];
  cardinalityHoldReason?: string;
  estimateCpu?: number;
  estimateIo?: number;
  serialRuntime?: boolean;
  comparisonEvidence?: OperatorComparisonEvidence;
  indexAccess?: IndexAccessEvidence;
  workerCounters?: {
    thread: number | null; brickId: number | null; actualRows: string | null;
    actualExecutions: string | null; actualRowsRead: string | null; actualEndOfScans: string | null;
    executionMode?: 'Row' | 'Batch';
    cpuTimeMs?: string | null;
    elapsedTimeMs?: string | null;
    actualLogicalReads?: string | null;
    actualPhysicalReads?: string | null;
    actualReadAheads?: string | null;
    actualRebinds?: string | null;
    actualRewinds?: string | null;
    actualScans?: string | null;
  }[];
}

export type PlanDiagnosticRule = 'PLAN001' | 'PLAN002' | 'PLAN003' | 'PLAN004' | 'PLAN005' | 'PLAN006';
export type MemoryGrantEvidence = {
  recordedMetrics: Record<string, string>;
  completedRuntimeEvidence: boolean;
  usagePercent: string | null;
  grantedMinusUsedKb: string | null;
  grantedPercentOfRequest: string | null;
  feedbackStatus: string | null;
  warningKind: string | null;
  holdReason: string | null;
};
export type LookupEvidence = {
  kind: 'Key Lookup' | 'RID Lookup';
  executions: string | null;
  rows: string | null;
  rowsRead: string | null;
  logicalReads: string | null;
  physicalReads: string | null;
  readAheads: string | null;
  rowsPerExecution: string | null;
  logicalReadsPerExecution: string | null;
  holdReason: string | null;
  parentNestedLoopsKey: string | null;
};
export type StatisticsEvidence = {
  records: { modificationCount: string | null; samplingPercent: number | null; lastUpdate: string | null }[];
  warningKind: 'ColumnsWithNoStatistics' | 'ColumnsWithStaleStatistics' | null;
  columnCount: number | null;
};
export interface PlanDiagnostic {
  diagnosticId: string;
  ruleId: PlanDiagnosticRule;
  ruleName: string;
  category: 'conversion' | 'spill' | 'cardinality' | 'memory-grant' | 'lookup' | 'statistics';
  evidenceType: 'xml-warning' | 'scalar-expression' | 'runtime-cardinality' | 'memory-grant' | 'lookup-operator' | 'statistics-usage';
  evidenceStatus: 'recorded' | 'unsupported-format' | 'comparable';
  description: string;
  verificationSteps: string[];
  limitations: string[];
  statementKey: string;
  planKey: string | null;
  operatorKey: string | null;
  isPerformanceMeasured: false;
  evidenceScope?: 'statement' | 'query-plan' | 'relop';
  severity?: 'warning' | 'info';
  memoryGrant?: MemoryGrantEvidence;
  lookup?: LookupEvidence;
  statistics?: StatisticsEvidence;
  convertIssue?: 'Seek Plan' | 'Cardinality Estimate';
  scalarSource?: 'convert-attribute' | 'scalar-string';
  spillRecords?: { kind: string; counters: Record<string, string> }[];
  cardinality?: { estimatedRowsPerExecution: number; actualRows: string;
    actualRowsPerExecution: number; actualToEstimatedRatio: number };
}

export interface QueryPlan {
  planKey: string;
  planIndex: number;
  operationType: string | null;
  queryVariantId: number | null;
  rootOperatorKeys: string[];
  operatorKeys: string[];
  missingIndexGroups?: MissingIndexGroupRecord[];
  timeStats?: { cpuTimeMs: string | null; elapsedTimeMs: string | null };
  exclusiveProfileTimeActive?: boolean;
  degreeOfParallelism?: number;
  unsupportedWorkerScope?: boolean;
  completedRuntimeEvidence?: boolean;
}

export interface PlanStatement {
  id: number;
  batch: number;
  xmlStatementId: number | null;
  elementType: string;
  statementType: string | null;
  hasStatementText: boolean;
  estimatedCost: number | null;
  statementKey?: string;
  statementIndex?: number;
  xmlStatementCompId?: number | null;
  queryPlans?: QueryPlan[];
  operators: PlanOperator[];
  warnings: { nodeId: number | null; kind: string; planKey?: string; operatorKey?: string }[];
  diagnostics?: PlanDiagnostic[];
  cardinalityHoldCounts?: Record<string, number>;
  missingIndexes: MissingIndex[];
}

export interface PlanResult {
  planInformation: { version: string | null; build: string | null; runtimeStatus: 'present' | 'absent' | 'unknown' };
  statements: PlanStatement[];
  batches?: { batchIndex: number; statementKeys: string[] }[];
  limitations: string[];
}

export async function generateIndexDraft(suggestion: MissingIndex, build: string | null | undefined, signal: AbortSignal) {
  const { database, schema, table, review } = suggestion;
  const response = await fetch('/api/execution-plan/index-draft', {
    method: 'POST', mode: 'same-origin', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ database, schema, table, build, columnGroups: review?.columnGroups }),
  });
  if (!response.ok) throw new Error('검토용 SQL을 생성하지 못했습니다.');
  return await response.json() as { sql: string | null; holdReason: import('../indexAnalysis').IndexHold | null;
    keyLimit: number; duplicateColumns: number };
}

export async function analyzePlan(file: File, signal: AbortSignal): Promise<{ result: PlanResult; snapshot: Blob }> {
  if (!file.name.toLowerCase().endsWith('.sqlplan')) throw new Error('.sqlplan 파일을 선택하세요.');
  if (!file.size) throw new Error('빈 파일입니다.');
  if (file.size > maxPlanBytes) throw new Error('파일은 최대 10 MiB까지 분석할 수 있습니다.');
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new Error('파일을 읽을 수 없습니다. 파일을 다시 선택하세요.');
  }

  let response: Response;
  try {
    response = await fetch('/api/execution-plan/analyze', {
      method: 'POST', mode: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/xml' }, body: bytes, signal,
    });
  } catch {
    throw new Error('로컬 실행계획 API에 연결할 수 없습니다.');
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? '실행계획 분석 요청에 실패했습니다.');
  }
  return { result: await response.json(), snapshot: new Blob([bytes], { type: 'application/xml' }) };
}
