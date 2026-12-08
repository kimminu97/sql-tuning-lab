using System.Text;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

public sealed class ExecutionPlanFinalGoldenTests
{
    private const string Namespace = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    [Theory]
    [InlineData("90071992547409919", "9007199254740992", false)]
    [InlineData("90071992547409920", "9007199254740992", true)]
    [InlineData("90071992547409921", "9007199254740992", true)]
    [InlineData("9007199254740991", "90071992547409920", true)]
    [InlineData("9007199254740992", "90071992547409920", true)]
    [InlineData("9007199254740993", "90071992547409920", false)]
    [InlineData("3", "3E-1", true)]
    [InlineData("1", "1E1", true)]
    public void KeepsPlan003ThresholdsDistinctWhenRatiosRoundTogether(string rows, string estimate, bool signal)
    {
        var statement = One(Plan(Relation(Counter(0, rows), estimate: estimate)));
        var op = Assert.Single(statement.Operators);
        Assert.Equal(rows, op.ActualRows);
        Assert.Null(op.CardinalityHoldReason);
        Assert.Equal(signal, op.ReviewCardinality);
        Assert.Equal(signal ? 1 : 0, statement.Diagnostics.Count(item => item.RuleId == "PLAN003"));
    }

    [Theory]
    [InlineData("5.42101086242752217E-19", false)]
    [InlineData("5.42101086242752218E-19", true)]
    [InlineData("5.42101086242752217E-21", true)]
    [InlineData("5.42101086242752218E-21", false)]
    public void DoesNotRoundAwayTinyEstimatedFractionsAtEitherThreshold(string estimate, bool signal)
    {
        const string executions = "18446744073709551615";
        var runtime = Counter(0, "1", scans: executions).Replace("ActualExecutions='1'",
            $"ActualExecutions='{executions}'", StringComparison.Ordinal);
        var statement = One(Plan(Relation(runtime, estimate: estimate)));
        var op = Assert.Single(statement.Operators);
        Assert.Equal(executions, op.ActualExecutions);
        Assert.Null(op.CardinalityHoldReason);
        Assert.Equal(signal, op.ReviewCardinality);
        Assert.Equal(signal ? 1 : 0, statement.Diagnostics.Count(item => item.RuleId == "PLAN003"));
    }

    [Theory]
    [InlineData("0", "0", null, null, null)]
    [InlineData("0", "4", null, null, "18446744073709551616")]
    [InlineData("0", "0", "0", "2", "18446744073709551616")]
    [InlineData("0", "0", "2", "2", null)]
    public void AggregatesOnlyDistinctWorkerRecords(string firstThread, string secondThread, string? firstBrick,
        string? secondBrick, string? expectedSum)
    {
        var runtime = Counter(int.Parse(firstThread), "18446744073709551615", brick: firstBrick) +
                      Counter(int.Parse(secondThread), "1", brick: secondBrick);
        var statement = One(Plan(Relation(runtime, parallel: "true")));
        var op = Assert.Single(statement.Operators);
        Assert.Equal(new[] { "18446744073709551615", "1" }, op.WorkerCounters.Select(record => record.ActualRows));
        Assert.Equal(expectedSum, op.ActualRows);
        Assert.Equal(expectedSum is null ? null : "2", op.ActualExecutions);
        Assert.Empty(statement.Diagnostics);
    }

    [Theory]
    [InlineData("2147483648", "2147483648")]
    [InlineData("4294967296", "4294967296")]
    [InlineData("9007199254740991", "9007199254740991")]
    [InlineData("9007199254740992", "9007199254740992")]
    [InlineData("9007199254740993", "9007199254740993")]
    [InlineData("18446744073709551615", "18446744073709551615")]
    [InlineData("18446744073709551616", null)]
    [InlineData("0", "0")]
    [InlineData("-1", null)]
    [InlineData("NaN", null)]
    [InlineData("INF", null)]
    [InlineData("3.25", null)]
    [InlineData(null, null)]
    public void KeepsActualScansSeparateFromExecutions(string? scans, string? expected)
    {
        var attribute = scans is null ? "" : $"ActualScans='{scans}'";
        var statement = One(Plan(Relation(Counter(0, "8", attributes: attribute))));
        var worker = Assert.Single(Assert.Single(statement.Operators).WorkerCounters);
        var json = System.Text.Json.JsonSerializer.SerializeToElement(worker);
        Assert.Equal(expected, json.TryGetProperty("ActualScans", out var value) ? value.GetString() : null);
        Assert.Equal("1", worker.ActualExecutions);
        Assert.Equal("1", worker.ActualEndOfScans);
    }

