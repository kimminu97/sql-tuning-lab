using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core;
using Xunit;

public class AnalysisTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Theory]
    [InlineData("SELECT * FROM dbo.Orders", 1, 8, 1, 9)]
    [InlineData("SELECT O.* FROM dbo.Orders AS O", 1, 8, 1, 11)]
    [InlineData("SELECT 1 FROM (SELECT * FROM dbo.Orders) AS O", 1, 23, 1, 24)]
    [InlineData("SELECT '🚀'; SELECT * FROM dbo.Orders", 1, 21, 1, 22)]
    [InlineData("SELECT 1;\r\nSELECT O\r\n.* FROM dbo.Orders AS O", 2, 8, 3, 3)]
    [InlineData("SELECT 1;\nSELECT * FROM dbo.Orders", 2, 8, 2, 9)]
    public void FindsWildcardAtAstRange(string sql, int startLine, int startColumn, int endLine, int endColumn)
    {
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded);
        var finding = Assert.Single(result.Findings);
        Assert.Equal("SQL001", finding.RuleId);
        Assert.Equal((startLine, startColumn, endLine, endColumn),
            (finding.StartLine, finding.StartColumn, finding.EndLine, finding.EndColumn));
    }

    [Theory]
    [InlineData("SELECT COUNT(*) FROM dbo.Orders")]
    [InlineData("SELECT 'SELECT * FROM Orders' AS Example")]
    [InlineData("-- SELECT * FROM Orders\nSELECT OrderId FROM dbo.Orders")]
    [InlineData("SELECT 1 WHERE EXISTS (SELECT * FROM dbo.Orders)")]
    public void IgnoresOtherContexts(string sql)
    {
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded);
        Assert.Empty(result.Findings);
    }

    [Fact]
    public void AnalyzesDerivedProjectionInsideExists()
    {
        var result = SqlAnalyzer.Analyze("SELECT 1 WHERE EXISTS (SELECT * FROM (SELECT * FROM dbo.Orders) AS O)");
        Assert.True(result.ParseSucceeded);
        Assert.Equal(46, Assert.Single(result.Findings).StartColumn);
    }

    [Theory]
    [InlineData("", "tsql", HttpStatusCode.BadRequest)]
    [InlineData(" \t", "tsql", HttpStatusCode.BadRequest)]
    [InlineData("SELECT 1", "mysql", HttpStatusCode.BadRequest)]
    public async Task RejectsInvalidInput(string sql, string dialect, HttpStatusCode expected)
    {
        using var client = factory.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect });
        Assert.Equal(expected, response.StatusCode);
    }

    [Theory]
    [InlineData(200_000, HttpStatusCode.OK)]
    [InlineData(200_001, HttpStatusCode.RequestEntityTooLarge)]
    public async Task EnforcesLengthLimit(int length, HttpStatusCode expected)
    {
        using var client = factory.CreateClient();
        var sql = "SELECT 1".PadRight(length);
        using var response = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        Assert.Equal(expected, response.StatusCode);
    }

    [Theory]
    [InlineData("SELECT * FROM dbo.Orders", true)]
    [InlineData("SELECT * FROM dbo.Orders; SELECT FROM", false)]
    public async Task ReturnsAnalysisContract(string sql, bool parseSucceeded)
    {
        using var client = factory.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        response.EnsureSuccessStatusCode();
        var result = await response.Content.ReadFromJsonAsync<AnalysisResult>();
        Assert.NotNull(result);
        Assert.Equal(parseSucceeded, result.ParseSucceeded);
        if (parseSucceeded)
        {
            Assert.Equal(8, Assert.Single(result.Findings).StartColumn);
            Assert.Empty(result.ParseErrors);
        }
        else
        {
            Assert.Empty(result.Findings);
            Assert.NotEmpty(result.ParseErrors);
        }
    }
}
