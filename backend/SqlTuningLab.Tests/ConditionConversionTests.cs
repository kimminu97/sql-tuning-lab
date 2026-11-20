using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core;
using Xunit;

public class ConditionConversionTests
{
    private const string Source = "SELECT A.Id FROM dbo.SampleA AS A ";

    [Theory]
    [InlineData("INNER", "CAST(A.Id AS varchar(20)) = B.Code", "CAST(A.Id AS varchar(20))")]
    [InlineData("LEFT OUTER", "A.Id = CONVERT(int, B.Code)", "CONVERT(int, B.Code)")]
    [InlineData("RIGHT", "TRY_CAST(A.Code AS int) = B.Id", "TRY_CAST(A.Code AS int)")]
    [InlineData("FULL OUTER", "A.Id = TRY_CONVERT(int, B.Code, 0)", "TRY_CONVERT(int, B.Code, 0)")]
    [InlineData("INNER", "A.Id = B.Id AND (CONVERT(date, B.EventDate) = @Date)", "CONVERT(date, B.EventDate)")]
    [InlineData("INNER", "A.Id = B.Id OR ((CAST(((A.Code)) AS int))) = B.Id", "CAST(((A.Code)) AS int)")]
    public void JoinComparisonFindsAConvertedColumnAtTheCall(string join, string predicate, string text)
    {
        var sql = Source + $"{join} JOIN dbo.SampleB AS B ON {predicate};";
        var report = Analyze(sql);
        var finding = Assert.Single(Rule(report, "SQL007"));
        AssertRange(sql, finding, text, sql.IndexOf(text, StringComparison.Ordinal));
        Assert.Contains(text[..text.IndexOf('(')], finding.Message);
        Assert.Contains("미측정", finding.Message);
        Assert.Equal("sql-b1/s1", finding.StatementKey);
        AssertGuidance(finding);
        Assert.Empty(Rule(report, "SQL008"));
        Assert.Empty(Rule(report, "SQL002"));
    }

