using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal abstract class AnalysisRule : TSqlFragmentVisitor
{
    public List<Finding> Findings { get; } = [];

    protected void Report(TSqlFragment node, string ruleId, string severity, string title,
        string message, string suggestion, string verification, string? candidateSql = null, string? patternKind = null)
        => Report(node.StartLine, node.StartColumn, node.ScriptTokenStream[node.LastTokenIndex],
            ruleId, severity, title, message, suggestion, verification, candidateSql, patternKind);

    protected void Report(int startLine, int startColumn, TSqlParserToken lastToken, string ruleId, string severity,
        string title, string message, string suggestion, string verification, string? candidateSql = null, string? patternKind = null)
    {
        var endLine = lastToken.Line;
        var endColumn = lastToken.Column;
        var text = lastToken.Text;
        for (var i = 0; i < text.Length; i++)
        {
            if (text[i] is '\r' or '\n')
            {
                if (text[i] == '\r' && i + 1 < text.Length && text[i + 1] == '\n')
                    i++;
                endLine++;
                endColumn = 1;
            }
            else
            {
                endColumn++;
            }
        }

        Findings.Add(new(ruleId, severity, title, message,
            startLine, startColumn, endLine, endColumn, suggestion, true, verification)
        {
            Improvement = ImprovementGuidance.Create(ruleId, candidateSql, patternKind),
            PatternKind = patternKind
        });
    }
}
