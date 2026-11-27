import type { SqlRange } from './analysis';

export type StructureRange = SqlRange & { sourceStart: number; sourceLength: number };
export type StructureScope = { key: string; kind: 'script' | 'batch' | 'procedure'; parentKey: string | null;
  name: string | null; range: StructureRange };
export type ControlFrame = { statementKey: string; kind: 'if' | 'else' | 'while' | 'try' | 'catch' };
export type StructureStatement = { key: string; batchKey: string; procedureKey: string | null; parentStatementKey: string | null;
  linkStatementKey: string | null; kind: string; role: 'data' | 'control' | 'container' | 'supported' | 'unsupported';
  range: StructureRange; depth: number; lexicalOrder: number; context: ControlFrame[]; condition: StructureRange | null;
  findingIndexes: number[]; flags: string[]; callKind: string | null; possibleResult: boolean; modifiedColumns?: string[] };
export type StructureQuery = { key: string; statementKey: string; parentQueryKey: string | null; kind: string; range: StructureRange };
export type StructureObject = { key: string; kind: string; scopeKey: string; name: string | null; flags: string[];
  columns: { name: string; type: string | null }[] | null; constraints: number; declaredIndexes: number; cursorOptions: string[] | null };
export type StructureReference = { statementKey: string; queryKey: string | null; objectKey: string; role: string;
  range: StructureRange; alias: string | null };
export type StructureEdge = { from: string; to: string; kind: string; statementKey: string };
export type StructureReview = { kind: string; scopeKey: string; objectKey: string | null; statementKeys: string[]; evidenceCount: number; isPerformanceMeasured: false };
export type ProcedureStructure = { scopes: StructureScope[]; statements: StructureStatement[]; queries: StructureQuery[];
  objects: StructureObject[]; references: StructureReference[]; edges: StructureEdge[]; reviews: StructureReview[] };