    [Theory]
    [InlineData("0", "scan-progress", null)]
    [InlineData(null, "missing-end-scans", null)]
    [InlineData("1", null, "500")]
    public void HoldsLookupAveragesUntilItsCounterHasCompletionEvidence(string? scans, string? hold, string? average)
    {
        var body = "<IndexScan Ordered='false' Lookup='true'><Object Table='[A]' Index='[I]'/></IndexScan>";
        var statement = One(Plan(Relation(Counter(0, "10", scans: scans, attributes: "ActualLogicalReads='500'"),
            physical: "Clustered Index Seek", logical: "Key Lookup", body: body)));
        var lookup = Assert.Single(statement.Diagnostics, item => item.RuleId == "PLAN005").Lookup!;
        Assert.Equal("500", lookup.LogicalReads);
        Assert.Equal(hold, lookup.HoldReason);
        Assert.Equal(average, lookup.LogicalReadsPerExecution);
    }

    [Fact]
    public void DoesNotPromoteCompletedChildOfExplicitlyIncompleteRoot()
    {
        var child = Relation(Counter(0, "400"), id: 1);
        var root = Relation(Counter(0, "0", scans: "0"), physical: "Filter", logical: "Filter",
            body: "<Filter StartupExpression='false'>" + child + "</Filter>");
        var statement = One(Plan(root));
        var op = Assert.Single(statement.Operators, value => value.NodeId == 1);
        Assert.Equal("400", op.ActualRows);
        Assert.Equal("plan-progress", op.CardinalityHoldReason);
        Assert.Null(op.ActualToEstimatedRatio);
        Assert.DoesNotContain(statement.Diagnostics, value => value.RuleId == "PLAN003");
    }

    [Fact]
    public void QueryTimeAloneCountsAsRecordedRuntime()
    {
        using var input = Bytes(Plan("<QueryTimeStats CpuTime='0' ElapsedTime='2'/>" + Relation("")));
        var plan = ShowplanParser.Parse(input);
        Assert.Equal("present", plan.PlanInformation.RuntimeStatus);
        Assert.Equal("0", Assert.Single(Assert.Single(plan.Statements).QueryPlans).TimeStats!.CpuTimeMs);
        Assert.Null(Assert.Single(Assert.Single(plan.Statements).Operators).ActualRows);
    }

    [Fact]
    public void KeepsServerInComparisonObjectIdentityWithoutReturningRawServer()
    {
        var evidence = new OperatorEvidencePool();
        string Access(string source)
        {
            var body = $"<IndexScan Ordered='true'><Object {source} Database='[Data]' Schema='[dbo]' Table='[T]' Index='[IDX]'/></IndexScan>";
            return Plan(Relation("", physical: "Index Seek", logical: "Index Seek", body: body));
        }

        using var a = Bytes(Access("Server='[SYNTHETIC_PLAN13B4_A]'"));
        using var b = Bytes(Access("Server='[SYNTHETIC_PLAN13B4_B]'"));
        using var c = Bytes(Access(""));
        var before = PlanComparisonInput.Read(a, evidence: evidence);
        var after = PlanComparisonInput.Read(b, evidence: evidence);
        var local = PlanComparisonInput.Read(c, evidence: evidence);
        var compared = before.CompareWith(after);
        var first = Assert.Single(Assert.Single(compared.BeforePlanSummary.Statements).Operators);
        var second = Assert.Single(Assert.Single(compared.AfterPlanSummary.Statements).Operators);
        var third = Assert.Single(Assert.Single(before.CompareWith(local).AfterPlanSummary.Statements).Operators);
        Assert.NotNull(first.ComparisonEvidence!.Object);
        Assert.NotEqual(first.ComparisonEvidence.Object, second.ComparisonEvidence!.Object);
        Assert.NotEqual(first.ComparisonEvidence.Object, third.ComparisonEvidence!.Object);
        Assert.DoesNotContain("SYNTHETIC_PLAN13B4_", System.Text.Json.JsonSerializer.Serialize(compared));
    }

