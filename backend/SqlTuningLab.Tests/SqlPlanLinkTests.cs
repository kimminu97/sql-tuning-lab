using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Xml.Linq;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using SqlTuningLab.Core;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

public class SqlPlanLinkTests
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    [Theory]
    [InlineData("SELECT * FROM dbo.Sample", "SelectStatement")]
    [InlineData("WITH c AS (SELECT * FROM dbo.Sample) SELECT id FROM c", "SelectStatement")]
    [InlineData("SELECT 1 FROM (SELECT * FROM dbo.Sample) AS d", "SelectStatement")]
    public void ResolvesFindingToTheWholeExecutableStatement(string sql, string kind)
    {
        var result = SqlAnalyzer.Analyze(sql);
        var statement = Assert.Single(result.Statements);
        Assert.Equal(kind, statement.Kind);
        Assert.Equal(sql, sql[statement.StartOffset..statement.EndOffset]);
        Assert.Equal(statement.StatementKey, Assert.Single(result.Findings).StatementKey);
    }

    [Fact]
    public void PreservesBatchRangesAndUnicodeOffsets()
    {
        const string sql = "SELECT '🚀'; SELECT * FROM dbo.A;\r\nGO\r\nSELECT DISTINCT id FROM dbo.B";
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded);
        Assert.Equal([1, 1, 2], result.Statements.Select(s => s.BatchIndex));
        Assert.Equal([1, 2, 1], result.Statements.Select(s => s.StatementIndex));
        var wildcard = result.Findings[0];
        Assert.Equal("sql-b1/s2", wildcard.StatementKey);
        Assert.Equal(sql.IndexOf("SELECT *", StringComparison.Ordinal), result.Statements[1].StartOffset);
        Assert.Equal((3, 1), (result.Statements[2].StartLine, result.Statements[2].StartColumn));
        Assert.Equal("sql-b2/s1", result.Findings[1].StatementKey);
    }

    [Fact]
    public void ExtractsProcedureLeavesWithoutAssigningControlPredicateToBranch()
    {
        const string sql = """
            CREATE PROCEDURE dbo.Sample AS
            BEGIN
              SELECT * FROM dbo.A;
              IF EXISTS (SELECT 1 FROM (SELECT * FROM dbo.B) AS d)
                SELECT * FROM dbo.C;
              ELSE
                SELECT * FROM dbo.D;
            END
            """;
        var result = SqlAnalyzer.Analyze(sql);
        Assert.True(result.ParseSucceeded);
        Assert.Equal(3, result.Statements.Count);
        Assert.All(result.Statements, statement => Assert.True(statement.IsNested));
        Assert.Equal(["sql-b1/s1", null, "sql-b1/s2", "sql-b1/s3"], result.Findings.Select(finding => finding.StatementKey));
    }

    [Fact]
    public void ShowsNoStatementBoundaryForParseErrors()
    {
        var result = SqlAnalyzer.Analyze("SELECT * FROM dbo.A; SELECT FROM");
        Assert.False(result.ParseSucceeded);
        Assert.Empty(result.Statements);
    }

    [Fact]
    public void MatchesUniqueStatementsWithoutUsingBatchOrStatementPosition()
    {
        const string first = "SELECT * FROM dbo.A";
        const string second = "SELECT * FROM dbo.B";
        using var plan = Plan(Statement(second), Statement(first));
        var links = SqlPlanMatcher.Match($"{first}\r\nGO\r\n{second}", plan)!;
        Assert.Collection(links,
            link => Assert.Equal(new SqlPlanMatch("sql-b1/s1", "automatic", "exact-text", "b1/s2"), link),
            link => Assert.Equal(new SqlPlanMatch("sql-b2/s1", "automatic", "exact-text", "b1/s1"), link));
    }

    [Theory]
    [InlineData("SELECT * FROM dbo.A", "select * FROM dbo.A")]
    [InlineData("SELECT 'a  b'", "SELECT 'a b'")]
    [InlineData("SELECT 1", "SELECT  1")]
    [InlineData("SELECT 1 -- comment", "SELECT /* comment */ 1")]
    public void DoesNotInferAnExactMatchFromSimilarText(string sql, string other)
    {
        using var plan = Plan(Statement(other));
        Assert.Equal(new SqlPlanMatch("sql-b1/s1", "unlinked", "no-exact-match"),
            Assert.Single(SqlPlanMatcher.Match(sql, plan)!));
    }

    [Fact]
    public void RequiresDecodedExactTextIncludingOriginalLineEndings()
    {
        const string sql = "SELECT 'a&b'\r\nFROM dbo.A";
        using var plan = Plan(Statement(sql));
        Assert.Equal("automatic", Assert.Single(SqlPlanMatcher.Match(sql, plan)!).Status);
        using var normalized = Plan(Statement(sql.Replace("\r\n", "\n")));
        Assert.Equal("unlinked", Assert.Single(SqlPlanMatcher.Match(sql, normalized)!).Status);
    }

    [Fact]
    public void HoldsDuplicateSqlAndPlanTextWithoutChoosing()
    {
        const string sql = "SELECT * FROM dbo.A";
        using var one = Plan(Statement(sql));
        using var two = Plan(Statement(sql), Statement(sql));
        var sqlDuplicates = SqlPlanMatcher.Match($"{sql}\nGO\n{sql}", one)!;
        Assert.Equal(2, sqlDuplicates.Count);
        Assert.All(sqlDuplicates, link => Assert.Equal(("uncertain", "duplicate-sql", null),
            (link.Status, link.Reason, link.PlanStatementKey)));
        Assert.Equal(new SqlPlanMatch("sql-b1/s1", "uncertain", "duplicate-plan"),
            Assert.Single(SqlPlanMatcher.Match(sql, two)!));
    }

    [Fact]
    public void HoldsContextualStatementsAndAllowsTextlessPlansToRemainUnlinked()
    {
        const string sql = "SELECT * FROM dbo.A";
        using var noText = Plan(Statement(null));
        Assert.Equal("no-plan-text", Assert.Single(SqlPlanMatcher.Match(sql, noText)!).Reason);

        using var simple = Plan(Statement(sql));
        Assert.Equal("sql-context", Assert.Single(SqlPlanMatcher.Match($"CREATE PROCEDURE dbo.P AS BEGIN {sql} END", simple)!).Reason);

        using var nested = Plan(new XElement(Ns + "StmtCond",
            new XElement(Ns + "Then", new XElement(Ns + "Statements", Statement(sql)))));
        Assert.Equal("plan-context", Assert.Single(SqlPlanMatcher.Match(sql, nested)!).Reason);
    }

    private static XElement Statement(string? text) => new(Ns + "StmtSimple", new XAttribute("StatementType", "SELECT"),
        text is null ? null : new XAttribute("StatementText", text));

    private static MemoryStream Plan(params XElement[] statements) => new(Encoding.UTF8.GetBytes(
        new XElement(Ns + "ShowPlanXML", new XElement(Ns + "BatchSequence", new XElement(Ns + "Batch",
            new XElement(Ns + "Statements", statements)))).ToString(SaveOptions.DisableFormatting)));
}

