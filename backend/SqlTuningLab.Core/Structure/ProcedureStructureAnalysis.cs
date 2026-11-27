using System.Text.Json.Serialization;

namespace SqlTuningLab.Core.Structure;

public sealed record ProcedureStructureAnalysis(IReadOnlyList<StructureScope> Scopes,
    IReadOnlyList<StructureStatement> Statements, IReadOnlyList<StructureQuery> Queries,
    IReadOnlyList<StructureObject> Objects, IReadOnlyList<StructureReference> References,
    IReadOnlyList<StructureEdge> Edges, IReadOnlyList<StructureReview> Reviews);

public sealed record StructureScope(string Key, string Kind, string? ParentKey, string? Name, StructureRange Range);
public sealed record StructureRange(int SourceStart, int SourceLength, int StartLine, int StartColumn, int EndLine, int EndColumn);
public sealed record ControlFrame(string StatementKey, string Kind);
public sealed record StructureStatement(string Key, string BatchKey, string? ProcedureKey, string? ParentStatementKey,
    string? LinkStatementKey, string Kind, string Role, StructureRange Range, int Depth, int LexicalOrder,
    IReadOnlyList<ControlFrame> Context, StructureRange? Condition)
{
    public List<int> FindingIndexes { get; } = [];
    public string? CallKind { get; internal set; }
    public bool PossibleResult { get; internal set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? ModifiedColumns { get; internal set; }
    public List<string> Flags { get; } = [];
}
public sealed record StructureQuery(string Key, string StatementKey, string? ParentQueryKey, string Kind, StructureRange Range);
public sealed record StructureObject(string Key, string Kind, string ScopeKey, string? Name)
{
    public List<string> Flags { get; } = [];
    public List<DeclaredColumn>? Columns { get; internal set; }
    public int Constraints { get; internal set; }
    public int DeclaredIndexes { get; internal set; }
    public IReadOnlyList<string>? CursorOptions { get; internal set; }
}
public sealed record DeclaredColumn(string Name, string? Type);
public sealed record StructureReference(string StatementKey, string? QueryKey, string ObjectKey, string Role,
    StructureRange Range, string? Alias);
public sealed record StructureEdge(string From, string To, string Kind, string StatementKey);
public sealed record StructureReview(string Kind, string ScopeKey, string? ObjectKey,
    IReadOnlyList<string> StatementKeys, int EvidenceCount)
{
    public bool IsPerformanceMeasured => false;
}
