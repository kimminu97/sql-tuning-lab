using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core;
using Xunit;

public class AdditionalRuleTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private const string MixedSql = """
        SELECT DISTINCT *
        FROM dbo.Orders AS O
        WHERE YEAR(O.OrderDate) = 2026
          AND O.CustomerName LIKE '%Kim'
          AND O.CustomerId NOT IN (
              SELECT C.CustomerId
              FROM dbo.ExcludedCustomers AS C
          )
          AND (
              O.Status = 'A'
              OR O.Status = 'B'
              OR O.Status = 'C'
          );
        """;

    [Theory]
    [InlineData("A.ItemSeq NOT IN (SELECT B.ItemSeq FROM dbo.ExcludedItems AS B)")]
    [InlineData("A.ItemSeq NOT IN (\r\n  SELECT NULL\r\n)")]
    public void ReportsWholeNotInSubqueryWithNullContext(string condition)
    {
        var sql = $"SELECT N'🚀' FROM dbo.Items AS A WHERE {condition};";
        var finding = Assert.Single(Find(sql, "SQL004"));
        Assert.Equal(condition, SelectedText(sql, finding));
        Assert.Equal("warning", finding.Severity);
        Assert.Contains("NULL", finding.Message);
        Assert.Contains("UNKNOWN", finding.Message);
        Assert.Contains("같은 반환 결과", finding.Suggestion);
    }

    [Theory]
    [InlineData("SELECT 1 WHERE Status NOT IN ('A', 'B', 'C')")]
    [InlineData("SELECT 1 WHERE ItemSeq NOT IN (1, NULL)")]
    [InlineData("SELECT 1 WHERE ItemSeq IN (SELECT ItemSeq FROM Items)")]
    [InlineData("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM Items)")]
    [InlineData("SELECT 1 WHERE NOT (ItemSeq IN (SELECT ItemSeq FROM Items))")]
    [InlineData("-- A NOT IN (SELECT Id FROM Items)\nSELECT 'A NOT IN (SELECT Id FROM Items)'")]
    public void IgnoresOtherInContexts(string sql) => Assert.Empty(Find(sql, "SQL004"));

    [Fact]
    public void ReportsEachNestedNotIn()
    {
        const string nested = "B.Id NOT IN (SELECT C.Id FROM C)";
        var outer = $"A.Id NOT IN (SELECT B.Id FROM B WHERE {nested})";
        var sql = $"SELECT A.Id FROM A WHERE {outer};";
        Assert.Equal([outer, nested], Find(sql, "SQL004").Select(finding => SelectedText(sql, finding)));
    }

    [Theory]
    [InlineData("A = 1 OR A = 2 OR A = 3", "A = 1 OR A = 2 OR A = 3", true)]
    [InlineData("A = 1 OR 2 = A OR A = 3 OR A = @a", "A = 1 OR 2 = A OR A = 3 OR A = @a", true)]
    [InlineData("(A = 1\r\n OR A = 2 OR A = 3) AND B = 1", "A = 1\r\n OR A = 2 OR A = 3", true)]
    [InlineData("A = 1 OR B = 2 AND C = 3 OR A = 4", "A = 1 OR B = 2 AND C = 3 OR A = 4", false)]
    [InlineData("A = 1 OR B = 2 OR C = 3", "A = 1 OR B = 2 OR C = 3", false)]
    [InlineData("A = 1 OR A = 2 OR A > 3", "A = 1 OR A = 2 OR A > 3", false)]
    public void ReportsEachOrGroupOnceWithApplicableSuggestion(string condition, string range, bool suggestsIn)
    {
        var sql = $"SELECT N'🚀' FROM Items WHERE {condition};";
        var finding = Assert.Single(Find(sql, "SQL005"));
        Assert.Equal(range, SelectedText(sql, finding));
        Assert.Equal("info", finding.Severity);
        Assert.Equal(suggestsIn, finding.Suggestion.Contains("IN 조건", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("SELECT 1 WHERE A = 1 OR A = 2")]
    [InlineData("SELECT 1 WHERE A = 1 AND B = 2 AND C = 3")]
    [InlineData("SELECT 1 WHERE (A = 1 OR A = 2) OR A = 3")]
    [InlineData("SELECT 1 WHERE (A = 1 OR A = 2) AND (B = 1 OR B = 2)")]
    [InlineData("SELECT 1 FROM A JOIN B ON A.Id = B.X OR A.Id = B.Y OR A.Id = B.Z")]
    [InlineData("SELECT A FROM Items GROUP BY A HAVING A = 1 OR A = 2 OR A = 3")]
    [InlineData("SELECT 1 WHERE EXISTS (SELECT A FROM Items GROUP BY A HAVING A = 1 OR A = 2 OR A = 3)")]
    [InlineData("-- A = 1 OR A = 2 OR A = 3\nSELECT 'A = 1 OR A = 2 OR A = 3'")]
    public void IgnoresShortOrOutOfScopeGroups(string sql) => Assert.Empty(Find(sql, "SQL005"));

    [Fact]
    public void ReportsSeparatedAndNestedQueryGroupsIndependently()
    {
        const string a = "A = 1 OR A = 2 OR A = 3";
        const string b = "B = 1 OR B = 2 OR B = 3";
        const string c = "C = 1 OR C = 2 OR C = 3";
        var sql = $"SELECT 1 WHERE ({a}) AND ({b}) AND EXISTS (SELECT 1 WHERE {c});";
        Assert.Equal([a, b, c], Find(sql, "SQL005").Select(finding => SelectedText(sql, finding)));
    }

    [Theory]
    [InlineData("SELECT DISTINCT A FROM Items", "DISTINCT")]
    [InlineData("SELECT DISTINCT A.Id, B.Name FROM A JOIN B ON A.Id = B.Id", "DISTINCT")]
    [InlineData("SELECT N'🚀'; SELECT /* DISTINCT */ dIsTiNcT TOP (3) Id FROM Items", "dIsTiNcT")]
    [InlineData("SELECT Id FROM (SELECT DISTINCT Id FROM Items) AS I", "DISTINCT")]
    [InlineData("WITH C AS (SELECT DISTINCT Id FROM Items) SELECT Id FROM C", "DISTINCT")]
    public void SelectsOnlyDistinctKeyword(string sql, string expected)
    {
        var finding = Assert.Single(Find(sql, "SQL006"));
        Assert.Equal(expected, SelectedText(sql, finding));
        Assert.Equal(sql.LastIndexOf(expected, StringComparison.Ordinal) + 1, finding.StartColumn);
        Assert.Contains("결과가 달라질 수", finding.Message);
        Assert.Equal("info", finding.Severity);
    }

    [Theory]
    [InlineData("SELECT A FROM Items")]
    [InlineData("SELECT A FROM Items GROUP BY A")]
    [InlineData("SELECT COUNT(DISTINCT A) FROM Items")]
    [InlineData("SELECT 1 WHERE A IS DISTINCT FROM B")]
    [InlineData("-- SELECT DISTINCT A\nSELECT 'SELECT DISTINCT A'")]
    public void IgnoresOtherDistinctContexts(string sql) => Assert.Empty(Find(sql, "SQL006"));

    [Fact]
    public void ReportsEachDistinctSelectInSourceOrder()
    {
        const string sql = "WITH C AS (SELECT distinct Id FROM Items)\nSELECT DISTINCT Id FROM C UNION ALL SELECT Distinct Id FROM C;";
        Assert.Equal(["distinct", "DISTINCT", "Distinct"], Find(sql, "SQL006").Select(finding => SelectedText(sql, finding)));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ApiSortsAllSixFindingsAndSkipsInvalidScripts(bool valid)
    {
        var sql = valid ? MixedSql : MixedSql + "\nSELECT FROM";
        using var client = factory.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        response.EnsureSuccessStatusCode();
        var result = Assert.IsType<AnalysisResult>(await response.Content.ReadFromJsonAsync<AnalysisResult>());
        Assert.Equal(valid, result.ParseSucceeded);
        Assert.False(string.IsNullOrWhiteSpace(result.Disclaimer));

        if (!valid)
        {
            Assert.Empty(result.Findings);
            Assert.NotEmpty(result.ParseErrors);
            return;
        }

        Assert.Empty(result.ParseErrors);
        Assert.Equal(["SQL006", "SQL001", "SQL002", "SQL003", "SQL004", "SQL005"],
            result.Findings.Select(finding => finding.RuleId));
        Assert.Equal(
            ["DISTINCT", "*", "YEAR(O.OrderDate)", "'%Kim'",
             "O.CustomerId NOT IN (\n      SELECT C.CustomerId\n      FROM dbo.ExcludedCustomers AS C\n  )",
             "O.Status = 'A'\n      OR O.Status = 'B'\n      OR O.Status = 'C'"],
            result.Findings.Select(finding => SelectedText(sql, finding)));
    }

    private static IEnumerable<Finding> Find(string sql, string ruleId)
    {
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(error => error.Message)));
        return result.Findings.Where(finding => finding.RuleId == ruleId);
    }

    private static string SelectedText(string sql, Finding finding)
    {
        var lines = sql.Split('\n');
        var start = Offset(finding.StartLine, finding.StartColumn);
        var end = Offset(finding.EndLine, finding.EndColumn);
        return sql[start..end];

        int Offset(int line, int column) => lines.Take(line - 1).Sum(value => value.Length + 1) + column - 1;
    }
}
