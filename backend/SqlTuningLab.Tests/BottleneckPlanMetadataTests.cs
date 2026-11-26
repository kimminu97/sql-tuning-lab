using System.Text.Json;
using System.Xml.Linq;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class BottleneckPlanMetadataTests
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    private static XDocument Fixture() => XDocument.Load(Path.Combine(AppContext.BaseDirectory,
        "Fixtures", "Showplan", "bottleneck-2022.sqlplan"));

    private static PlanAnalysis Read(XDocument xml)
    {
        using var stream = new MemoryStream();
        xml.Save(stream);
        return ShowplanParser.Parse(stream);
    }

    [Fact]
    public void ExtractsIndependentTypedEvidenceWithoutChangingPlanRules()
    {
        var data = Read(Fixture());
        var statement = data.Statements[0];
        var plan = Assert.Single(statement.QueryPlans);
        Assert.True(plan.ExclusiveProfileTimeActive);
        Assert.True(plan.CompletedRuntimeEvidence);
        Assert.Equal(1, plan.DegreeOfParallelism);
        Assert.Equal("51", plan.TimeStats!.CpuTimeMs);
        Assert.Equal("45", plan.TimeStats.ElapsedTimeMs);
        var root = statement.Operators[0];
        var lookup = statement.Operators[1];
        var scan = statement.Operators[2];
        Assert.True(scan.SerialRuntime);
        Assert.Equal(0.003, scan.EstimateCpu);
        Assert.Equal(0.08, scan.EstimateIo);
        Assert.Null(root.WorkerCounters[0].ActualLogicalReads);
        Assert.Equal("0", root.WorkerCounters[0].CpuTimeMs);
        Assert.Equal("18446744073709551615", lookup.WorkerCounters[0].ActualLogicalReads);
        Assert.Equal("80000", scan.WorkerCounters[0].ActualLogicalReads);
        Assert.Equal("8", scan.WorkerCounters[0].ActualPhysicalReads);
        Assert.Equal("0", scan.WorkerCounters[0].ActualReadAheads);
        Assert.Equal("1", scan.WorkerCounters[0].ActualRebinds);
        Assert.Equal("1", scan.WorkerCounters[0].ActualRewinds);
        Assert.Null(data.Statements[1].QueryPlans[0].ExclusiveProfileTimeActive);
        Assert.False(data.Statements[1].QueryPlans[0].CompletedRuntimeEvidence);
        Assert.Equal(lookup.NodeId, data.Statements[1].Operators[0].NodeId);
        Assert.NotEqual(lookup.OperatorKey, data.Statements[1].Operators[0].OperatorKey);
        Assert.Contains(statement.Diagnostics, item => item.RuleId == "PLAN002" && item.OperatorKey == root.OperatorKey);
        Assert.Contains(statement.Diagnostics, item => item.RuleId == "PLAN004" && item.OperatorKey is null);
    }

    [Theory]
    [InlineData("0", false)]
    [InlineData("false", false)]
    [InlineData("1", true)]
    [InlineData("true", true)]
    [InlineData(null, null)]
    [InlineData("unknown", null)]
    public void UsesQueryPlanFlagOnly(string? flag, bool? expected)
    {
        var xml = Fixture();
        xml.Descendants(Ns + "QueryPlan").First().SetAttributeValue("ExclusiveProfileTimeActive", flag);
        xml.Descendants(Ns + "RunTimeCountersPerThread").First().SetAttributeValue("ExclusiveProfileTimeActive", "true");
        Assert.Equal(expected, Read(xml).Statements[0].QueryPlans[0].ExclusiveProfileTimeActive);
    }

    [Theory]
    [InlineData("Thread", "1")]
    [InlineData("BrickId", "0")]
    [InlineData("BrickId", "invalid")]
    public void WorkerScopeRequiresUndistributedCoordinator(string name, string value)
    {
        var xml = Fixture();
        xml.Descendants(Ns + "RunTimeCountersPerThread").Last().SetAttributeValue(name, value);
        Assert.False(Read(xml).Statements[0].Operators[2].SerialRuntime);
    }

    [Theory]
    [InlineData("-1")]
    [InlineData("18446744073709551616")]
    [InlineData("NaN")]
    [InlineData("Infinity")]
    [InlineData(null)]
    public void InvalidCountersAreAbsentAndNeverZero(string? input)
    {
        var xml = Fixture();
        xml.Descendants(Ns + "RunTimeCountersPerThread").Last().SetAttributeValue("ActualPhysicalReads", input);
        Assert.Null(Read(xml).Statements[0].Operators[2].WorkerCounters[0].ActualPhysicalReads);
    }

    [Fact]
    public void ApiShapeContainsOnlyTypedAdditions()
    {
        var text = JsonSerializer.Serialize(Read(Fixture()), new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Contains("\"exclusiveProfileTimeActive\":true", text);
        Assert.Contains("\"actualLogicalReads\":\"18446744073709551615\"", text);
        Assert.DoesNotContain("3777273", text);
        Assert.DoesNotContain("SYNTHETIC_PRIVATE_PLAN10C", text);
        Assert.DoesNotContain("StatementText\":\"", text, StringComparison.OrdinalIgnoreCase);
    }
}
