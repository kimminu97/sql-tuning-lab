using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.Schema;

namespace SqlTuningLab.Core.Rewrites;

public static class RewriteEngine
{
    internal const string Eligible = "eligible";
    internal const string Held = "held";
    internal const string Metadata = "metadata";
    internal const string Guidance = "guidance";

    internal static IReadOnlyList<RewriteOption> Catalog(string sql, TSqlFragment fragment, SqlStatementSpans source,
        IReadOnlyList<SqlStatementSpan> statements, IReadOnlyList<Finding> findings)
    {
        var visitor = new RewriteVisitor(sql, fragment, statements);
        fragment.Accept(visitor);
        var results = new List<RewriteOption>(findings.Count);
        for (var i = 0; i < findings.Count; i++)
        {
            var finding = findings[i];
            if (finding.RuleId is "SQL007" or "SQL008" or "SQL010")
                results.Add(new(i, Metadata, finding.RuleId, "metadata"));
            else if (finding.RuleId is "SQL001" or "SQL003" or "SQL006")
                results.Add(new(i, Guidance, finding.RuleId));
            else if (visitor.Options.TryGetValue((finding.RuleId, source.Offset(finding.StartLine, finding.StartColumn)), out var offers))
                results.AddRange(offers.Select(offer => new RewriteOption(i, Eligible, offer.Pattern, null,
                    Range(source, offer.Edit), offer.Query.StartOffset)));
            else if (finding.PatternKind == Rules.SearchPredicateRule.SentinelOptional)
                results.Add(new(i, Held, "SQL011", "sentinel"));
            else
                results.Add(new(i, Held, finding.RuleId, visitor.Holds.GetValueOrDefault(
                    (finding.RuleId, source.Offset(finding.StartLine, finding.StartColumn)), visitor.QuotedSetting ? "quoted-identifier" : "unsupported-shape")));
        }
        MarkOverlaps(results);
        return results;
    }

    public static RewritePreview Generate(string sql, string pattern, int start, int length, SchemaUse? schema = null)
    {
        if (string.IsNullOrWhiteSpace(sql) || sql.Length > SqlAnalyzer.MaxLength ||
            start < 0 || length <= 0 || start > sql.Length - length)
            return RewritePreview.Hold("invalid-range");
        var fragment = SqlAnalyzer.Parse(sql, out var errors);
        if (errors.Count != 0) return RewritePreview.Hold("source-syntax");
        var source = new SqlStatementSpans(sql);
        var visitor = new RewriteVisitor(sql, fragment, source.Read(fragment), (pattern, start, length));
        fragment.Accept(visitor);
        var plan = visitor.Selected;
        if (plan is null) return RewritePreview.Hold("stale-or-unsupported");

        var assessment = schema is null ? null :
            SchemaEvaluation.Assess(plan, SchemaBinder.Bind(sql, fragment, SchemaInput.ValidateUse(schema)), schema);
        if (assessment?.Blocks == true)
            return RewritePreview.Hold("schema-precondition") with { SchemaAssessment = assessment };
        var whole = Slice(sql, plan.Statement);
        var edit = Slice(sql, plan.Edit);
        var replacement = plan.Build();
        var relativeStart = plan.Edit.StartOffset - plan.Statement.StartOffset;
        var after = plan.Pattern == "optional-null"
            ? replacement
            : Replace(whole, relativeStart, plan.Edit.FragmentLength, replacement);
        if (!Validate(plan, after, replacement, relativeStart))
            return RewritePreview.Hold("validation-failed", "failed");

        return new("passed", null, plan.Pattern == "optional-null" ? "statement" : "expression",
            Range(source, plan.Edit), edit, replacement, whole, after, plan.Preconditions, plan.Risks) { SchemaAssessment = assessment };
    }