    [Fact]
    public void SeparatesRawWarningOwnersEvenWithSameNodeIdInOneStatement()
    {
        const string convert = "<PlanAffectingConvert ConvertIssue='Seek Plan' Expression='synthetic'/>";
        const string spill = "<SpillToTempDb SpillLevel='1'/><SortSpillDetails WritesToTempDb='5'/>";
        var first = "<QueryPlan><Warnings>" + convert + "</Warnings>" + Relation("", warnings: spill) + "</QueryPlan>";
        var second = "<QueryPlan>" + Relation("", warnings: convert) + "</QueryPlan>";
        using var xml = Bytes($"<ShowPlanXML xmlns='{Namespace}'><BatchSequence><Batch><Statements><StmtCursor><CursorPlan>" +
            "<Operation OperationType='PopulateQuery'>" + first + "</Operation><Operation OperationType='FetchQuery'>" +
            second + "</Operation></CursorPlan></StmtCursor></Statements></Batch></BatchSequence></ShowPlanXML>");
        var statement = Assert.Single(ShowplanParser.Parse(xml).Statements);
        Assert.Equal(new[] { "b1/s1/p1", "b1/s1/p1", "b1/s1/p1", "b1/s1/p2" }, statement.Warnings.Select(w =>
            System.Text.Json.JsonSerializer.SerializeToElement(w).TryGetProperty("PlanKey", out var field) ? field.GetString() : null));
        Assert.Equal(new[] { null, "b1/s1/p1/o1", "b1/s1/p1/o1", "b1/s1/p2/o1" }, statement.Warnings.Select(w =>
            System.Text.Json.JsonSerializer.SerializeToElement(w).TryGetProperty("OperatorKey", out var field) ? field.GetString() : null));
        Assert.Single(statement.Diagnostics, item => item.RuleId == "PLAN002");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ReadsSchemaCheckedCursorFixtureWithIndependentScopeExpectations(bool utf16)
    {
        var file = Path.Combine(AppContext.BaseDirectory, "Fixtures", "Showplan", "final-scope-2022.sqlplan");
        var bytes = File.ReadAllBytes(file);
        if (utf16)
            bytes = Encoding.Unicode.GetPreamble().Concat(
                Encoding.Unicode.GetBytes(Encoding.UTF8.GetString(bytes).Replace("encoding=\"utf-8\"", "encoding=\"utf-16\""))).ToArray();
        using var stream = new MemoryStream(bytes);
        var plan = ShowplanParser.Parse(stream);
        Assert.Equal(("1.571", "16.0.1000.6", "present"),
            (plan.PlanInformation.Version, plan.PlanInformation.Build, plan.PlanInformation.RuntimeStatus));
        Assert.Equal(new[] { "b1/s1", "b2/s1" }, plan.Statements.Select(item => item.StatementKey));
        Assert.Equal(new[] { 3, 3 }, plan.Statements.Select(item => item.XmlStatementId!.Value));
        var cursor = plan.Statements[0];
        Assert.Equal(new[] { "PopulateQuery", "FetchQuery" }, cursor.QueryPlans.Select(item => item.OperationType));
        Assert.Equal(new[] { 0, 0, 1, 2 }, cursor.Operators.Select(item => item.NodeId!.Value));
        var read = cursor.Operators[0];
        var hash = cursor.Operators[1];
        Assert.Equal("b1/s1/p1/o1", read.OperatorKey);
        Assert.Equal("b1/s1/p2/o1", hash.OperatorKey);
        Assert.Equal(new[] { 0, 4 }, hash.WorkerCounters.Select(worker => worker.Thread!.Value));
        Assert.Equal(("1000", "1", "0", null),
            (hash.ActualRows, hash.ActualExecutions, hash.ActualEndOfScans, hash.ActualRowsRead));
        Assert.Equal(("0", "Batch"), (hash.WorkerCounters[0].ActualRows, hash.WorkerCounters[1].ExecutionMode));
        var diagnostics = cursor.Diagnostics;
        Assert.Equal(new[]
        {
            "PLAN001:xml-warning:p1", "PLAN002:xml-warning:p2", "PLAN003:runtime-cardinality:p1",
            "PLAN004:memory-grant:p1", "PLAN004:memory-grant:p2", "PLAN004:xml-warning:p1",
            "PLAN005:lookup-operator:p1", "PLAN006:statistics-usage:p1", "PLAN006:xml-warning:p2",
        }, diagnostics.Select(item => $"{item.RuleId}:{item.EvidenceType}:{item.PlanKey!.Split('/')[2]}").Order(StringComparer.Ordinal));
        var spill = Assert.Single(diagnostics, item => item.RuleId == "PLAN002");
        Assert.Equal(hash.OperatorKey, spill.OperatorKey);
        Assert.Equal(new[] { "SpillToTempDb", "HashSpillDetails" }, spill.SpillRecords!.Select(record => record.Kind));
        Assert.Equal("9007199254740993", spill.SpillRecords![1].Counters["WritesToTempDb"]);
        var memory = Assert.Single(diagnostics, item => item.EvidenceType == "memory-grant" && item.PlanKey == read.PlanKey).MemoryGrant!;
        Assert.Equal(("150", "50", "-1024", "2"), (memory.UsagePercent, memory.GrantedPercentOfRequest,
            memory.GrantedMinusUsedKb, memory.RecordedMetrics["GrantWaitTime"]));
        var lookup = Assert.Single(diagnostics, item => item.RuleId == "PLAN005").Lookup!;
        Assert.Equal(("100", "500", "5"), (lookup.Executions, lookup.LogicalReads, lookup.LogicalReadsPerExecution));
        var statistics = Assert.Single(diagnostics, item => item.EvidenceType == "statistics-usage").Statistics!.Records;
        Assert.Equal(new[] { new PlanStatisticsRecord("0", 0, "2025-01-02T03:04:05"),
            new PlanStatisticsRecord("4", 100, "2025-01-03T00:00:00-05:00") }, statistics);
        var index = Assert.Single(cursor.MissingIndexes);
        Assert.Equal(32.5, index.EstimatedImpact);
        Assert.Equal(new[] { "[K]", "[J]", "[V]" }, index.Equality.Concat(index.Inequality).Concat(index.Include));
        Assert.Empty(plan.Statements[1].Warnings);
    }

    private static PlanStatement One(string xml)
    {
        using var input = Bytes(xml);
        return Assert.Single(ShowplanParser.Parse(input).Statements);
    }

    private static MemoryStream Bytes(string xml) => new(Encoding.UTF8.GetBytes(xml));

    private static string Plan(string content) => $"<ShowPlanXML xmlns='{Namespace}'><BatchSequence><Batch><Statements>" +
        $"<StmtSimple StatementText='SELECT 1'><QueryPlan>{content}</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>";

    private static string Relation(string counters, string estimate = "10", string parallel = "false", int id = 0,
        string physical = "Table Scan", string logical = "Table Scan", string body = "<TableScan Ordered='false'/>",
        string warnings = "") =>
        $"<RelOp NodeId='{id}' PhysicalOp='{physical}' LogicalOp='{logical}' Parallel='{parallel}' EstimateRows='{estimate}' " +
        "EstimateRebinds='0' EstimateRewinds='0'><OutputList/>" +
        (warnings.Length == 0 ? "" : $"<Warnings>{warnings}</Warnings>") +
        (counters.Length == 0 ? "" : $"<RunTimeInformation>{counters}</RunTimeInformation>") + body + "</RelOp>";

    private static string Counter(int thread, string rows, string? scans = "1", string? brick = null, string attributes = "") =>
        $"<RunTimeCountersPerThread Thread='{thread}' ActualRows='{rows}' ActualExecutions='1' ActualExecutionMode='Row' " +
        (scans is null ? "" : $"ActualEndOfScans='{scans}' ") + (brick is null ? "" : $"BrickId='{brick}' ") + attributes + "/>";
}
