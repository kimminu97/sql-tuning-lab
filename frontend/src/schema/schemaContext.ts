import { createContext, useContext } from 'react';
import type { PlanObjectIdentity, SchemaAssessment, SchemaDiagnostic, SchemaUse } from './schemaModels';

export const SchemaContext = createContext<{
  active: SchemaUse | null; revision: number; diagnostics: ReadonlyMap<number, SchemaDiagnostic>;
  planBuild: string | null;
  candidates: ReadonlyMap<string, SchemaAssessment>; pending: boolean;
} | null>(null);
export const SinglePlanSchemaContext = createContext<ReadonlyMap<string, PlanObjectIdentity> | null>(null);
export const useSchema = () => useContext(SchemaContext);