    [Fact]
    public void BothOperandsAndNestedJoinsAreVisitedOnce()
    {
        const string sql = Source +
            "JOIN (dbo.SampleB AS B FULL JOIN dbo.SampleC AS C ON CAST(B.Id AS bigint) = TRY_CAST(C.Code AS bigint)) " +
            "ON CONVERT(int, A.Code) = B.Id LEFT JOIN dbo.SampleD AS D ON C.Id = TRY_CONVERT(int, D.Code);";
        var actual = Rule(Analyze(sql), "SQL007");
        string[] expected = ["CAST(B.Id AS bigint)", "TRY_CAST(C.Code AS bigint)", "CONVERT(int, A.Code)", "TRY_CONVERT(int, D.Code)"];
        Assert.Equal(expected.Length, actual.Length);
        foreach (var (finding, text) in actual.Zip(expected))
            AssertRange(sql, finding, text, sql.IndexOf(text, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("A.Id = B.Id")]
    [InlineData("A.Id = CAST(@Code AS int)")]
    [InlineData("A.Id = CONVERT(int, N'151')")]
    [InlineData("A.Id = CAST(B.Id + 1 AS int)")]
    [InlineData("A.Id = CAST(COALESCE(B.Id, 0) AS int)")]
    [InlineData("A.Id = ABS(CAST(B.Id AS int))")]
    [InlineData("CAST(A.Id AS int) IS NULL")]
    [InlineData("A.Id = (SELECT MAX(CAST(C.Id AS int)) FROM dbo.SampleC AS C WHERE CAST(C.Id AS int) > 0)")]
    [InlineData("A.Id = CAST(B.Code COLLATE Latin1_General_BIN2 AS int)")]
    public void JoinCounterexamplesDoNotProduceSql007(string predicate)
    {
        var sql = "SELECT CAST(A.Id AS bigint) FROM dbo.SampleA AS A INNER JOIN dbo.SampleB B ON " + predicate + ";";
        Assert.Empty(Rule(Analyze(sql), "SQL007"));
    }

    [Theory]
    [InlineData("CAST(A.Code AS int) > 100 AND CAST(A.Code AS int) < 500", "CAST(A.Code AS int)", "CAST", 2)]
    [InlineData("CONVERT(date, A.EventDate) >= @DateFr AND CONVERT(date, A.EventDate) <= @DateTo", "CONVERT(date, A.EventDate)", "CONVERT", 2)]
    [InlineData("CONVERT(varchar(20), A.EventDate, 112) = 'a' OR CONVERT(varchar(20), A.EventDate, 112) = 'b' OR CONVERT(varchar(20), A.EventDate, 112) = 'c'",
        "CONVERT(varchar(20), A.EventDate, 112)", "CONVERT", 3)]
    [InlineData("TRY_CAST((A.Code) AS int) > 3 AND try_cast(A.Code AS INT) < 12", "TRY_CAST((A.Code) AS int)", "TRY_CAST", 2)]
    [InlineData("TRY_CONVERT(varchar(max), A.Code) LIKE 'ab%' AND TRY_CONVERT(VARCHAR(MAX), [A].[Code]) IS NOT NULL",
        "TRY_CONVERT(varchar(max), A.Code)", "TRY_CONVERT", 2)]
    [InlineData("CONVERT(varchar(20), A.EventDate, N'112') = 'a' AND CONVERT(varchar(20), A.EventDate, N'112') = 'b'",
        "CONVERT(varchar(20), A.EventDate, N'112')", "CONVERT", 2)]
    [InlineData("CAST(CAST(A.Code AS varchar(20)) AS int) > 100 AND CAST(CAST(A.Code AS varchar(20)) AS int) < 300",
        "CAST(A.Code AS varchar(20))", "CAST", 2)]
    [InlineData("CAST(A.Code AS decimal(12,4)) BETWEEN 5 AND 12 AND CAST(A.Code AS decimal(12,4)) > 7",
        "CAST(A.Code AS decimal(12,4))", "CAST", 2)]
    public void CountsExactOccurrencesAndKeepsTheFirstCall(string predicate, string text, string function, int count)
    {
        var sql = Source + "WHERE " + predicate + ";";
        var report = Analyze(sql);
        var finding = Assert.Single(Rule(report, "SQL008"));
        AssertRange(sql, finding, text, sql.IndexOf(text, StringComparison.Ordinal));
        Assert.Contains(function, finding.Message);
        Assert.Contains($"{count}회", finding.Message);
        Assert.Contains("쿼리 블록", finding.Message);
        Assert.Contains("미측정", finding.Message);
        AssertGuidance(finding);
        Assert.Empty(Rule(report, "SQL007"));
    }

    [Theory]
    [InlineData("CAST(A.Code AS int) > 3 AND TRY_CAST(A.Code AS int) < 12")]
    [InlineData("CAST(A.Code AS int) > 3 AND CONVERT(int, A.Code) < 12")]
    [InlineData("CAST(A.Code AS int) > 3 AND CAST(A.Code AS bigint) < 12")]
    [InlineData("CAST(A.Code AS varchar(20)) > '3' AND CAST(A.Code AS varchar(21)) < '12'")]
    [InlineData("CAST(A.Code AS decimal(12,4)) > 3 AND CAST(A.Code AS decimal(12,5)) < 12")]
    [InlineData("CONVERT(varchar(20), A.EventDate, 112) = 'a' AND CONVERT(varchar(20), A.EventDate, 101) = 'b'")]
    [InlineData("CONVERT(varchar(20), A.EventDate) = 'a' AND CONVERT(varchar(20), A.EventDate, NULL) = 'b'")]
    [InlineData("CONVERT(varchar(20), A.EventDate, @Style) = 'a' AND CONVERT(varchar(20), A.EventDate, @Style) = 'b'")]
    [InlineData("CONVERT(varchar(20), A.EventDate, N'112') = 'a' AND CONVERT(varchar(20), A.EventDate, '112') = 'b'")]
    [InlineData("CONVERT(varchar(20), A.EventDate, 'X') = 'a' AND CONVERT(varchar(20), A.EventDate, 'x') = 'b'")]
    [InlineData("CAST(A.Code AS int) > 3 AND CAST([A].[code] AS int) < 12")]
    [InlineData("CAST(A.Code AS int) > 3 AND CAST(a.Code AS int) < 12")]
    [InlineData("CAST(A.Code AS int) > 3 AND CAST(B.Code AS int) < 12")]
    [InlineData("CAST(A.Code AS int) > 3 AND CAST(A.Other AS int) < 12")]
    [InlineData("CAST(A.Code AS int) > 3 AND CAST(@Code AS int) < 12")]
    [InlineData("CONVERT(int, '100') = 3 OR CONVERT(int, '100') < 12")]
    [InlineData("CAST(A.Code AS varchar(20)) COLLATE Latin1_General_BIN = 'a' AND CAST(A.Code AS varchar(20)) COLLATE Latin1_General_BIN2 = 'b'")]
    [InlineData("CAST(A.Code + 1 AS int) > 3 AND CAST(A.Code + 1 AS int) < 12")]
    public void DistinctOrUnsupportedExpressionsAreNotGrouped(string predicate) =>
        Assert.Empty(Rule(Analyze(Source + "JOIN dbo.SampleB B ON A.Id = B.Id WHERE " + predicate), "SQL008"));

    [Theory]
    [InlineData("SELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) > 0 AND EXISTS (SELECT 1 FROM dbo.SampleA A WHERE CAST(A.Code AS int) < 10)")]
    [InlineData("WITH C AS (SELECT A.Code FROM dbo.SampleA A WHERE CAST(A.Code AS int) > 0) SELECT A.Code FROM C A WHERE CAST(A.Code AS int) < 10")]
    [InlineData("SELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) > 0 UNION ALL SELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) < 10")]
    [InlineData("SELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) > 0;\nSELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) < 10;")]
    [InlineData("SELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) > 0;\nGO\nSELECT A.Id FROM dbo.SampleA A WHERE CAST(A.Code AS int) < 10;")]
    [InlineData("SELECT CAST(A.Code AS int), CAST(A.Code AS int) FROM dbo.SampleA A ORDER BY CAST(A.Code AS int);")]
    [InlineData("SELECT A.Id FROM dbo.SampleA A WHERE A.Id = 1 /* CAST(A.Code AS int), CAST(A.Code AS int) */ AND A.Label = N'CAST(A.Code AS int)'")]
    [InlineData("SELECT A.Id FROM dbo.SampleA A JOIN dbo.SampleB B ON CAST(Code AS int) = B.Id WHERE CAST(Code AS int) > 2;")]
    public void KeepsQueryBlocksAndUnqualifiedClauseBoundariesSeparate(string sql) =>
        Assert.Empty(Rule(Analyze(sql), "SQL008"));

    [Fact]
    public void JoinsAndWhereGroupQualifiedConversionsButRetainAllRuleReasons()
    {
        const string sql = Source + "JOIN dbo.SampleB B ON CAST(A.Code AS int) = B.Id OR CAST(A.Code AS int) = B.ParentId " +
            "WHERE CAST(A.Code AS int) > 0 AND CONVERT(date, A.EventDate) = @Day;";
        var report = Analyze(sql);
        Assert.Equal(["SQL007", "SQL008", "SQL007", "SQL002", "SQL002"], report.Findings.Select(finding => finding.RuleId));
        var group = Assert.Single(Rule(report, "SQL008"));
        Assert.Contains("3회", group.Message);
        AssertRange(sql, group, "CAST(A.Code AS int)", sql.IndexOf("CAST", StringComparison.Ordinal));
    }

    [Fact]
    public void RepetitionInSeparateQueryBlocksProducesOneGroupPerBlockAndStatementKeysAreLocal()
    {
        const string sql = "CREATE PROCEDURE dbo.Synthetic AS BEGIN\n" + Source +
            "JOIN dbo.SampleB B ON CAST(A.Code AS int) = B.Id OR CAST(A.Code AS int) = B.ParentId;\nEND;\nGO\n" +
            Source + "WHERE CONVERT(date, A.EventDate) >= @Start AND CONVERT(date, A.EventDate) < @End;";
        var report = Analyze(sql);
        var joins = Rule(report, "SQL007");
        Assert.Equal(2, joins.Length);
        Assert.All(joins, finding => Assert.Equal("sql-b1/s1", finding.StatementKey));
        var groups = Rule(report, "SQL008");
        Assert.Equal(["sql-b1/s1", "sql-b2/s1"], groups.Select(finding => finding.StatementKey));
        Assert.All(groups, finding => Assert.Contains("2회", finding.Message));
        Assert.Equal(2, Rule(report, "SQL002").Length);
    }

    [Theory]
    [InlineData("\r\n")]
    [InlineData("\n")]
    public void UsesUtf16ColumnsAndExactMultilineCallRange(string newline)
    {
        var first = "CONVERT(" + newline + "    int, ((A.[번호])))";
        var sql = "SELECT N'한글🚀', A.Id FROM dbo.SampleA A" + newline +
            "JOIN dbo.SampleB B ON /* 한글 🚀 */ " + first + " = B.Id" + newline +
            "WHERE convert( int, A.[번호] /* 비교 */ ) > 100;";
        var report = Analyze(sql);
        var offset = sql.IndexOf(first, StringComparison.Ordinal);
        AssertRange(sql, Assert.Single(Rule(report, "SQL007")), first, offset);
        AssertRange(sql, Assert.Single(Rule(report, "SQL008")), first, offset);
    }

    [Fact]
    public void LongAndDeepInputKeepsOccurrenceCountsAndScopes()
    {
        const int count = 120;
        var joins = string.Concat(Enumerable.Range(1, count).Select(i =>
            $"INNER JOIN dbo.SampleB B{i} ON CAST((A.Code) AS int) = B{i}.Id\n"));
        var nested = new string('(', 32) + "CAST(A.Code AS int) > 2" + new string(')', 32);
        var sql = "/*" + new string(' ', 150_000) + "*/\n" + Source + joins + "WHERE " + nested + ";\nGO\n" +
            Source + "WHERE CAST(A.Code AS int) < 30;";
        Assert.InRange(sql.Length, 150_000, SqlAnalyzer.MaxLength);
        var report = Analyze(sql);
        var found = Rule(report, "SQL007");
        Assert.Equal(count, found.Length);
        Assert.Equal(count, found.Select(finding => (finding.StartLine, finding.StartColumn)).Distinct().Count());
        Assert.Contains("121회", Assert.Single(Rule(report, "SQL008")).Message);
    }

    [Fact]
    public async Task ApiKeepsSourceAndParameterMarkersOutOfNewGuidance()
    {
        await using var factory = new WebApplicationFactory<Program>();
        using var client = factory.CreateClient();
        const string sql = "SELECT A.Id FROM dbo.SYNTHETIC_PRIVATE_TABLE A JOIN dbo.SampleB B " +
            "ON CONVERT(int, A.Code) = B.Id AND CONVERT(int, A.Code) > @SYNTHETIC_PRIVATE_PARAMETER;";
        using var response = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("SYNTHETIC_PRIVATE", body);
        Assert.DoesNotContain("CONVERT(int, A.Code)", body);
        using var json = JsonDocument.Parse(body);
        var findings = json.RootElement.GetProperty("findings").EnumerateArray().ToArray();
        Assert.Equal(["SQL007", "SQL008", "SQL007"], findings.Select(item => item.GetProperty("ruleId").GetString()));
        Assert.All(findings, item =>
        {
            var suggestion = item.GetProperty("improvement");
            Assert.False(suggestion.GetProperty("isPerformanceMeasured").GetBoolean());
            Assert.Equal(JsonValueKind.Null, suggestion.GetProperty("candidateSql").ValueKind);
        });
    }

    private static AnalysisResult Analyze(string sql)
    {
        var report = SqlAnalyzer.Analyze(sql);
        Assert.True(report.ParseSucceeded, string.Join(", ", report.ParseErrors.Select(error => $"{error.Line}:{error.Column} {error.Message}")));
        return report;
    }

    private static Finding[] Rule(AnalysisResult report, string id) => report.Findings.Where(item => item.RuleId == id).ToArray();

    private static void AssertGuidance(Finding finding)
    {
        var guidance = Assert.IsType<ImprovementSuggestion>(finding.Improvement);
        Assert.Equal("guidance", guidance.SuggestionType);
        Assert.Null(guidance.CandidateSql);
        Assert.False(guidance.IsPerformanceMeasured);
        Assert.NotEmpty(guidance.Preconditions);
        Assert.NotEmpty(guidance.SemanticRisks);
        Assert.NotEmpty(guidance.VerificationSteps);
    }

    private static void AssertRange(string sql, Finding finding, string expected, int offset)
    {
        Assert.True(offset >= 0);
        var start = Regex.Split(sql[..offset], "\\r\\n|\\r|\\n");
        var end = Regex.Split(sql[..(offset + expected.Length)], "\\r\\n|\\r|\\n");
        Assert.Equal((start.Length, start[^1].Length + 1, end.Length, end[^1].Length + 1),
            (finding.StartLine, finding.StartColumn, finding.EndLine, finding.EndColumn));
    }
}
