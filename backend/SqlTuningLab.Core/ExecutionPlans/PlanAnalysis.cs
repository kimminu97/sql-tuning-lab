using System.Text.Json.Serialization;

namespace SqlTuningLab.Core.ExecutionPlans;

public record PlanInformation(string? Version, string? Build, string RuntimeStatus);
public record PlanAnalysis(PlanInformation PlanInformation, IReadOnlyList<PlanStatement> Statements,
    IReadOnlyList<string> Limitations)
{
    public IReadOnlyList<PlanBatch> Batches { get; init; } = [];
}

public record PlanBatch(int BatchIndex)
{
    public List<string> StatementKeys { get; } = [];
}

public record PlanStatement(int Id, int Batch, int? XmlStatementId, string ElementType, string? StatementType,
    bool HasStatementText, double? EstimatedCost)
{
    public string StatementKey { get; init; } = "";
    public int StatementIndex { get; init; }
    public int? XmlStatementCompId { get; init; }
    public List<PlanQuery> QueryPlans { get; } = [];
    public List<PlanOperator> Operators { get; } = [];
    public List<PlanWarning> Warnings { get; } = [];
    public List<MissingIndex> MissingIndexes { get; } = [];
    public List<PlanDiagnostic> Diagnostics { get; } = [];
    public Dictionary<string, int> CardinalityHoldCounts { get; } = [];
}

public record PlanQuery(string PlanKey, int PlanIndex, string? OperationType, int? QueryVariantId)
{
    public List<string> RootOperatorKeys { get; } = [];
    public List<string> OperatorKeys { get; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<MissingIndexGroupRecord>? MissingIndexGroups { get; internal set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PlanQueryTime? TimeStats { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? ExclusiveProfileTimeActive { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? DegreeOfParallelism { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool UnsupportedWorkerScope { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool CompletedRuntimeEvidence { get; internal set; }
}

public record PlanQueryTime(string? CpuTimeMs, string? ElapsedTimeMs);

public record PlanOperator(int StatementId, int? NodeId, string? PhysicalOp, string? LogicalOp,
    string Category, double? EstimateRows, double? EstimatedTotalSubtreeCost, int CounterCount,
    string? ActualRows, string? ActualExecutions, string? ActualRowsRead,
    double? ActualRowsPerExecution, double? ActualToEstimatedRatio, bool ReviewCardinality)
{
    public string OperatorKey { get; init; } = "";
    public string StatementKey { get; init; } = "";
    public string PlanKey { get; init; } = "";
    public string? ParentOperatorKey { get; init; }
    public List<string> ChildOperatorKeys { get; } = [];
    public int Depth { get; init; }
    public int SiblingOrder { get; init; }
    public double? EstimateRowsWithoutRowGoal { get; init; }
    public string? ActualEndOfScans { get; init; }
    public string? ComparisonLimitation { get; init; }
    public IReadOnlyList<PlanWorkerCounter> WorkerCounters { get; init; } = [];
    public List<string> WarningKinds { get; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? CardinalityHoldReason { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? EstimateCpu { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? EstimateIo { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool SerialRuntime { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? PlanDiagnosticRules { get; internal set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public OperatorComparisonEvidence? ComparisonEvidence { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IndexAccessEvidence? IndexAccess { get; internal set; }
}

public record PlanWorkerCounter(int? Thread, int? BrickId, string? ActualRows, string? ActualExecutions,
    string? ActualRowsRead, string? ActualEndOfScans)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExecutionMode { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? CpuTimeMs { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ElapsedTimeMs { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActualLogicalReads { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActualPhysicalReads { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActualReadAheads { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActualRebinds { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActualRewinds { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActualScans { get; init; }
}
public record PlanWarning(int? NodeId, string Kind)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PlanKey { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OperatorKey { get; init; }
}
public record PlanDiagnostic(string DiagnosticId, string RuleId, string RuleName, string Category,
    string EvidenceType, string EvidenceStatus, string Description, IReadOnlyList<string> VerificationSteps,
    IReadOnlyList<string> Limitations, string StatementKey, string? PlanKey, string? OperatorKey)
{
    public bool IsPerformanceMeasured => false;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ConvertIssue { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ScalarSource { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<PlanSpillRecord>? SpillRecords { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PlanCardinalityEvidence? Cardinality { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? EvidenceScope { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Severity => EvidenceScope is null ? null : EvidenceType == "xml-warning" ? "warning" : "info";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PlanMemoryEvidence? MemoryGrant { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PlanLookupEvidence? Lookup { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PlanStatisticsEvidence? Statistics { get; init; }
}

public record PlanMemoryEvidence(IReadOnlyDictionary<string, string> RecordedMetrics, bool CompletedRuntimeEvidence,
    string? UsagePercent, string? GrantedMinusUsedKb, string? GrantedPercentOfRequest, string? FeedbackStatus,
    string? WarningKind, string? HoldReason);

public record PlanLookupEvidence(string Kind, string? Executions, string? Rows, string? RowsRead,
    string? LogicalReads, string? PhysicalReads, string? ReadAheads, string? RowsPerExecution,
    string? LogicalReadsPerExecution, string? HoldReason, string? ParentNestedLoopsKey);

public record PlanStatisticsRecord(string? ModificationCount, double? SamplingPercent, string? LastUpdate);
public record PlanStatisticsEvidence(IReadOnlyList<PlanStatisticsRecord> Records, string? WarningKind, int? ColumnCount);

public record PlanSpillRecord(string Kind, IReadOnlyDictionary<string, string> Counters);
public record PlanCardinalityEvidence(double EstimatedRowsPerExecution, string ActualRows,
    double ActualRowsPerExecution, double ActualToEstimatedRatio);

public record MissingIndex(string? Database, string? Schema, string? Table, double? EstimatedImpact,
    string[] Equality, string[] Inequality, string[] Include)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public MissingIndexDetails? Review { get; init; }
}

public sealed class PlanFormatException(string message) : Exception(message);
