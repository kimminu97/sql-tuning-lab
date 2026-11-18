using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core;
using Xunit;

public class RuleTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Theory]
    [InlineData("YEAR(o.OrderDate)", "YEAR(o.OrderDate)")]
    [InlineData("mOnTh(OrderDate)", "mOnTh(OrderDate)")]
    [InlineData("CONVERT(date, OrderDate)", "CONVERT(date, OrderDate)")]
    [InlineData("CAST(OrderDate AS date)", "CAST(OrderDate AS date)")]
    [InlineData("YEAR(\r\n  OrderDate)", "YEAR(\r\n  OrderDate)")]
    [InlineData("ABS(YEAR(OrderDate))", "YEAR(OrderDate)")]
    [InlineData("YEAR(COALESCE(OrderDate, BackupDate))", "YEAR(COALESCE(OrderDate, BackupDate))")]
    public void ReportsColumnFunctionRange(string predicate, string expectedText)
    {
        var sql = $"SELECT N'🚀';\nSELECT 1 FROM dbo.Orders o WHERE {predicate} = 1;";
        var finding = Assert.Single(Analyze(sql));
        Assert.Equal("SQL002", finding.RuleId);
        Assert.Equal("warning", finding.Severity);
        Assert.Equal(expectedText, SourceText(sql, finding));
    }

    [Theory]
    [InlineData("SELECT 1 FROM Orders WHERE OrderDate >= '2026-01-01'")]
    [InlineData("SELECT 1 WHERE YEAR('2026-01-01') = 2026")]
    [InlineData("SELECT 1 WHERE CONVERT(date, '2026-01-01') = '2026-01-01'")]
    [InlineData("SELECT 1 WHERE CONVERT(date, '2026-01-01', Style) = OrderDate")]
    [InlineData("SELECT 1 WHERE YEAR(NULL) IS NULL")]
    [InlineData("SELECT 1 FROM Orders WHERE dbo.YEAR(OrderDate) = 2026")]
    [InlineData("SELECT YEAR(OrderDate) FROM Orders ORDER BY MONTH(OrderDate)")]
    [InlineData("SELECT 1 FROM Orders GROUP BY OrderDate HAVING YEAR(OrderDate) = 2026")]
    [InlineData("SELECT 1 FROM Orders o JOIN Items i ON YEAR(o.OrderDate) = i.Year")]
    [InlineData("SELECT 1 WHERE 2026 = (SELECT YEAR(OrderDate) FROM Orders)")]
    [InlineData("SELECT 1 WHERE YEAR((SELECT OrderDate FROM Orders)) = 2026")]
    [InlineData("SELECT 1 FROM Orders WHERE dbo.Transform(OrderDate) = 1")]
    [InlineData("DELETE FROM Orders WHERE CURRENT OF cur")]
    [InlineData("-- WHERE YEAR(OrderDate) = 2026\nSELECT 'WHERE YEAR(OrderDate) = 2026'")]
    public void IgnoresNonTargetColumnFunctionContexts(string sql) => Assert.Empty(Analyze(sql));

    [Fact]
    public void AnalyzesEachWhereScopeAndNestedCallOnce()
    {
        const string sql = """
            SELECT 1 FROM Orders
            WHERE YEAR(CAST(OrderDate AS date)) = 2026
              AND EXISTS (SELECT MONTH(OtherDate) FROM Items WHERE MONTH(ItemDate) = 11)
            """;
        Assert.Collection(Analyze(sql),
            finding => Assert.Equal("YEAR(CAST(OrderDate AS date))", SourceText(sql, finding)),
            finding => Assert.Equal("CAST(OrderDate AS date)", SourceText(sql, finding)),
            finding => Assert.Equal("MONTH(ItemDate)", SourceText(sql, finding)));
    }

    [Theory]
    [InlineData("'%text'", "")]
    [InlineData("'_text%'", "")]
    [InlineData("N'%text%'", "")]
    [InlineData("'%O''Brien'", "")]
    [InlineData("'%🚀\r\ntext'", "")]
    [InlineData("'%first\nsecond'", "")]
    [InlineData("'[ab]text'", "")]
    [InlineData("'[a-c]text'", "")]
    [InlineData("'[^a]text'", "")]
    [InlineData("'[!^a]text'", " ESCAPE '!'")]
    [InlineData("'[!]x]text'", " ESCAPE '!'")]
    [InlineData("'%text!_'", " ESCAPE '!'")]
    public void ReportsLikePatternRange(string pattern, string escape)
    {
        var sql = $"SELECT N'🚀' FROM Items WHERE Name LIKE {pattern}{escape};";
        var finding = Assert.Single(Analyze(sql));
        Assert.Equal("SQL003", finding.RuleId);
        Assert.Equal("warning", finding.Severity);
        Assert.Equal(pattern, SourceText(sql, finding));
    }

    [Theory]
    [InlineData("Name LIKE 'text%'")]
    [InlineData("Name LIKE 't%ext'")]
    [InlineData("Name = '%text'")]
    [InlineData("Name LIKE '\\%text' ESCAPE '\\'")]
    [InlineData("Name LIKE '!_text' ESCAPE '!'")]
    [InlineData("Name LIKE '%_text' ESCAPE '%'")]
    [InlineData("Name LIKE '![ab]text' ESCAPE '!'")]
    [InlineData("Name LIKE '[%]text'")]
    [InlineData("Name LIKE '[_]text'")]
    [InlineData("Name LIKE '[[]text'")]
    [InlineData("Name LIKE '[!]]text' ESCAPE '!'")]
    [InlineData("Name LIKE '[ab'")]
    [InlineData("Name LIKE @pattern")]
    [InlineData("Name LIKE '%' + @suffix")]
    [InlineData("Name LIKE '%text' ESCAPE @escape")]
    [InlineData("Name LIKE '%text' ESCAPE 'xx'")]
    [InlineData("Name LIKE ''")]
    [InlineData("Name LIKE NULL")]
    [InlineData("Name = 'Name LIKE ''%text''' -- Name LIKE '%text'")]
    public void IgnoresFixedOrUnknownLikePrefixes(string condition) =>
        Assert.Empty(Analyze($"SELECT 1 FROM Items WHERE {condition}"));

    [Fact]
    public void ReportsMultipleLikePredicatesIncludingNotLike()
    {
        const string sql = "SELECT 1 FROM Items WHERE Name LIKE '%a' OR Name NOT LIKE '_b%'";
        Assert.Equal(["'%a'", "'_b%'"], Analyze(sql).Select(finding => SourceText(sql, finding)));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ApiKeepsContractAndOrdersMixedRules(bool valid)
    {
        var sql = """
            SELECT * FROM Orders
            WHERE Name LIKE '%x' AND YEAR(OrderDate) = 2026 AND Alias LIKE '_y';
            """;
        if (!valid)
            sql += "SELECT FROM";

        using var client = factory.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        response.EnsureSuccessStatusCode();
        var result = Assert.IsType<AnalysisResult>(await response.Content.ReadFromJsonAsync<AnalysisResult>());
        Assert.Equal(valid, result.ParseSucceeded);
        Assert.False(string.IsNullOrWhiteSpace(result.Disclaimer));
        if (valid)
        {
            Assert.Empty(result.ParseErrors);
            Assert.Equal(["SQL001", "SQL003", "SQL002", "SQL003"], result.Findings.Select(finding => finding.RuleId));
            Assert.Equal(["*", "'%x'", "YEAR(OrderDate)", "'_y'"],
                result.Findings.Select(finding => SourceText(sql, finding)));
        }
        else
        {
            Assert.NotEmpty(result.ParseErrors);
            Assert.Empty(result.Findings);
        }
    }

    private static IReadOnlyList<Finding> Analyze(string sql)
    {
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(error => error.Message)));
        return result.Findings;
    }

    private static string SourceText(string sql, Finding finding)
    {
        var start = Offset(finding.StartLine, finding.StartColumn);
        var end = Offset(finding.EndLine, finding.EndColumn);
        return sql[start..end];

        int Offset(int line, int column)
        {
            var offset = 0;
            for (var i = 1; i < line; i++)
            {
                var newline = sql.IndexOf('\n', offset);
                Assert.InRange(newline, offset, sql.Length - 1);
                offset = newline + 1;
            }

            return offset + column - 1;
        }
    }
}
