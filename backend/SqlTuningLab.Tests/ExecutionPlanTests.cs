using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

public class ExecutionPlanTests
{
    private const string Namespace = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    internal static byte[] Fixture(string name) =>
        File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", "Showplan", name + ".sqlplan"));

    private static PlanAnalysis Parse(byte[] bytes)
    {
        using var stream = new MemoryStream(bytes);
        return ShowplanParser.Parse(stream);
    }

    private static string Wrap(string statements) =>
        $"<ShowPlanXML xmlns='{Namespace}'><BatchSequence><Batch><Statements>{statements}</Statements></Batch></BatchSequence></ShowPlanXML>";

    private static PlanOperator Op(string attributes, string content)
    {
        var xml = Wrap($"<StmtSimple><QueryPlan><RelOp {attributes}>{content}</RelOp></QueryPlan></StmtSimple>");
        return Assert.Single(Assert.Single(Parse(Encoding.UTF8.GetBytes(xml)).Statements).Operators);
    }

    [Fact]
    public void ReadsRuntimeFixtureAndPreservesStatementOwnership()
    {
        var plan = Parse(Fixture("runtime-2022"));
        Assert.Equal("present", plan.PlanInformation.RuntimeStatus);
        Assert.Equal(2, plan.Statements.Count);
        var first = plan.Statements[0];
        Assert.True(first.HasStatementText);
        Assert.Equal("SELECT", first.StatementType);
        Assert.Equal(0.25, first.EstimatedCost);
        var scan = Assert.Single(first.Operators);
        Assert.Equal("Table Scan", scan.Category);
        Assert.Equal(("20000", "2", "22000"), (scan.ActualRows, scan.ActualExecutions, scan.ActualRowsRead));
        Assert.Equal(10000, scan.ActualRowsPerExecution);
        Assert.Equal(100, scan.ActualToEstimatedRatio);
        Assert.True(scan.ReviewCardinality);

        var index = Assert.Single(first.MissingIndexes);
        Assert.Equal(("[SampleDb]", "[dbo]", "[SampleA]", 68.25), (index.Database, index.Schema, index.Table, index.EstimatedImpact));
        Assert.Equal(["[Kind]"], index.Equality);
        Assert.Equal(["[Stamp]"], index.Inequality);
        Assert.Equal(["[Label]"], index.Include);
        var second = plan.Statements[1];
        Assert.False(second.HasStatementText);
        Assert.Equal(new PlanWarning(0, "NoJoinPredicate") { PlanKey = "b1/s2/p1", OperatorKey = "b1/s2/p1/o1" },
            Assert.Single(second.Warnings));
        Assert.Equal(scan.NodeId, second.Operators[0].NodeId);
        Assert.All(second.Operators, op => Assert.Equal(second.Id, op.StatementId));
        Assert.NotEqual(scan.StatementId, second.Id);

        var parallel = second.Operators[1];
        Assert.Equal("Index Seek", parallel.Category);
        Assert.Equal(2, parallel.CounterCount);
        Assert.Equal(("20", "2"), (parallel.ActualRows, parallel.ActualExecutions));
        Assert.Null(parallel.ActualRowsRead); // One worker omitted this counter.
        Assert.Null(parallel.ActualToEstimatedRatio);
        Assert.Equal("Key Lookup", second.Operators[2].Category);
        Assert.Equal("0", second.Operators[2].ActualRows);
        Assert.Null(second.Operators[2].ActualRowsPerExecution);
    }

    [Fact]
    public void RecognizesOlderFixtureWithoutInferringAnEstimatedPlan()
    {
        var plan = Parse(Fixture("estimated-2012"));
        Assert.Equal("absent", plan.PlanInformation.RuntimeStatus);
        Assert.Equal("1.2", plan.PlanInformation.Version);
        var op = Assert.Single(Assert.Single(plan.Statements).Operators);
        Assert.Equal("Clustered Index Scan", op.Category);
        Assert.Null(op.ActualRows);
        Assert.Null(op.ActualExecutions);
        Assert.Null(op.ActualToEstimatedRatio);
    }

