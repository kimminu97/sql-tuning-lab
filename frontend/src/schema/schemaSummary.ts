import type { SchemaSnapshot, SqlSchemaEvidence } from './schemaModels';

export const schemaCountKeys = ['databases', 'objects', 'columns', 'indexes', 'constraints', 'typedReferences'] as const;
export const bindingKeys = ['bound', 'ambiguous', 'unknown-context', 'not-recorded', 'unsupported', 'conflict'] as const;
export const requirementKeys = ['satisfied', 'not-satisfied', 'unknown', 'conflicting-evidence'] as const;
export const indexRelationKeys = ['exact', 'includes-covered', 'includes-extension', 'includes-different', 'key-prefix', 'key-order',
  'shared-key', 'direction-or-unknown', 'filtered-or-unknown', 'inactive', 'availability-unknown', 'uniqueness-or-constraint', 'special-index'] as const;
export type IndexSummary = { reviewed: number; unreviewed: number; keyChecks: number; relations: Record<string, number> };
export type SchemaSummary = {
  source: 'ddl' | 'catalog'; counts: Record<typeof schemaCountKeys[number], number>;
  bindings: Record<typeof bindingKeys[number], number>;
  requirements: Record<typeof requirementKeys[number], number>;
  indexes: Omit<IndexSummary, 'relations'> & { relations: Record<typeof indexRelationKeys[number], number> };
};

function counts<T extends string>(allowed: readonly T[], source?: Readonly<Record<string, number>>) {
  return Object.fromEntries(allowed.map(key => [key, source && Object.hasOwn(source, key) ? source[key] : 0])) as Record<T, number>;
}

export function summarizeSchema(snapshot: SchemaSnapshot, evidence: SqlSchemaEvidence | undefined,
  indexes: IndexSummary | undefined, proposals: number): SchemaSummary {
  const requirements = counts(requirementKeys);
  for (const assessment of evidence?.candidates ?? [])
    for (const item of assessment.requirements) if (Object.hasOwn(requirements, item.state)) requirements[item.state]++;
  return {
    source: snapshot.sourceKind, counts: {
      databases: snapshot.databases.filter(row => row.name).length, objects: snapshot.objects.length,
      columns: snapshot.objects.reduce((sum, row) => sum + row.columns.length, 0),
      indexes: snapshot.objects.reduce((sum, row) => sum + row.indexes.length, 0),
      constraints: snapshot.objects.reduce((sum, row) => sum + row.constraints.length, 0),
      typedReferences: evidence?.typedReferences ?? 0,
    },
    bindings: counts(bindingKeys, evidence?.bindingCounts), requirements,
    indexes: {
      reviewed: indexes?.reviewed ?? 0, unreviewed: indexes?.unreviewed ?? proposals, keyChecks: indexes?.keyChecks ?? 0,
      relations: counts(indexRelationKeys, indexes?.relations),
    },
  };
}