public class SqlPlanLinkApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task KeepsComparisonInputsOutOfTheResponseAndLogs(bool invalid)
    {
        const string sql = "SELECT 'synthetic_phase5c_marker'";
        const string xml = """
            <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
              <BatchSequence><Batch><Statements>
                <StmtSimple StatementType="SELECT" StatementText="SELECT 'synthetic_phase5c_marker'"/>
              </Statements></Batch></BatchSequence>
            </ShowPlanXML>
            """;
        var recorder = new RecordingLogger();
        using var host = factory.WithWebHostBuilder(builder =>
            builder.ConfigureLogging(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(recorder)));
        using var client = host.CreateClient();
        using var request = Multipart(sql, invalid ? xml[..^10] : xml);
        using var response = await client.PostAsync("/api/sql-plan-links", request);
        var body = await response.Content.ReadAsStringAsync();
        Assert.Equal(invalid ? HttpStatusCode.BadRequest : HttpStatusCode.OK, response.StatusCode);
        Assert.DoesNotContain("synthetic_phase5c_marker", body);
        Assert.DoesNotContain("ShowPlanXML", body);
        Assert.NotEmpty(recorder.Messages);
        Assert.DoesNotContain(recorder.Messages, message => message.Contains("synthetic_phase5c_marker"));
        if (!invalid)
        {
            var matches = await response.Content.ReadFromJsonAsync<SqlPlanMatch[]>();
            Assert.Equal(new SqlPlanMatch("sql-b1/s1", "automatic", "exact-text", "b1/s1"), Assert.Single(matches!));
        }
    }

    [Fact]
    public async Task RejectsOversizePlanAndInvalidSql()
    {
        using var client = factory.CreateClient();
        using var tooLarge = Multipart("SELECT 1", new string('x', ShowplanParser.MaxBytes + 1));
        using var invalid = Multipart("SELECT FROM", "<ignored/>");
        using var oversized = await client.PostAsync("/api/sql-plan-links", tooLarge);
        using var malformed = await client.PostAsync("/api/sql-plan-links", invalid);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, oversized.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
    }

    private static MultipartFormDataContent Multipart(string sql, string xml)
    {
        var request = new MultipartFormDataContent();
        request.Add(new StringContent(sql, Encoding.UTF8), "sql", "input.sql");
        request.Add(new StringContent(xml, Encoding.UTF8, "application/xml"), "plan", "execution.sqlplan");
        return request;
    }

    private sealed class RecordingLogger : ILoggerProvider, ILogger
    {
        public ConcurrentQueue<string> Messages { get; } = new();
        public ILogger CreateLogger(string categoryName) => this;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => Messages.Enqueue(formatter(state, exception) + exception);
    }
}