    [Fact]
    public void IsolatesNestedStatementsAndForeignSubtrees()
    {
        var xml = Wrap("<StmtCond><Then><Statements><StmtSimple><QueryPlan><RelOp NodeId='0'/></QueryPlan></StmtSimple></Statements></Then>" +
            $"<extension xmlns='urn:foreign'><QueryPlan xmlns='{Namespace}'><RelOp NodeId='9'/></QueryPlan></extension></StmtCond>");
        var result = Parse(Encoding.Unicode.GetPreamble().Concat(Encoding.Unicode.GetBytes(xml)).ToArray());
        Assert.Equal(2, result.Statements.Count);
        Assert.Empty(result.Statements[0].Operators);
        Assert.Equal(0, Assert.Single(result.Statements[1].Operators).NodeId);
    }

    [Fact]
    public void DoesNotInferPlanTypeFromVersionOrBuild()
    {
        var plan = Parse(Encoding.UTF8.GetBytes(Wrap("<StmtUseDb/>")));
        Assert.Equal("unknown", plan.PlanInformation.RuntimeStatus);
        Assert.Null(plan.PlanInformation.Version);
        Assert.Null(Assert.Single(plan.Statements).EstimatedCost);
    }

    [Fact]
    public void DistinguishesBatchesEvenWhenXmlIdsRepeat()
    {
        const string batch = "<Batch><Statements><StmtSimple StatementId='5'><QueryPlan><RelOp NodeId='0'/></QueryPlan></StmtSimple></Statements></Batch>";
        var xml = $"<ShowPlanXML xmlns='{Namespace}'><BatchSequence>{batch}{batch}</BatchSequence></ShowPlanXML>";
        var statements = Parse(Encoding.UTF8.GetBytes(xml)).Statements;
        Assert.Equal([1, 2], statements.Select(s => s.Batch));
        Assert.Equal([1, 2], statements.SelectMany(s => s.Operators).Select(op => op.StatementId));
        Assert.All(statements, s => Assert.Equal(5, s.XmlStatementId));
    }

    [Theory]
    [InlineData("false", 0, 10, 100, 10, false)]
    [InlineData("false", 0, 10, 10, 10, true)]
    [InlineData("false", 0, 10, 0, 2, true)]
    [InlineData("false", 0, 0, 100, 1, false)]
    [InlineData("true", 1, 10, 1000, 1, false)]
    public void FlagsOnlyComparableRows(string parallel, int thread, int estimate, int rows, int executions, bool review)
    {
        var op = Op($"EstimateRows='{estimate}' Parallel='{parallel}' EstimateRebinds='0' EstimateRewinds='0'",
            $"<RunTimeInformation><RunTimeCountersPerThread Thread='{thread}' ActualRows='{rows}' ActualExecutions='{executions}'/></RunTimeInformation>");
        Assert.Equal(review, op.ReviewCardinality);
        if (parallel == "true" || estimate == 0) Assert.Null(op.ActualToEstimatedRatio);
    }

    [Theory]
    [InlineData("Sort", "Sort")]
    [InlineData("Hash Match", "Inner Join")]
    [InlineData("Nested Loops", "Left Outer Join")]
    [InlineData("Merge Join", "Inner Join")]
    [InlineData("Index Scan", "Index Scan")]
    [InlineData("Clustered Index Seek", "Clustered Index Seek")]
    public void ClassifiesSupportedOperators(string physical, string logical)
    {
        var op = Op($"PhysicalOp='{physical}' LogicalOp='{logical}'", "");
        Assert.Equal(physical, op.Category);
        Assert.Equal(logical, op.LogicalOp);
    }

    [Fact]
    public void KeepsMissingRowsAndRealZeroDistinct()
    {
        var op = Op("EstimateRows='3' Parallel='0'", "<RunTimeInformation><RunTimeCountersPerThread Thread='0' ActualExecutions='0'/></RunTimeInformation>");
        Assert.Null(op.ActualRows);
        Assert.Equal("0", op.ActualExecutions);
        Assert.False(op.ReviewCardinality);
        var large = Op("", "<RunTimeInformation><RunTimeCountersPerThread Thread='0' ActualRows='18446744073709551615'/>" +
            "<RunTimeCountersPerThread Thread='1' ActualRows='1'/></RunTimeInformation>");
        Assert.Equal("18446744073709551616", large.ActualRows);
    }

    [Fact]
    public void ExtractsWarningKindWithoutExpressionPayload()
    {
        var xml = Wrap("<StmtSimple><QueryPlan><Warnings NoJoinPredicate='false'><PlanAffectingConvert Expression='private'/></Warnings></QueryPlan></StmtSimple>");
        var warnings = Assert.Single(Parse(Encoding.UTF8.GetBytes(xml)).Statements).Warnings;
        Assert.Equal(new PlanWarning(null, "PlanAffectingConvert") { PlanKey = "b1/s1/p1" }, Assert.Single(warnings));
    }

