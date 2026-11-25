using System.Text.Json;
using System.Xml.Linq;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class AdvancedPlanDiagnosticTests
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    private static XDocument Fixture(string side = "before") => XDocument.Load(Path.Combine(AppContext.BaseDirectory,
        "Fixtures", "Showplan", $"advanced-{side}-2022.sqlplan"));

    private static PlanAnalysis Read(XDocument xml)
    {
        using var stream = new MemoryStream();
        xml.Save(stream);
        return ShowplanParser.Parse(stream);
    }

    private static PlanDiagnostic One(PlanAnalysis data, string type, int statement = 0) =>
        Assert.Single(data.Statements[statement].Diagnostics, d => d.EvidenceType == type);

    [Theory]
    [InlineData("before", 3, 2, 2, 2, "32768", "8192", "25", "2")]
    [InlineData("after", 2, 1, 1, 1, "16384", "4096", "25", "0")]
    public void IndependentFixtureTotalsAndValues(string side, int memory, int lookups, int statistics, int usedStats,
        string granted, string used, string usage, string wait)
    {
        var data = Read(Fixture(side));
        var all = data.Statements.SelectMany(s => s.Diagnostics).ToList();
        Assert.Equal(memory, all.Count(d => d.RuleId == "PLAN004"));
        Assert.Equal(lookups, all.Count(d => d.RuleId == "PLAN005"));
        Assert.Equal(statistics, all.Count(d => d.RuleId == "PLAN006"));
        var grant = One(data, "memory-grant");
        Assert.Equal("query-plan", grant.EvidenceScope);
        Assert.Equal("info", grant.Severity);
        Assert.Equal("b1/s1/p1", grant.PlanKey);
        Assert.Null(grant.OperatorKey);
        Assert.Equal(granted, grant.MemoryGrant!.RecordedMetrics["GrantedMemory"]);
        Assert.Equal(used, grant.MemoryGrant.RecordedMetrics["MaxUsedMemory"]);
        Assert.Equal(wait, grant.MemoryGrant.RecordedMetrics["GrantWaitTime"]);
        Assert.Equal(usage, grant.MemoryGrant.UsagePercent);
        Assert.Equal("50", grant.MemoryGrant.GrantedPercentOfRequest);
        Assert.Equal(usedStats, One(data, "statistics-usage").Statistics!.Records.Count);
        Assert.Equal("runtime-unconfirmed", One(data, "memory-grant", 1).MemoryGrant!.HoldReason);
        Assert.All(all, item => Assert.False(item.IsPerformanceMeasured));
        Assert.Equal(data.Statements[1].Operators[0].NodeId,
            data.Statements[0].Operators.First(op => op.NodeId == 1).NodeId);
        Assert.DoesNotContain(data.Statements[1].Diagnostics, d => d.RuleId == "PLAN005");
    }

    [Theory]
    [InlineData("16", "16", "0", "0", "16", "100", null)]
    [InlineData("32", "16", "32", "200", "-16", "50", null)]
    [InlineData("32", "0", "0", null, null, "0", "zero-denominator")]
    [InlineData("0", "16", "4", "25", "12", null, "zero-denominator")]
    [InlineData("32", "16", null, null, null, "50", "missing-values")]
    [InlineData("32", "-1", "4", null, null, null, "missing-values")]
    [InlineData("16", "18446744073709551616", "2", null, null, null, "missing-values")]
    [InlineData("18446744073709551615", "18446744073709551615", "2", "0", "18446744073709551613", "100", null)]
    public void ExpectsIndependentGrantArithmetic(string? requested, string? granted, string? used, string? expectedUsage,
        string? expectedDifference, string? expectedGrant, string? hold)
    {
        var input = Fixture();
        var element = input.Descendants(Ns + "MemoryGrantInfo").First();
        element.SetAttributeValue("RequestedMemory", requested);
        element.SetAttributeValue("GrantedMemory", granted);
        element.SetAttributeValue("MaxUsedMemory", used);
        var item = One(Read(input), "memory-grant").MemoryGrant!;
        Assert.True(item.CompletedRuntimeEvidence);
        Assert.Equal(expectedUsage, item.UsagePercent);
        Assert.Equal(expectedDifference, item.GrantedMinusUsedKb);
        Assert.Equal(expectedGrant, item.GrantedPercentOfRequest);
        Assert.Equal(hold, item.HoldReason);
        if (granted == "18446744073709551615") Assert.Equal(granted, item.RecordedMetrics["GrantedMemory"]);
    }

    [Theory]
    [InlineData("ElapsedTime")]
    [InlineData("ActualEndOfScans")]
    public void IncompleteCaptureHoldsMemoryArithmetic(string field)
    {
        var input = Fixture();
        if (field == "ElapsedTime") input.Descendants(Ns + "QueryTimeStats").First().SetAttributeValue(field, null);
        else input.Descendants(Ns + "RunTimeCountersPerThread").First().SetAttributeValue(field, "0");
        var item = One(Read(input), "memory-grant").MemoryGrant!;
        Assert.False(item.CompletedRuntimeEvidence);
        Assert.Equal("runtime-unconfirmed", item.HoldReason);
        Assert.Equal("8192", item.RecordedMetrics["MaxUsedMemory"]);
        Assert.Null(item.UsagePercent);
    }

    [Theory]
    [InlineData("Excessive Grant", "excessive-grant")]
    [InlineData("Used More Than Granted", "used-more-than-granted")]
    [InlineData("Grant Increase", "grant-increase")]
    [InlineData("SYNTHETIC_PRIVATE_PLAN10B", null)]
    public void DistinguishesXmlMemoryWarningFromRecordedRatio(string inputKind, string? expectedKind)
    {
        var input = Fixture();
        input.Descendants(Ns + "MemoryGrantWarning").First().SetAttributeValue("GrantWarningKind", inputKind);
        var result = Read(input);
        var warnings = result.Statements[0].Diagnostics;
        var warning = Assert.Single(warnings, item => item.RuleId == "PLAN004" && item.EvidenceType == "xml-warning");
        Assert.Equal("warning", warning.Severity);
        Assert.Equal(expectedKind, warning.MemoryGrant!.WarningKind);
        Assert.Equal(expectedKind is null ? "unsupported-format" : "recorded", warning.EvidenceStatus);
        Assert.Null(warning.MemoryGrant.UsagePercent);
        Assert.Contains(warnings, item => item.RuleId == "PLAN002");
    }

    [Theory]
    [InlineData("Yes: Percentile Adjusting", "percentile-adjusting")]
    [InlineData("No: Accurate Grant", "accurate-grant")]
    [InlineData("No: Feedback Disabled", "feedback-disabled")]
    [InlineData("SYNTHETIC_PRIVATE_PLAN10B", "unsupported-format")]
    [InlineData(null, null)]
    public void FeedbackIsAnAllowlistedState(string? xmlValue, string? expected)
    {
        var input = Fixture();
        input.Descendants(Ns + "MemoryGrantInfo").First().SetAttributeValue("IsMemoryGrantFeedbackAdjusted", xmlValue);
        var data = Read(input);
        Assert.Equal(expected, One(data, "memory-grant").MemoryGrant!.FeedbackStatus);
        Assert.DoesNotContain("SYNTHETIC_PRIVATE_PLAN10B", JsonSerializer.Serialize(data));
        Assert.DoesNotContain("933717", JsonSerializer.Serialize(data));
    }

    [Fact]
    public void LookupCumulativeReadCountsAreNotScaledByNumberOfExecutions()
    {
        var data = Read(Fixture());
        var lookups = data.Statements[0].Diagnostics.Where(d => d.RuleId == "PLAN005").ToArray();
        var key = Assert.Single(lookups, item => item.Lookup?.Kind == "Key Lookup");
        Assert.Equal("relop", key.EvidenceScope);
        Assert.Equal("b1/s1/p1/o2", key.OperatorKey);
        Assert.Equal("b1/s1/p1/o1", key.Lookup!.ParentNestedLoopsKey);
        Assert.Equal("20", key.Lookup.Executions);
        Assert.Equal("15", key.Lookup.Rows);
        Assert.Equal("100", key.Lookup.LogicalReads);
        Assert.Equal("5", key.Lookup.LogicalReadsPerExecution);
        Assert.Equal("0.75", key.Lookup.RowsPerExecution);
        var rid = Assert.Single(lookups, item => item.Lookup?.Kind == "RID Lookup").Lookup!;
        Assert.Equal("0", rid.Executions);
        Assert.Equal("0", rid.LogicalReads);
        Assert.Equal("zero-executions", rid.HoldReason);
        Assert.Null(rid.RowsPerExecution);
    }

    [Theory]
    [InlineData("Clustered Index Seek", "Clustered Index Seek", "1", true)]
    [InlineData("Clustered Index Seek", "Clustered Index Seek", null, false)]
    [InlineData("Index Seek", "Index Seek", "true", false)]
    [InlineData("Key Lookup", "RID Lookup", "true", false)]
    public void UsesLookupEvidenceAndAvoidsConflictingOrGenericSeeks(string physical, string logical, string? flag, bool expected)
    {
        var input = Fixture();
        var node = input.Descendants(Ns + "RelOp").First(op => (string?)op.Attribute("NodeId") == "1");
        node.SetAttributeValue("PhysicalOp", physical);
        node.SetAttributeValue("LogicalOp", logical);
        node.Element(Ns + "IndexScan")!.SetAttributeValue("Lookup", flag);
        Assert.Equal(expected, Read(input).Statements[0].Diagnostics.Any(d => d.OperatorKey == "b1/s1/p1/o2" && d.Lookup is not null));
    }

    [Theory]
    [InlineData("parallel", "worker-scope")]
    [InlineData("duplicate", "worker-scope")]
    [InlineData("missing-io", "missing-values")]
    [InlineData("missing-executions", "missing-values")]
    [InlineData("estimated", "runtime-absent")]
    public void HoldsLookupAveragesWhenWorkerScopeOrValuesAreUnconfirmed(string mode, string reason)
    {
        var input = Fixture();
        var node = input.Descendants(Ns + "RelOp").First(op => (string?)op.Attribute("LogicalOp") == "Key Lookup");
        var counters = node.Element(Ns + "RunTimeInformation")!;
        var worker = counters.Elements().Single();
        switch (mode)
        {
            case "parallel": node.SetAttributeValue("Parallel", "true"); break;
            case "duplicate": counters.Add(new XElement(worker)); break;
            case "missing-io": worker.SetAttributeValue("ActualLogicalReads", null); break;
            case "missing-executions": worker.SetAttributeValue("ActualExecutions", null); break;
            case "estimated": counters.Remove(); break;
        }
        var data = Read(input);
        var item = data.Statements[0].Diagnostics.Single(d => d.Lookup?.Kind == "Key Lookup").Lookup!;
        Assert.Equal(reason, item.HoldReason);
        Assert.Null(item.LogicalReadsPerExecution);
        if (mode is "parallel" or "duplicate")
        {
            Assert.Null(item.Executions);
            Assert.Equal("100", data.Statements[0].Operators.Single(op => op.NodeId == 1).WorkerCounters[0].ActualLogicalReads);
        }
    }

    [Fact]
    public void StatisticsRecordAndExplicitWarningAreSeparateAndDoNotIdentifyDatabaseObjects()
    {
        var data = Read(Fixture());
        var info = One(data, "statistics-usage");
        Assert.Equal("info", info.Severity);
        var entries = info.Statistics!.Records;
        Assert.Equal(new("0", 100, "2025-01-02T03:04:05"), entries[0]);
        Assert.Equal(new("20000", 0.25, "2024-02-29T12:20:30.100Z"), entries[1]);
        var warning = data.Statements[0].Diagnostics.Single(d => d.RuleId == "PLAN006" && d.EvidenceType == "xml-warning");
        Assert.Equal("ColumnsWithNoStatistics", warning.Statistics!.WarningKind);
        Assert.Equal(1, warning.Statistics.ColumnCount);
        Assert.Contains(data.Statements[0].Diagnostics, d => d.RuleId == "PLAN003");
        Assert.DoesNotContain("SYNTHETIC_PRIVATE_PLAN10B", JsonSerializer.Serialize(data));
    }

    [Theory]
    [InlineData("n/a", "NaN", "not-a-date")]
    [InlineData(null, "100.01", "2025-02-30T01:02:03")]
    [InlineData("-1", null, null)]
    public void InvalidOrOmittedStatsValuesStayMissing(string? changes, string? sample, string? date)
    {
        var input = Fixture();
        var element = input.Descendants(Ns + "StatisticsInfo").First();
        element.SetAttributeValue("ModificationCount", changes);
        element.SetAttributeValue("SamplingPercent", sample);
        element.SetAttributeValue("LastUpdate", date);
        Assert.Equal(new(null, null, null), One(Read(input), "statistics-usage").Statistics!.Records[0]);
    }

    [Fact]
    public void IgnoresUnrecognizedAndNestedStatsElementsAndKeepsWarningsIndependent()
    {
        var input = Fixture();
        var stats = input.Descendants(Ns + "OptimizerStatsUsage").First();
        stats.Name = Ns + "UnrecognizedStats";
        var data = Read(input);
        Assert.DoesNotContain(data.Statements[0].Diagnostics, d => d.EvidenceType == "statistics-usage");
        Assert.Contains(data.Statements[0].Diagnostics, d => d.RuleId == "PLAN006" && d.EvidenceType == "xml-warning");
    }

    [Fact]
    public void MultipleQueryPlansInOneStatementUseTheirOwnRuntimeOnly()
    {
        var input = Fixture();
        var plans = input.Descendants(Ns + "QueryPlan").Select(element => new XElement(element)).ToArray();
        var blocks = input.Descendants(Ns + "Statements").Single();
        blocks.ReplaceNodes(new XElement(Ns + "StmtCursor", new XElement(Ns + "CursorPlan",
            plans.Select((plan, i) => new XElement(Ns + "Operation", new XAttribute("OperationType", i), plan)))));
        var result = Read(input);
        var diagnostics = Assert.Single(result.Statements).Diagnostics.Where(d => d.EvidenceType == "memory-grant").ToArray();
        Assert.Collection(diagnostics,
            first =>
            {
                Assert.Equal("b1/s1/p1", first.PlanKey);
                Assert.Equal("25", first.MemoryGrant!.UsagePercent);
            },
            second =>
            {
                Assert.Equal("b1/s1/p2", second.PlanKey);
                var record = Assert.IsType<PlanMemoryEvidence>(second.MemoryGrant);
                Assert.Equal("runtime-unconfirmed", record.HoldReason);
                Assert.Null(record.UsagePercent);
            });
    }
}