    private static bool Validate(RewritePlan plan, string after, string replacement, int expectedStart)
    {
        // Bound duplicated SELECT statements and other expanded previews without lowering the source limit.
        if (after.Length > 2 * SqlAnalyzer.MaxLength + 1000) return false;
        var parsed = SqlAnalyzer.Parse(after, out var errors);
        if (errors.Count != 0 || parsed is not TSqlScript { Batches: [var batch] } ||
            batch.Statements is not [var statement]) return false;
        if (plan.Pattern == "optional-null")
            return statement is IfStatement
            {
                Predicate: BooleanIsNullExpression { IsNot: false, Expression: VariableReference },
                ThenStatement: BeginEndBlockStatement { StatementList.Statements: [SelectStatement { Into: null }] },
                ElseStatement: BeginEndBlockStatement { StatementList.Statements: [SelectStatement { Into: null }] }
            };
        if (statement.GetType() != plan.Statement.GetType()) return false;
        var validator = new ReplacementValidator(expectedStart, replacement.Length, plan.Pattern);
        statement.Accept(validator);
        return validator.Found;
    }

    private sealed class ReplacementValidator(int start, int length, string pattern) : TSqlFragmentVisitor
    {
        public bool Found { get; private set; }
        public override void ExplicitVisit(BooleanParenthesisExpression node)
        {
            if (node.StartOffset == start && node.FragmentLength == length)
            {
                Found = (pattern, node.Expression) switch
                {
                    ("year-range" or "month-range" or "cast-date" or "convert-date",
                        BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.And,
                            FirstExpression: BooleanComparisonExpression { ComparisonType: BooleanComparisonType.GreaterThanOrEqualTo },
                            SecondExpression: BooleanComparisonExpression { ComparisonType: BooleanComparisonType.LessThan } }) => true,
                    ("or-in", InPredicate { NotDefined: false, Subquery: null, Values.Count: >= 3 }) => true,
                    ("not-in-exists", BooleanNotExpression { Expression: ExistsPredicate }) => true,
                    ("isnull-int" or "coalesce-int",
                        BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.Or,
                            FirstExpression: BooleanComparisonExpression { ComparisonType: BooleanComparisonType.Equals },
                            SecondExpression: BooleanIsNullExpression { IsNot: false } }) => true,
                    _ => false
                };
            }
            if (!Found) base.ExplicitVisit(node);
        }
    }

    private static void MarkOverlaps(List<RewriteOption> options)
    {
        // The interval with the furthest end witnesses every overlap in this sweep.
        var farthest = -1;
        var end = 0;
        foreach (var index in Enumerable.Range(0, options.Count).Where(index => options[index].Range is not null)
                     .OrderBy(index => options[index].Range!.SourceStart))
        {
            var range = options[index].Range!;
            if (farthest >= 0 && range.SourceStart < end)
            {
                options[farthest] = options[farthest] with { OverlapsAnother = true };
                options[index] = options[index] with { OverlapsAnother = true };
            }
            if (range.End <= end) continue;
            end = range.End;
            farthest = index;
        }
    }

    internal static string Replace(string sql, int start, int length, string replacement) =>
        string.Concat(sql.AsSpan(0, start), replacement, sql.AsSpan(start + length));

    internal static string Slice(string sql, TSqlFragment span) => sql.Substring(span.StartOffset, span.FragmentLength);

    private static RewriteRange Range(SqlStatementSpans source, TSqlFragment span)
    {
        var (line, column) = source.Position(span.StartOffset);
        var (endLine, endColumn) = source.Position(span.StartOffset + span.FragmentLength);
        return new(span.StartOffset, span.FragmentLength, line, column, endLine, endColumn);
    }
}

internal sealed record RewritePlan(string Rule, string Pattern, TSqlStatement Statement, TSqlFragment Query,
    TSqlFragment Edit, Func<string> Build, IReadOnlyList<RewriteRequirement> Preconditions, IReadOnlyList<string> Risks)
{
    public IReadOnlyList<ColumnReferenceExpression> Operands { get; init; } = [];
    public IReadOnlyList<ScalarExpression> Values { get; init; } = [];
    public DateOnly? DateStart { get; init; }
    public DateOnly? DateEnd { get; init; }
}
