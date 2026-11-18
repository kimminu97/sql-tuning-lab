export interface SqlRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface ImprovementSuggestion {
  suggestionType: 'guidance' | 'conditional-sql';
  candidateSql: string | null;
  preconditions: string[];
  semanticRisks: string[];
  verificationSteps: string[];
  confidence: 'high';
  isPerformanceMeasured: false;
}

export interface Finding extends SqlRange {
  ruleId: string;
  severity: 'info' | 'warning';
  title: string;
  message: string;
  suggestion: string;
  requiresExecutionPlan: boolean;
  verification: string;
  improvement?: ImprovementSuggestion | null;
}

export interface AnalysisResult {
  parseSucceeded: boolean;
  findings: Finding[];
  parseErrors: { message: string; line: number; column: number }[];
  disclaimer: string;
}
