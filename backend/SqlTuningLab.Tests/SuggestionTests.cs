using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using Xunit;

public class SuggestionTests
{
    [Theory]
    [InlineData("YEAR(OrderDate) = 2026", "(OrderDate >= '20260101' AND OrderDate < '20270101')")]
    [InlineData("YEAR(OrderDate) = 1753", "(OrderDate >= '17530101' AND OrderDate < '17540101')")]
    [InlineData("YEAR(OrderDate) = 9998", "(OrderDate >= '99980101' AND OrderDate < '99990101')")]
    [InlineData("OtherId = 1 OR NOT (year(A /* note */ . [Order]]Date]) = 2026)",
        "(A.[Order]]Date] >= '20260101' AND A.[Order]]Date] < '20270101')")]
    public void BuildsYearPredicateWithDateTypePrecondition(string condition, string expected)
    {
        var improvement = Suggestion($"SELECT Id FROM Sample A WHERE {condition}", "SQL002");
        AssertCandidate(improvement, expected);
        Assert.Contains(improvement.Preconditions, condition => condition.Contains("날짜 타입을 확인할 수 없습니다"));
        Assert.Contains(improvement.SemanticRisks, risk => risk.Contains("datetimeoffset"));
        Assert.Contains(improvement.VerificationSteps, step => step.Contains("NULL") && step.Contains("정각"));
    }

    [Theory]
    [InlineData("YEAR(OrderDate) = 1752")]
    [InlineData("YEAR(OrderDate) = 9999")]
    [InlineData("YEAR(OrderDate) = 0")]
    [InlineData("YEAR(OrderDate) = -2026")]
    [InlineData("YEAR(OrderDate) = 2147483648")]
    [InlineData("YEAR(OrderDate) = 2026.0")]
    [InlineData("YEAR(OrderDate) = NULL")]
    [InlineData("YEAR(OrderDate) = @year")]
    [InlineData("YEAR(OrderDate) = 2000 + 26")]
    [InlineData("YEAR(OrderDate) > 2026")]
    [InlineData("2026 = YEAR(OrderDate)")]
    [InlineData("YEAR(COALESCE(OrderDate, BackupDate)) = 2026")]
    [InlineData("ABS(YEAR(OrderDate)) = 2026")]
    [InlineData("MONTH(OrderDate) = 2")]
    [InlineData("CAST(OrderDate AS date) IS NULL")]
    [InlineData("CONVERT(date, OrderDate) IS NULL")]
    public void KeepsGuidanceForUnsupportedYearOrFunction(string condition) =>
        AssertGuidance(Suggestion($"SELECT Id FROM Sample WHERE {condition}", "SQL002"));

    [Theory]
    [InlineData("Status = 'A' OR Status = 'B' OR Status = 'C'", "(Status IN ('A', 'B', 'C'))")]
    [InlineData("NOT ([A].[Id] = 1 OR 2 = [A].[Id] OR [A].[Id] = 3) AND Active = 1",
        "([A].[Id] IN (1, 2, 3))")]
    [InlineData("Status = N'O''Brien' OR Status = N'가' OR Status = N'C'",
        "(Status IN (N'O''Brien', N'가', N'C'))")]
    public void BuildsInListWithOriginalOrderAndLiteralTypes(string condition, string expected) =>
        AssertCandidate(Suggestion($"SELECT Id FROM Sample A WHERE {condition}", "SQL005"), expected);

    [Theory]
    [InlineData("Id = 1 OR OtherId = 2 OR Id = 3")]
    [InlineData("Id = 1 OR Id = 2 OR Id = 3 AND Active = 1")]
    [InlineData("Id = 1 OR Id = 2 OR Id IS NULL")]
    [InlineData("Id = 1 OR Id = 2 OR Id = NULL")]
    [InlineData("Id = 1 OR Id = 2 OR Id = @id")]
    [InlineData("Id = 1 OR Id = 2 OR Id = 1 + 2")]
    [InlineData("Id = 1 OR Id = 2 OR Id = (SELECT Id FROM Other)")]
    [InlineData("Id = 1 OR Id = 2 OR Id = 2147483648")]
    [InlineData("Id = 1 OR Id = 2 OR Id = -3")]
    [InlineData("Id = 1 OR Id = 2 OR Id > 3")]
    [InlineData("Id = 1 OR Id = 2 OR Id = '3'")]
    [InlineData("Id = 1 OR Id = 2 OR id = 3")]
    [InlineData("Status = N'A' OR Status = 'B' OR Status = 'C'")]
    [InlineData("Status = 'A' COLLATE Latin1_General_CI_AS OR Status = 'B' OR Status = 'C'")]
    [InlineData("Status COLLATE Latin1_General_CI_AS = 'A' OR Status = 'B' OR Status = 'C'")]
    public void KeepsGuidanceForMixedOrUnsupportedBranches(string condition) =>
        AssertGuidance(Suggestion($"SELECT Id FROM Sample WHERE {condition}", "SQL005"));

