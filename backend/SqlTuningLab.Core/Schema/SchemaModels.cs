using System.Text.Json.Serialization;

namespace SqlTuningLab.Core.Schema;

public sealed record SchemaSnapshot(string Format, int SchemaVersion, string? CapturedAt, string SourceKind,
    SchemaEnvironment? ServerEnvironment, IReadOnlyList<SchemaDatabase> Databases, IReadOnlyList<SchemaObject> Objects,
    SchemaCoverage Coverage, IReadOnlyList<SchemaIssue>? Issues = null);
public sealed record SchemaEnvironment(string? ProductVersion, int? ProductMajorVersion, int? EngineEdition);
public sealed record SchemaDatabase(string? Name, string? Collation, int? CompatibilityLevel, bool? Oppo);
public sealed record SchemaCoverage(string Objects, string Columns, string Indexes, string Constraints, bool AccessMayBeLimited);
public sealed record SchemaIssue(string Code, int? Line = null, int? Column = null);
public sealed record SchemaObject(string? Database, string? Schema, string Name, string Kind, int? ObjectId,
    IReadOnlyList<SchemaColumn> Columns, IReadOnlyList<SchemaIndex> Indexes, IReadOnlyList<SchemaConstraint> Constraints,
    string State = "provided", bool? IndexesComplete = null);
public sealed record SchemaColumn(string Name, int? ColumnId, SchemaType Type, bool? Nullable, bool? Identity, bool Computed,
    string? Collation, string? Expression, string? Default, string? NullEvidence = null);
public sealed record SchemaType(string Name, string? SystemName, bool? Alias, int? MaxLength, int? Precision, int? Scale);
public sealed record SchemaConstraint(string? Name, string Kind, IReadOnlyList<string> Columns, string? Definition,
    bool? Disabled, bool? NotTrusted, int? IndexId);
public sealed record SchemaIndex(string? Name, int? IndexId, string Kind, bool? Unique, bool? PrimaryKey, bool? UniqueConstraint,
    bool? Filtered, string? Filter, bool? Disabled, bool? Hypothetical, IReadOnlyList<SchemaIndexColumn> Columns,
    string? Partition = null);
public sealed record SchemaIndexColumn(string Name, int KeyOrdinal, bool? Descending, bool Included, int? PartitionOrdinal = null);
public sealed record SchemaUse(SchemaSnapshot Snapshot, string? Database = null, string? DefaultSchema = null, bool PlanConfirmed = false);
public sealed record SchemaBinding(string State, string EffectiveNull, string? Database = null, string? Schema = null,
    string? Object = null, string? Column = null, SchemaType? Type = null, bool? DeclaredNullable = null,
    string? Collation = null, bool Computed = false, string? Scope = null, string? Reason = null,
    int? SourceStart = null, int? QueryStart = null, int IndexKeyCount = 0, int CheckCount = 0);
public sealed record SchemaRequirementEvaluation(string Code, string State, string Source, string Context, string Reason,
    IReadOnlyList<SchemaBinding> Evidence);
public sealed record SchemaRewriteAssessment(string Pattern, int SourceStart, int SourceLength,
    IReadOnlyList<SchemaRequirementEvaluation> Requirements)
{
    [JsonIgnore]
    public bool Blocks => Requirements.Any(item => item.State is "not-satisfied" or "conflicting-evidence");
}
public sealed record SchemaDiagnostic(int FindingIndex, IReadOnlyList<SchemaBinding> Evidence, string? Note = null,
    string? ConversionTarget = null, string? LiteralType = null, int EvidenceCount = 0, SchemaRewriteAssessment? ContextAssessment = null);
public sealed record SchemaSqlEvidence(IReadOnlyList<SchemaDiagnostic> Diagnostics, IReadOnlyList<SchemaRewriteAssessment> Candidates,
    IReadOnlyDictionary<string, int> BindingCounts, int TypedReferences);
public sealed class SchemaInputException(string code, int? line = null, int? column = null) : Exception(code)
{
    public string Code { get; } = code;
    public int? Line { get; } = line;
    public int? Column { get; } = column;
}
