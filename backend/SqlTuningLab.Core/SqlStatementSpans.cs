using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core;

public record SqlStatementSpan(string StatementKey, int BatchIndex, int StatementIndex, string Kind, bool IsNested,
    int StartOffset, int EndOffset, int StartLine, int StartColumn, int EndLine, int EndColumn);

internal sealed class SqlStatementSpans(string sql)
{
    private readonly int[] lineStarts = LineStarts(sql);
    internal int Length => sql.Length;
    internal int Offset(int line, int column) => line > 0 && line <= lineStarts.Length ? lineStarts[line - 1] + column - 1 : -1;

    public IReadOnlyList<SqlStatementSpan> Read(TSqlFragment fragment)
    {
        if (fragment is not TSqlScript script) return [];
        var spans = new List<SqlStatementSpan>();
        for (var batch = 0; batch < script.Batches.Count; batch++)
        {
            var index = 0;
            foreach (var (statement, nested) in Leaves(script.Batches[batch].Statements, false))
            {
                var start = statement.StartOffset;
                var end = start + statement.FragmentLength;
                if (start < 0 || end <= start || end > sql.Length) continue;
                index++;
                var (startLine, startColumn) = Position(start);
                var (endLine, endColumn) = Position(end);
                spans.Add(new($"sql-b{batch + 1}/s{index}", batch + 1, index, statement.GetType().Name, nested,
                    start, end, startLine, startColumn, endLine, endColumn));
            }
        }
        return spans;
    }

    public Finding[] Assign(IReadOnlyList<SqlStatementSpan> spans, Finding[] findings)
    {
        var starts = spans.Select(span => span.StartOffset).ToArray();
        for (var i = 0; i < findings.Length; i++)
        {
            var finding = findings[i];
            if (finding.StartLine < 1 || finding.EndLine < 1 ||
                finding.StartLine > lineStarts.Length || finding.EndLine > lineStarts.Length) continue;
            var start = lineStarts[finding.StartLine - 1] + finding.StartColumn - 1;
            var end = lineStarts[finding.EndLine - 1] + finding.EndColumn - 1;
            var index = Array.BinarySearch(starts, start);
            if (index < 0) index = ~index - 1;
            if (index < 0) continue;
            var span = spans[index];
            // For definitions, cursor expressions and control predicates there may be no independent executable statement.
            if (end > start && end <= span.EndOffset && span.Kind is nameof(SelectStatement) or nameof(InsertStatement)
                or nameof(UpdateStatement) or nameof(DeleteStatement) or nameof(MergeStatement))
                findings[i] = finding with { StatementKey = span.StatementKey };
        }
        return findings;
    }

    private static IEnumerable<(TSqlStatement Statement, bool Nested)> Leaves(IEnumerable<TSqlStatement> statements, bool nested)
    {
        foreach (var statement in statements)
        {
            IEnumerable<TSqlStatement>? children = statement switch
            {
                ProcedureStatementBody procedure => procedure.StatementList?.Statements ?? [],
                BeginEndBlockStatement block => block.StatementList.Statements,
                IfStatement branch => branch.ElseStatement is null ? [branch.ThenStatement] : [branch.ThenStatement, branch.ElseStatement],
                WhileStatement loop => [loop.Statement],
                TryCatchStatement guarded => guarded.TryStatements.Statements.Concat(guarded.CatchStatements.Statements),
                _ => null
            };
            if (children is null) yield return (statement, nested);
            else foreach (var child in Leaves(children, true)) yield return child;
        }
    }

    internal (int Line, int Column) Position(int offset)
    {
        var line = Array.BinarySearch(lineStarts, offset);
        if (line < 0) line = ~line - 1;
        return (line + 1, offset - lineStarts[line] + 1);
    }

    private static int[] LineStarts(string input)
    {
        var starts = new List<int> { 0 };
        for (var i = 0; i < input.Length; i++)
        {
            if (input[i] is not ('\r' or '\n')) continue;
            if (input[i] == '\r' && i + 1 < input.Length && input[i + 1] == '\n') i++;
            starts.Add(i + 1);
        }
        return starts.ToArray();
    }
}
