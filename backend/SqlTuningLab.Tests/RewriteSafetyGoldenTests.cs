using System.Text.Json;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using SqlTuningLab.Core.Rewrites;
using SqlTuningLab.Core.Schema;
using Xunit;

public sealed class RewriteSafetyGoldenTests
{
    private sealed record Need(string Code, string State, string? Reason);
    private sealed record Case(string Id, string Rule, string Pattern, string Sql, string Edit, JsonElement Expected,
        string? Ddl = null, string? Database = null, bool Blocked = false, Need[]? Requirements = null,
        int Occurrence = 1, string? Statement = null, string? StatementKey = null, string? Query = null, string? ContextState = null);

    private static readonly Case[] Cases = JsonSerializer.Deserialize<Case[]>(File.ReadAllText(
        Path.Combine(AppContext.BaseDirectory, "Fixtures", "Golden", "rewrite-safety.json")),
        new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

    public static IEnumerable<object[]> SafetyCases => Cases.Select(row => new object[] { row.Id });

    [Theory]
    [MemberData(nameof(SafetyCases))]
    public void ChecksIndependentCandidateAndSchemaExpectations(string id)
    {
        var row = Cases.Single(value => value.Id == id);
        var start = -1;
        for (var i = 0; i < row.Occurrence; i++)
        {
            start = row.Sql.IndexOf(row.Edit, start + 1, StringComparison.Ordinal);
            Assert.True(start >= 0, $"Missing expected source range for {id}");
        }
        var length = row.Edit.Length;
        var catalogExpected = row.Blocked || row.Expected.ValueKind != JsonValueKind.Null;
        var analysis = SqlAnalyzer.Analyze(row.Sql, includeRewrites: true);
        Assert.True(analysis.ParseSucceeded, $"{id}: {string.Join(", ", analysis.ParseErrors)}");
        var options = analysis.Rewrites!.Where(item => item.Pattern == row.Pattern && item.State == "eligible" &&
            item.Range is { } range && range.SourceStart == start && range.SourceLength == length).ToArray();

        var schema = row.Ddl is null ? null : new SchemaUse(SchemaInput.Import("ddl", row.Ddl), row.Database, "dbo");
        var preview = RewriteEngine.Generate(row.Sql, row.Pattern, start, length, schema);
        Assert.Equal(catalogExpected, options.Length != 0);
        Assert.Equal(row.Expected.ValueKind != JsonValueKind.Null, preview.Validation == "passed");

        if (row.ContextState is { } state)
        {
            var finding = Assert.Single(analysis.Findings, value => value.RuleId == row.Rule);
            var index = analysis.Findings.ToList().IndexOf(finding);
            var context = Assert.Single(SchemaEvaluation.Analyze(row.Sql, schema!).Diagnostics, value => value.FindingIndex == index);
            Assert.Equal(state, Assert.Single(context.ContextAssessment!.Requirements).State);
        }
        if (row.Requirements is { } required)
        {
            var assessment = Assert.IsType<SchemaRewriteAssessment>(preview.SchemaAssessment);
            Assert.Equal(row.Blocked, assessment.Blocks);
            var evaluation = Assert.Single(SchemaEvaluation.Analyze(row.Sql, schema!).Candidates, item =>
                item.Pattern == row.Pattern && item.SourceStart == start && item.SourceLength == length);
            Assert.Equal(evaluation.Requirements.Select(item => (item.Code, item.State, item.Reason)),
                assessment.Requirements.Select(item => (item.Code, item.State, item.Reason)));
            foreach (var expectation in required)
            {
                var actual = Assert.Single(assessment.Requirements, item => item.Code == expectation.Code);
                Assert.Equal(expectation.State, actual.State);
                if (expectation.Reason is not null) Assert.Equal(expectation.Reason, actual.Reason);
            }
        }
        Assert.Equal("unverified", preview.Equivalence);
        Assert.False(preview.IsPerformanceMeasured);

        if (row.Expected.ValueKind == JsonValueKind.Null)
        {
            Assert.Equal(row.Blocked ? "schema-precondition" : "stale-or-unsupported", preview.Reason);
            Assert.Null(preview.CandidateSql);
            Assert.Null(preview.CandidateStatement);
            return;
        }

        var selected = Assert.Single(options);
        var original = row.Statement ?? row.Sql;
        var statementOffset = row.Sql.IndexOf(original, StringComparison.Ordinal);
        Assert.Equal(row.Rule, analysis.Findings[selected.FindingIndex].RuleId);
        Assert.Equal(row.StatementKey ?? "sql-b1/s1", analysis.Findings[selected.FindingIndex].StatementKey);
        Assert.Equal(original, preview.OriginalStatement);
        Assert.Equal(row.Edit, preview.OriginalSql);
        Assert.Equal(selected.Range, preview.Range);
        Assert.Equal(Position(row.Sql[..start]), (preview.Range!.StartLine, preview.Range.StartColumn));
        Assert.Equal(Position(row.Sql[..(start + length)]), (preview.Range.EndLine, preview.Range.EndColumn));
        var query = row.Query ?? original;
        Assert.Equal(row.Sql.IndexOf(query, StringComparison.Ordinal), selected.QueryStart);
        Assert.NotEmpty(preview.Preconditions);
        Assert.All(preview.Preconditions, item => Assert.Equal("unconfirmed", item.Status));
        Assert.Contains(preview.Preconditions, item => item.Code == "RequiresObjectBinding");
        Assert.NotEmpty(preview.SemanticRisks);

        var rewritten = ParseOne(preview.CandidateStatement!);
        if (row.Expected.ValueKind == JsonValueKind.Array)
        {
            Assert.Equal("statement", preview.Scope);
            var branch = Assert.IsType<IfStatement>(rewritten);
            var predicate = Assert.IsType<BooleanIsNullExpression>(branch.Predicate);
            Assert.False(predicate.IsNot);
            Assert.Equal("@p", Assert.IsType<VariableReference>(predicate.Expression).Name);
            var expected = row.Expected.EnumerateArray().Select(text => ParseOne(text.GetString()!)).ToArray();
            var actual = new[] { branch.ThenStatement, branch.ElseStatement };
            Assert.Equal(2, expected.Length);
            for (var i = 0; i < expected.Length; i++)
            {
                var block = Assert.IsType<BeginEndBlockStatement>(actual[i]);
                var select = Assert.IsType<SelectStatement>(Assert.Single(block.StatementList.Statements));
                Assert.Null(select.Into);
                Assert.Equal(Normalize(expected[i]), Normalize(select));
            }
        }
        else
        {
            Assert.Equal("expression", preview.Scope);
            var expected = row.Expected.GetString()!;
            Assert.Equal(expected, preview.CandidateSql);
            var relative = start - statementOffset;
            Assert.Equal(original[..relative] + expected + original[(relative + length)..], preview.CandidateStatement);
            Assert.Equal(ParseOne(original).GetType(), rewritten.GetType());
        }
    }

    private static (int, int) Position(string prefix)
    {
        var lines = prefix.Split('\n');
        return (lines.Length, lines[^1].Length + 1);
    }

    private static TSqlStatement ParseOne(string sql)
    {
        var script = Assert.IsType<TSqlScript>(new TSql160Parser(true).Parse(new StringReader(sql), out var errors));
        Assert.Empty(errors);
        return Assert.Single(Assert.Single(script.Batches).Statements);
    }

    private static string Normalize(TSqlFragment fragment)
    {
        new Sql160ScriptGenerator().GenerateScript(fragment, out var sql);
        return sql;
    }
}
