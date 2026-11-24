using System.Text.Json;
using SqlTuningLab.Core;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class StaticSqlGoldenTests
{
    private static readonly Dataset Golden = JsonSerializer.Deserialize<Dataset>(File.ReadAllText(
        Path.Combine(AppContext.BaseDirectory, "Fixtures", "Golden", "static-sql.json")),
        new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

    public static IEnumerable<object[]> Cases => Golden.Cases.Select(item => new object[] { item.CaseId });

    [Theory]
    [MemberData(nameof(Cases))]
    public void MatchesTheManuallyAnnotatedTokenRanges(string caseId)
    {
        var item = Golden.Cases.Single(test => test.CaseId == caseId);
        var result = SqlAnalyzer.Analyze(item.Sql);
        Assert.True(result.ParseSucceeded);
        var expected = item.Expected.Select(range => Locate(item.Sql, item.Rule, range)).OrderBy(value => value).ToArray();
        var actual = result.Findings.Where(finding => finding.RuleId == item.Rule).Select(Range).OrderBy(value => value).ToArray();
        Assert.Equal(expected, actual);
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

    private static (string, int, int, int, int) Locate(string sql, string rule, TokenRange range)
    {
        var offset = -1;
        for (var match = 0; match < range.Occurrence; match++)
        {
            offset = sql.IndexOf(range.Token, offset + 1, StringComparison.Ordinal);
            Assert.True(offset >= 0, $"Missing golden token for {rule}");
        }
        var start = Position(sql[..offset]);
        var end = Position(sql[..(offset + range.Token.Length)]);
        return (rule, start.Line, start.Column, end.Line, end.Column);
    }

    private static (int Line, int Column) Position(string prefix)
    {
        var lines = prefix.Split('\n');
        return (lines.Length, lines[^1].Length + 1);
    }

    private static (string, int, int, int, int) Range(Finding finding) =>
        (finding.RuleId, finding.StartLine, finding.StartColumn, finding.EndLine, finding.EndColumn);

    private sealed record Dataset(SqlCase[] Cases, SqlCase Mixed);
    private sealed record SqlCase(string CaseId, string Rule, string Decision, string Basis, string Sql, TokenRange[] Expected);
    private sealed record TokenRange(string Token, int Occurrence, string? Rule);
}
