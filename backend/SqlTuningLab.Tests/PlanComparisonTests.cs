using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

public class PlanComparisonTests
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    [Fact]
    public void MatchesUniqueTextAcrossDifferentBatchAndStatementOrders()
    {
        using var before = new MemoryStream(ExecutionPlanTests.Fixture("comparison-before"));
        using var after = new MemoryStream(ExecutionPlanTests.Fixture("comparison-after"));
        var comparison = PlanComparisonInput.Read(before).CompareWith(PlanComparisonInput.Read(after));

        Assert.Equal(2, comparison.BeforePlanSummary.Batches.Count);
        Assert.Single(comparison.AfterPlanSummary.Batches);
        Assert.Equal(new PlanStatementMatch("b1/s1", "b1/s2", "automatic", "exact-text"), comparison.StatementMatches[0]);
        Assert.Equal(new PlanStatementMatch("b2/s1", null, "unlinked", "no-before-text"), comparison.StatementMatches[1]);

        var left = comparison.BeforePlanSummary.Statements[0];
        var right = comparison.AfterPlanSummary.Statements[1];
        Assert.Equal(("Sort", "Table Scan"), (left.Operators[0].PhysicalOp, left.Operators[1].PhysicalOp));
        Assert.Equal("Index Seek", Assert.Single(right.Operators).PhysicalOp);
        Assert.Equal(0, left.Operators[0].NodeId);
        Assert.Equal(0, right.Operators[0].NodeId);
        Assert.Equal(0.55, left.EstimatedCost);
        Assert.Equal(0.24, right.EstimatedCost);
        Assert.Single(left.MissingIndexes);
        Assert.Empty(right.MissingIndexes);
        Assert.Equal("PlanAffectingConvert", Assert.Single(left.Warnings).Kind);
        Assert.Empty(right.Warnings);
        Assert.Equal(new PlanQueryTime("7", "12"), Assert.Single(left.QueryPlans).TimeStats);
        Assert.Equal(new PlanQueryTime("4", "7"), Assert.Single(right.QueryPlans).TimeStats);
        var counter = Assert.Single(right.Operators[0].WorkerCounters);
        Assert.Equal(("Row", "1", "3", "10", "22", "1"),
            (counter.ExecutionMode, counter.CpuTimeMs, counter.ElapsedTimeMs, counter.ActualRows, counter.ActualRowsRead, counter.ActualEndOfScans));
        Assert.Equal("0", comparison.BeforePlanSummary.Statements[1].Operators[0].ActualRows);
    }

    [Theory]
    [InlineData("SELECT 1", "SELECT  1", "unlinked", "different-text")]
    [InlineData("SELECT 1", "select 1", "unlinked", "different-text")]
    [InlineData("SELECT '🚀  a'", "SELECT '🚀 a'", "unlinked", "different-text")]
    [InlineData("SELECT 1", null, "unlinked", "no-after-text")]
    [InlineData(null, "SELECT 1", "unlinked", "no-before-text")]
    [InlineData("SELECT 'A&B'\r\nFROM dbo.Sample", "SELECT 'A&B'\r\nFROM dbo.Sample", "automatic", "exact-text")]
    public void ComparesDecodedTextWithoutNormalizing(string? left, string? right, string status, string reason)
    {
        var comparison = Read(left).CompareWith(Read(right));
        var match = Assert.Single(comparison.StatementMatches);
        Assert.Equal((status, reason), (match.Status, match.Reason));
        Assert.Equal(status == "automatic" ? "b1/s1" : null, match.AfterStatementKey);
        Assert.Empty(comparison.BeforePlanSummary.Statements[0].Operators);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void WithholdsMatchesWhenEitherInputHasDuplicates(bool beforeDuplicates)
    {
        var single = Read("SELECT 1", "SELECT 2");
        var duplicates = Read("SELECT 1", "SELECT 1", "SELECT 2");
        var comparison = beforeDuplicates ? duplicates.CompareWith(single) : single.CompareWith(duplicates);
        var ambiguous = comparison.StatementMatches.Take(beforeDuplicates ? 2 : 1);
        Assert.All(ambiguous, match => Assert.Equal(("uncertain", "duplicate-text", null),
            (match.Status, match.Reason, match.AfterStatementKey)));
        Assert.Equal("automatic", comparison.StatementMatches[^1].Status);
    }

    [Fact]
    public void PreservesSeveralPlansWithinOneStatementAndKeepsIdentifiersFileLocal()
    {
        using var before = new MemoryStream(ExecutionPlanTests.Fixture("tree-2022"));
        using var after = new MemoryStream(ExecutionPlanTests.Fixture("tree-2022"));
        var comparison = PlanComparisonInput.Read(before).CompareWith(PlanComparisonInput.Read(after));
        Assert.Equal(2, comparison.BeforePlanSummary.Statements[0].QueryPlans.Count);
        Assert.Equal(2, comparison.AfterPlanSummary.Statements[0].QueryPlans.Count);
        Assert.Equal(comparison.BeforePlanSummary.Statements[0].Operators[0].OperatorKey,
            comparison.AfterPlanSummary.Statements[0].Operators[0].OperatorKey);
        Assert.All(comparison.StatementMatches, match => Assert.Null(match.AfterStatementKey));
    }

    private static PlanComparisonInput Read(params string?[] texts)
    {
        var statements = texts.Select(text => new XElement(Ns + "StmtSimple",
            text is null ? null : new XAttribute("StatementText", text)));
        var xml = new XElement(Ns + "ShowPlanXML", new XElement(Ns + "BatchSequence",
            new XElement(Ns + "Batch", new XElement(Ns + "Statements", statements)))).ToString();
        using var bytes = new MemoryStream(Encoding.UTF8.GetBytes(xml));
        return PlanComparisonInput.Read(bytes);
    }
}