    [Theory]
    [InlineData("")]
    [InlineData("<broken")]
    [InlineData("<ShowPlanXML/>")]
    [InlineData("<ShowPlanXML xmlns='urn:other'/>")]
    [InlineData("<ShowPlanXML xmlns='http://schemas.microsoft.com/sqlserver/2004/07/showplan'><BatchSequence><Batch/></BatchSequence></ShowPlanXML>")]
    [InlineData("<?xml version='1.0' encoding='utf-16'?><ShowPlanXML/>")]
    [InlineData("<Other xmlns='http://schemas.microsoft.com/sqlserver/2004/07/showplan'/>")]
    public void RejectsInvalidDocuments(string xml) =>
        Assert.Throws<PlanFormatException>(() => Parse(Encoding.UTF8.GetBytes(xml)));

    [Theory]
    [InlineData("<!DOCTYPE ShowPlanXML>")]
    [InlineData("<!DOCTYPE ShowPlanXML [<!ENTITY marker SYSTEM 'urn:synthetic-test-only'>]>")]
    public void RejectsDoctypesBeforeEntityResolution(string declaration) =>
        Assert.Throws<PlanFormatException>(() => Parse(Encoding.UTF8.GetBytes(declaration + Wrap("<StmtSimple/>"))));

    [Fact]
    public void EnforcesStructureLimitsEvenInUnrecognizedContent()
    {
        var deep = string.Concat(Enumerable.Repeat("<x>", ShowplanParser.MaxDepth)) +
            string.Concat(Enumerable.Repeat("</x>", ShowplanParser.MaxDepth));
        var broad = string.Concat(Enumerable.Repeat("<x a='1'/>", ShowplanParser.MaxNodesAndAttributes / 2));
        foreach (var content in new[] { deep, broad })
            Assert.Throws<PlanFormatException>(() => Parse(Encoding.UTF8.GetBytes(Wrap(content))));
    }
}

public class ExecutionPlanApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private const string Endpoint = "/api/execution-plan/analyze";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task KeepsPrivatePlanContentOutOfResponsesAndLogs(bool malformed)
    {
        var logger = new RecordingLogger();
        using var host = factory.WithWebHostBuilder(builder =>
            builder.ConfigureLogging(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(logger)));
        using var client = host.CreateClient();
        var bytes = ExecutionPlanTests.Fixture("runtime-2022");
        if (malformed) bytes = bytes[..^16];
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = new MediaTypeHeaderValue("application/xml");
        using var response = await client.PostAsync(Endpoint, content);
        Assert.Equal(malformed ? HttpStatusCode.BadRequest : HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadAsStringAsync();
        foreach (var marker in new[] { "SELECT @synthetic_secret", "synthetic_private_value", "ParameterCompiledValue" })
        {
            Assert.DoesNotContain(marker, body);
            Assert.DoesNotContain(logger.Messages, msg => msg.Contains(marker));
        }
        Assert.DoesNotContain(logger.Messages, msg => msg.Contains("[SampleDb]"));
        Assert.NotEmpty(logger.Messages);
        if (!malformed)
        {
            using var json = JsonDocument.Parse(body);
            Assert.Equal("present", json.RootElement.GetProperty("planInformation").GetProperty("runtimeStatus").GetString());
        }
    }

    [Fact]
    public async Task EnforcesByteLimitWithAndWithoutContentLength()
    {
        using var client = factory.CreateClient();
        using var content = new ByteArrayContent(new byte[ShowplanParser.MaxBytes + 1]);
        content.Headers.ContentType = new MediaTypeHeaderValue("application/xml");
        using var response = await client.PostAsync(Endpoint, content);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        using var stream = new MemoryStream(new byte[ShowplanParser.MaxBytes + 1]);
        var context = await factory.Server.SendAsync(ctx =>
        {
            ctx.Request.Method = "POST";
            ctx.Request.Path = Endpoint;
            ctx.Request.ContentType = "application/xml";
            ctx.Request.Body = stream;
        });
        Assert.Equal(413, context.Response.StatusCode);
    }

    internal sealed class RecordingLogger : ILoggerProvider, ILogger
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
