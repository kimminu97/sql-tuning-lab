namespace SqlTuningLab.Core;

public sealed record ImprovementSuggestion(
    string SuggestionType,
    string? CandidateSql,
    IReadOnlyList<string> Preconditions,
    IReadOnlyList<string> SemanticRisks,
    IReadOnlyList<string> VerificationSteps,
    string Confidence)
{
    public bool IsPerformanceMeasured => false;
}
