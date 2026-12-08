using System.Text.Json;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class StaticSqlGoldenTests
{
    private static readonly Dataset Golden = Read<Dataset>("static-sql.json");
    private static readonly Dataset Search = Read<Dataset>("search-predicates.json");
    private static readonly SqlCase[] Boundaries = Read<BoundaryDataset>("static-sql-boundaries.json").Cases;
    private static T Read<T>(string name) => JsonSerializer.Deserialize<T>(File.ReadAllText(
        Path.Combine(AppContext.BaseDirectory, "Fixtures", "Golden", name)), new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

    public static IEnumerable<object[]> Cases => Golden.Cases.Concat(Search.Cases).Select(item => new object[] { item.CaseId });
    public static IEnumerable<object[]> BoundaryCases => Boundaries.Select(item => new object[] { item.CaseId });

    [Theory]
    [MemberData(nameof(Cases))]
    public void MatchesTheManuallyAnnotatedTokenRanges(string caseId)
    {
        var item = Golden.Cases.Concat(Search.Cases).Single(test => test.CaseId == caseId);
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(error => error.Message)));
        var expected = item.Expected.Select(range => Locate(item.Sql, item.Rule, range)).OrderBy(value => value).ToArray();
        var actual = result.Findings.Where(finding => finding.RuleId == item.Rule).Select(Range).OrderBy(value => value).ToArray();
        Assert.Equal(expected, actual);
        if (Search.Cases.Contains(item))
            CheckSearchEvidence(item, result.Findings.Where(finding => finding.RuleId == item.Rule));
    }

    [Fact]
    public void KeepsAllEightRulesAndTheirStatementKeyInOneQuery()
    {
        var item = Golden.Mixed;
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded);
        var expected = item.Expected.Select(range => Locate(item.Sql, range.Rule!, range)).OrderBy(value => value);
        Assert.Equal(expected, result.Findings.Select(Range).OrderBy(value => value));
        Assert.All(result.Findings, finding => Assert.Equal("sql-b1/s1", finding.StatementKey));
    }

    [Fact]
    public void KeepsOldAndNewSearchDiagnosticsAndGuidanceIndependent()
    {
        var item = Search.Mixed;
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded);
        var expected = item.Expected.Select(range => Locate(item.Sql, range.Rule!, range)).OrderBy(value => value);
        Assert.Equal(expected, result.Findings.Select(Range).OrderBy(value => value));
        Assert.All(result.Findings, finding => Assert.Equal("sql-b1/s1", finding.StatementKey));
        CheckSearchEvidence(item with { Expected = item.Expected.Where(range => range.Rule is "SQL009" or "SQL010" or "SQL011").ToArray() },
            result.Findings.Where(finding => finding.RuleId is "SQL009" or "SQL010" or "SQL011"));
        Assert.NotNull(Assert.Single(result.Findings, finding => finding.RuleId == "SQL005").Improvement?.CandidateSql);
    }

    [Theory]
    [MemberData(nameof(BoundaryCases))]
    public void MatchesIndependentStatementAndTokenBoundaries(string caseId)
    {
        var item = Boundaries.Single(test => test.CaseId == caseId);
        var result = SqlAnalyzer.Analyze(item.Sql);
        if (item.Decision == "parse-error")
        {
            Assert.False(result.ParseSucceeded);
            Assert.NotEmpty(result.ParseErrors);
            Assert.Empty(result.Findings);
            Assert.Empty(result.Statements);
            return;
        }

        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(error => error.Message)));
        var findings = result.Findings.Where(finding => item.Rule == "mixed" || finding.RuleId == item.Rule).ToArray();
        var expected = item.Expected.Select(range => Locate(item.Sql, item.Rule, range)).OrderBy(value => value).ToArray();
        Assert.Equal(expected, findings.Select(Range).OrderBy(value => value).ToArray());
        var queryBlocks = new QueryBlocks();
        if (item.Expected.Any(range => range.Query is not null))
            new TSql160Parser(true).Parse(new StringReader(item.Sql), out _).Accept(queryBlocks);
        foreach (var range in item.Expected)
        {
            var finding = Assert.Single(findings, row => Range(row) == Locate(item.Sql, item.Rule, range));
            var start = Offset(item.Sql, finding.StartLine, finding.StartColumn);
            var end = Offset(item.Sql, finding.EndLine, finding.EndColumn);
            Assert.Equal(LocateOffset(item.Sql, range), start);
            Assert.Equal(range.Token.Length, end - start);
            Assert.Equal(range.Token, item.Sql[start..end]);
            Assert.Equal(range.StatementKey, finding.StatementKey);

            var statement = Assert.Single(result.Statements, row => row.StatementKey == range.StatementKey);
            var statementText = range.Statement ?? item.Sql;
            var statementStart = item.Sql.IndexOf(statementText, StringComparison.Ordinal);
            Assert.True(statementStart >= 0, $"Missing golden statement for {caseId}");
            Assert.Equal(statementStart, statement.StartOffset);
            Assert.Equal(statementText.Length, statement.EndOffset - statement.StartOffset);
            Assert.Equal(statementText, item.Sql[statement.StartOffset..statement.EndOffset]);
            if (range.Query is { } query)
            {
                var queryStart = statementText.IndexOf(query, StringComparison.Ordinal);
                Assert.True(queryStart >= 0, $"Missing golden query block for {caseId}");
                var owner = queryBlocks.Nodes.Where(node => node.StartOffset <= start && end <= node.StartOffset + node.FragmentLength)
                    .MinBy(node => node.FragmentLength);
                Assert.NotNull(owner);
                Assert.Equal((statementStart + queryStart, query.Length), (owner.StartOffset, owner.FragmentLength));
            }
            if (range.PatternKind is not null) Assert.Equal(range.PatternKind, finding.PatternKind);
            if (range.Count is { } count) Assert.Contains($"{count}회", finding.Message, StringComparison.Ordinal);
            if (range.Candidate is { } candidate) Assert.Equal(candidate, finding.Improvement?.CandidateSql is not null);
        }
    }

    private static void CheckSearchEvidence(SqlCase item, IEnumerable<Finding> findings)
    {
        var byRange = item.Expected.ToDictionary(range => Locate(item.Sql, range.Rule ?? item.Rule, range));
        foreach (var finding in findings)
        {
            Assert.Equal(byRange[Range(finding)].PatternKind, finding.PatternKind);
            Assert.Equal("info", finding.Severity);
            Assert.Contains("실행 성능은 미측정", finding.Message);
            var guidance = Assert.IsType<ImprovementSuggestion>(finding.Improvement);
            Assert.Equal("guidance", guidance.SuggestionType);
            Assert.False(guidance.IsPerformanceMeasured);
            Assert.Null(guidance.CandidateSql);
            Assert.NotEmpty(guidance.Preconditions);
            Assert.NotEmpty(guidance.SemanticRisks);
            Assert.NotEmpty(guidance.VerificationSteps);
            if (finding.PatternKind == "nullOptionalPredicate")
            {
                Assert.Contains(guidance.Preconditions, text => text.Contains("170", StringComparison.Ordinal));
                Assert.Contains(guidance.Preconditions, text => text.Contains("로컬 변수", StringComparison.Ordinal));
            }
        }
    }

    private static (string, int, int, int, int) Locate(string sql, string rule, TokenRange range)
    {
        var offset = LocateOffset(sql, range);
        var start = Position(sql[..offset]);
        var end = Position(sql[..(offset + range.Token.Length)]);
        return (range.Rule ?? rule, start.Line, start.Column, end.Line, end.Column);
    }

    private static int LocateOffset(string sql, TokenRange range)
    {
        var offset = -1;
        for (var match = 0; match < range.Occurrence; match++)
        {
            offset = sql.IndexOf(range.Token, offset + 1, StringComparison.Ordinal);
            Assert.True(offset >= 0, $"Missing golden token {range.Token}");
        }
        return offset;
    }

    private static int Offset(string sql, int line, int column)
    {
        var start = 0;
        for (var current = 1; current < line; current++)
        {
            var newline = sql.IndexOf('\n', start);
            Assert.True(newline >= 0);
            start = newline + 1;
        }
        return start + column - 1;
    }

    private static (int Line, int Column) Position(string prefix)
    {
        var lines = prefix.Split('\n');
        return (lines.Length, lines[^1].Length + 1);
    }

    private static (string, int, int, int, int) Range(Finding finding) =>
        (finding.RuleId, finding.StartLine, finding.StartColumn, finding.EndLine, finding.EndColumn);

    private sealed record Dataset(SqlCase[] Cases, SqlCase Mixed);
    private sealed record BoundaryDataset(SqlCase[] Cases);
    private sealed record SqlCase(string CaseId, string Rule, string Decision, string Basis, string Sql, TokenRange[] Expected);
    private sealed record TokenRange(string Token, int Occurrence, string? Rule, string? PatternKind,
        string? Statement = null, string? StatementKey = null, string? Query = null, int? Count = null, bool? Candidate = null);

    private sealed class QueryBlocks : TSqlFragmentVisitor
    {
        public List<QuerySpecification> Nodes { get; } = [];

        public override void Visit(QuerySpecification node) => Nodes.Add(node);
    }
}