    [Theory]
    [InlineData("SELECT * FROM Sample", "SQL001", "스키마")]
    [InlineData("SELECT Id FROM Sample WHERE Label LIKE '%abc'", "SQL003", "반환 행")]
    [InlineData("SELECT Id FROM Sample WHERE Id NOT IN (SELECT Id FROM Other)", "SQL004", "UNKNOWN")]
    [InlineData("SELECT DISTINCT Id FROM Sample", "SQL006", "중복 행")]
    public void PreservesGuidanceOnlyForOtherRules(string sql, string rule, string risk)
    {
        var improvement = Suggestion(sql, rule);
        AssertGuidance(improvement);
        Assert.Contains(improvement.SemanticRisks, item => item.Contains(risk));
    }

    private static ImprovementSuggestion Suggestion(string sql, string rule)
    {
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(error => error.Message)));
        return Assert.IsType<ImprovementSuggestion>(Assert.Single(result.Findings, item => item.RuleId == rule).Improvement);
    }

    private static void AssertCandidate(ImprovementSuggestion improvement, string expected)
    {
        Assert.Equal("conditional-sql", improvement.SuggestionType);
        Assert.Equal(expected, improvement.CandidateSql);
        Assert.False(improvement.IsPerformanceMeasured);
        Assert.Equal("high", improvement.Confidence);
        using var reader = new StringReader($"SELECT 1 FROM Sample A WHERE {improvement.CandidateSql};");
        new TSql160Parser(initialQuotedIdentifiers: true).Parse(reader, out var errors);
        Assert.Empty(errors);
    }

    private static void AssertGuidance(ImprovementSuggestion improvement)
    {
        Assert.Equal("guidance", improvement.SuggestionType);
        Assert.Null(improvement.CandidateSql);
        Assert.False(improvement.IsPerformanceMeasured);
        Assert.NotEmpty(improvement.Preconditions);
        Assert.NotEmpty(improvement.SemanticRisks);
        Assert.NotEmpty(improvement.VerificationSteps);
    }
}

public class SuggestionApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task ReturnsAdditiveImprovementWithExistingFindingFields()
    {
        using var client = factory.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/analyze",
            new { sql = "SELECT * FROM Sample WHERE YEAR(OrderDate) = 2026;", dialect = "tsql" });
        response.EnsureSuccessStatusCode();
        using var json = JsonDocument.Parse(await response.Content.ReadAsStreamAsync());
        var result = json.RootElement;
        Assert.True(result.GetProperty("parseSucceeded").GetBoolean());
        Assert.Empty(result.GetProperty("parseErrors").EnumerateArray());
        Assert.False(string.IsNullOrEmpty(result.GetProperty("disclaimer").GetString()));
        var findings = result.GetProperty("findings");
        var year = findings[1];
        Assert.Equal("SQL002", year.GetProperty("ruleId").GetString());
        Assert.Equal("warning", year.GetProperty("severity").GetString());
        var legacyFields = new[] { "title", "message", "startLine", "startColumn", "endLine", "endColumn",
            "suggestion", "requiresExecutionPlan", "verification" };
        Assert.All(legacyFields, field => Assert.True(year.TryGetProperty(field, out _), field));
        Assert.Equal("conditional-sql", year.GetProperty("improvement").GetProperty("suggestionType").GetString());
        Assert.False(year.GetProperty("improvement").GetProperty("isPerformanceMeasured").GetBoolean());
        var star = findings[0].GetProperty("improvement");
        Assert.Equal("guidance", star.GetProperty("suggestionType").GetString());
        Assert.Equal(JsonValueKind.Null, star.GetProperty("candidateSql").ValueKind);
    }
}