public class PlanComparisonApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private const string Endpoint = "/api/execution-plan/compare";

    [Fact]
    public async Task ReturnsBothPlansButNoRawTextOrWarningExpression()
    {
        var logger = new RecordingLogger();
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureLogging(logging =>
            logging.SetMinimumLevel(LogLevel.Trace).AddProvider(logger)));
        using var client = host.CreateClient();
        using var input = Body(ExecutionPlanTests.Fixture("comparison-before"), ExecutionPlanTests.Fixture("comparison-after"));
        using var response = await client.PostAsync(Endpoint, input);
        response.EnsureSuccessStatusCode();
        var json = await response.Content.ReadAsStringAsync();
        using var parsed = JsonDocument.Parse(json);
        var root = parsed.RootElement;
        Assert.Equal("b1/s2", root.GetProperty("statementMatches")[0].GetProperty("afterStatementKey").GetString());
        Assert.Equal("12", root.GetProperty("beforePlanSummary").GetProperty("statements")[0]
            .GetProperty("queryPlans")[0].GetProperty("timeStats").GetProperty("elapsedTimeMs").GetString());
        Assert.NotEmpty(logger.Messages);
        foreach (var marker in new[] { "SELECT Id FROM dbo.Sample", "SYNTHETIC_EXPRESSION_MARKER", "<ShowPlanXML" })
        {
            Assert.DoesNotContain(marker, json);
            Assert.DoesNotContain(logger.Messages, message => message.Contains(marker, StringComparison.Ordinal));
        }
    }

    [Theory]
    [InlineData(null, true, "before")]
    [InlineData(null, false, "after")]
    [InlineData("<invalid", false, "after")]
    [InlineData("<ShowPlanXML xmlns='urn:wrong'/>", true, "before")]
    [InlineData("<!DOCTYPE ShowPlanXML><ShowPlanXML/>", false, "after")]
    public async Task ReportsTheInvalidOrMissingSideWithoutPartialComparison(string? badXml, bool before, string side)
    {
        var valid = ExecutionPlanTests.Fixture("comparison-before");
        var bad = badXml is null ? null : Encoding.UTF8.GetBytes(badXml);
        using var client = factory.CreateClient();
        using var request = Body(before ? bad : valid, before ? valid : bad);
        using var response = await client.PostAsync(Endpoint, request);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var details = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(side, details.RootElement.GetProperty("side").GetString());
        Assert.False(details.RootElement.TryGetProperty("beforePlanSummary", out _));
    }

    [Fact]
    public async Task DistinguishesIndividualFromTotalBodyLimits()
    {
        using var client = factory.CreateClient();
        using var individual = Body(ExecutionPlanTests.Fixture("comparison-before"), new byte[ShowplanParser.MaxBytes + 1]);
        using var individualResponse = await client.PostAsync(Endpoint, individual);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, individualResponse.StatusCode);
        using var individualError = JsonDocument.Parse(await individualResponse.Content.ReadAsStringAsync());
        Assert.Equal("after", individualError.RootElement.GetProperty("side").GetString());

        using var total = Body(new byte[ShowplanParser.MaxBytes + 65536], new byte[ShowplanParser.MaxBytes]);
        using var totalResponse = await client.PostAsync(Endpoint, total);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, totalResponse.StatusCode);
        using var totalError = JsonDocument.Parse(await totalResponse.Content.ReadAsStringAsync());
        Assert.Equal(JsonValueKind.Null, totalError.RootElement.GetProperty("side").ValueKind);
    }

    [Fact]
    public async Task CapsTheStreamEvenWhenContentLengthIsUnavailable()
    {
        using var client = factory.CreateClient();
        using var valid = Body(ExecutionPlanTests.Fixture("comparison-before"), ExecutionPlanTests.Fixture("comparison-after"));
        var pair = await valid.ReadAsByteArrayAsync();
        using var streaming = new StreamingPair(pair);
        streaming.Headers.ContentType = valid.Headers.ContentType;
        using var response = await client.PostAsync(Endpoint, streaming);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
    }

    private static MultipartFormDataContent Body(byte[]? before, byte[]? after)
    {
        var body = new MultipartFormDataContent();
        if (before is not null) body.Add(new ByteArrayContent(before), "before", "before.sqlplan");
        if (after is not null) body.Add(new ByteArrayContent(after), "after", "after.sqlplan");
        return body;
    }

    private sealed class StreamingPair(byte[] pair) : HttpContent
    {
        protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context)
        {
            await stream.WriteAsync(pair);
            var chunk = Encoding.ASCII.GetBytes(new string(' ', 64 * 1024));
            for (var i = 0; i < 322; i++) await stream.WriteAsync(chunk);
        }

        protected override bool TryComputeLength(out long length) { length = 0; return false; }
    }

    private sealed class RecordingLogger : ILoggerProvider, ILogger
    {
        public ConcurrentQueue<string> Messages { get; } = new();
        public ILogger CreateLogger(string categoryName) => this;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? error,
            Func<TState, Exception?, string> formatter) => Messages.Enqueue(formatter(state, error) + error);
    }
}
