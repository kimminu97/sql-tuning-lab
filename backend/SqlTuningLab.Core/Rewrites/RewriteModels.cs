using System.Text.Json.Serialization;
using SqlTuningLab.Core.Schema;

namespace SqlTuningLab.Core.Rewrites;

public sealed record RewriteRange(int SourceStart, int SourceLength, int StartLine, int StartColumn, int EndLine, int EndColumn)
{
    [JsonIgnore]
    public int End => SourceStart + SourceLength;
}

public sealed record RewriteOption(int FindingIndex, string State, string Pattern,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Reason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] RewriteRange? Range = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? QueryStart = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool OverlapsAnother = false);

public sealed record RewriteRequirement(string Code, string Description)
{
    public string Status => "unconfirmed";
}

public sealed record RewritePreview(string Validation, string? Reason, string? Scope, RewriteRange? Range,
    string? OriginalSql, string? CandidateSql, string? OriginalStatement, string? CandidateStatement,
    IReadOnlyList<RewriteRequirement> Preconditions, IReadOnlyList<string> SemanticRisks)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SchemaRewriteAssessment? SchemaAssessment { get; init; }
    public string Equivalence => "unverified";
    public bool IsPerformanceMeasured => false;

    internal static RewritePreview Hold(string reason, string validation = "not-checked") =>
        new(validation, reason, null, null, null, null, null, null, [], []);
}
