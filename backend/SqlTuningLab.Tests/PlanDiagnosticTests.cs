using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

namespace SqlTuningLab.Tests;

public class PlanDiagnosticTests
{
    private const string Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    private const string Scan = "<TableScan Ordered='false'><Object Table='[Sample]'/></TableScan>";

    [Fact]
    public void ReadsEvidenceOnceAndScopesRepeatedNodeIdsAcrossStatements()
    {
        using var source = new MemoryStream(ExecutionPlanTests.Fixture("diagnostics-2022"));
        var plan = ShowplanParser.Parse(source);
        var first = plan.Statements[0];
        var second = plan.Statements[1];
        var third = plan.Statements[2];
        Assert.Equal("present", plan.PlanInformation.RuntimeStatus);
        Assert.Equal(["Seek Plan", "Cardinality Estimate"], first.Diagnostics.Where(d => d.EvidenceType == "xml-warning"
            && d.RuleId == "PLAN001").Select(d => d.ConvertIssue));
        Assert.All(first.Diagnostics.Where(d => d.OperatorKey is null), item => Assert.Equal("b1/s1/p1", item.PlanKey));
        var conversion = Assert.Single(first.Diagnostics, d => d.EvidenceType == "scalar-expression");
        Assert.Equal(("recorded", "convert-attribute", "b1/s1/p1/o1"), (conversion.EvidenceStatus, conversion.ScalarSource, conversion.OperatorKey));
        Assert.Equal([0, 0, 0], plan.Statements.Select(s => s.Operators[0].NodeId));
        Assert.Equal(["b1/s2/p1/o1", "b1/s2/p1/o2"], second.Diagnostics.Where(d => d.RuleId == "PLAN002").Select(d => d.OperatorKey));
        Assert.Equal("b1/s3/p1/o1", Assert.Single(third.Diagnostics).OperatorKey);
        Assert.Equal(1, third.CardinalityHoldCounts["exchange"]);
        Assert.Equal(10, Assert.Single(first.Diagnostics, d => d.RuleId == "PLAN003").Cardinality!.ActualToEstimatedRatio);
        Assert.Equal(0.1, Assert.Single(second.Diagnostics, d => d.RuleId == "PLAN003").Cardinality!.ActualToEstimatedRatio);
        Assert.All(plan.Statements.SelectMany(s => s.Diagnostics), item =>
        {
            Assert.False(item.IsPerformanceMeasured);
            Assert.NotEmpty(item.VerificationSteps);
            Assert.NotEmpty(item.Limitations);
        });
    }

    [Fact]
    public void UsesWarningContainersAndRetainsCounterPrecisionAndMissingValues()
    {
        var xml = ExecutionPlanTests.Fixture("diagnostics-2022");
        using var input = new MemoryStream(xml);
        var result = ShowplanParser.Parse(input);
        XNamespace ns = Ns;
        using var source = new MemoryStream(xml);
        var toc = XDocument.Load(source);
        var found = result.Statements.SelectMany(s => s.Diagnostics).Where(d => d.RuleId == "PLAN002").ToArray();
        var names = new[] { "SpillToTempDb", "SortSpillDetails", "HashSpillDetails", "ExchangeSpillDetails", "SpillOccurred" };
        var expected = toc.Descendants(ns + "Warnings").Select(node => node.Elements()
            .Where(child => names.Contains(child.Name.LocalName)).ToArray()).Where(group => group.Length != 0);
        Assert.Equal(expected.Select(group => string.Join(',', group.Select(el => el.Name.LocalName))),
            found.Select(group => string.Join(',', group.SpillRecords!.Select(el => el.Kind))));
        var sort = found.Single(d => d.SpillRecords!.Any(record => record.Kind == "SortSpillDetails"));
        Assert.Collection(sort.SpillRecords!,
            group => Assert.Equal(("2", "1"), (group.Counters["SpillLevel"], group.Counters["SpilledThreadCount"])),
            group => Assert.Equal(("64", "32", "8", "0"), (group.Counters["GrantedMemoryKb"], group.Counters["UsedMemoryKb"],
                group.Counters["WritesToTempDb"], group.Counters["ReadsFromTempDb"])));
        var hash = found.Single(d => d.SpillRecords!.Any(record => record.Kind == "HashSpillDetails"));
        var details = Assert.Single(hash.SpillRecords!);
        Assert.Equal("18446744073709551615", details.Counters["WritesToTempDb"]);
        Assert.DoesNotContain("ReadsFromTempDb", details.Counters.Keys);
        Assert.Contains("PLAN002", result.Statements[1].Operators[1].PlanDiagnosticRules!);
        Assert.DoesNotContain("PLAN001", result.Statements[1].Operators[0].PlanDiagnosticRules!);
    }

    [Fact]
    public void AcceptsLegacyWarningWithoutTreatingEstimatedPlanAsRuntimeEvidence()
    {
        using var source = new MemoryStream(ExecutionPlanTests.Fixture("diagnostics-2012"));
        var result = ShowplanParser.Parse(source);
        Assert.Equal("absent", result.PlanInformation.RuntimeStatus);
        var statement = Assert.Single(result.Statements);
        Assert.Equal(["PLAN001", "PLAN002"], statement.Diagnostics.Select(item => item.RuleId));
        Assert.Equal("0", Assert.Single(statement.Diagnostics[1].SpillRecords!).Counters["SpillLevel"]);
        Assert.DoesNotContain("SpilledThreadCount", Assert.Single(statement.Diagnostics[1].SpillRecords!).Counters.Keys);
        Assert.Equal(1, statement.CardinalityHoldCounts["missing-values"]);
    }

    [Theory]
    [InlineData("<ScalarOperator><Convert Implicit='1'/></ScalarOperator>", "convert-attribute")]
    [InlineData("<ScalarOperator ScalarString=' CONVERT_IMPLICIT (int,@SyntheticParam,0)'/>", "scalar-string")]
    [InlineData("<ScalarOperator ScalarString='XCONVERT_IMPLICIT(int,1,0)'/>", null)]
    [InlineData("<ScalarOperator ScalarString='[CONVERT_IMPLICIT(int,1,0)]'/>", null)]
    [InlineData("<ScalarOperator ScalarString='CONVERT_IMPLICITION(int,1,0)'/>", null)]
    [InlineData("<ScalarOperator ScalarString='CONVERT_IMPLICIT(' />", null)]
    [InlineData("<ScalarOperator ScalarString='CONVERT_IMPLICIT(int,1,0)'><Const ConstValue='Literal'/></ScalarOperator>", null)]
    [InlineData("<ScalarOperator ScalarString='CONVERT_IMPLICIT(int,1,0)'><Convert Implicit='false'/></ScalarOperator>", null)]
    [InlineData("<ScalarOperator xmlns='urn:other'><Convert Implicit='true'/></ScalarOperator>", null)]
    [InlineData("<InternalInfo><ScalarOperator><Convert Implicit='true'/></ScalarOperator></InternalInfo>", null)]
    public void UsesStructuralConversionOrConservativeScalarOnlyFallback(string scalar, string? evidence)
    {
        var statement = Parse("<RelOp><Filter>" + scalar + "</Filter></RelOp>");
        if (evidence is null) Assert.Empty(statement.Diagnostics);
        else Assert.Equal(evidence, Assert.Single(statement.Diagnostics).ScalarSource);
    }

    [Fact]
    public void DoesNotSearchSqlAndDoesNotAttributeStatementWarningToAnOperator()
    {
        var legacy = Parse("<RelOp><Sort/><Hash/></RelOp>", statementWarnings:
            "<Warnings><PlanAffectingConvert ConvertIssue='E2E_PRIVATE_EXTENSION' Expression='E2E_PRIVATE_CONTENT'/></Warnings>");
        var warning = Assert.Single(legacy.Diagnostics);
        Assert.Equal("unsupported-format", warning.EvidenceStatus);
        Assert.Null(warning.ConvertIssue);
        Assert.Null(warning.OperatorKey);
        Assert.Null(warning.PlanKey);
        Assert.Null(Assert.Single(legacy.Operators).PlanDiagnosticRules);
        Assert.Empty(Parse("<RelOp><Sort/><Hash/></RelOp>").Diagnostics);
    }

    [Fact]
    public void CountsOutputListAndSubqueryExpressionsAtTheirOwnOperators()
    {
        const string converted = "<ScalarOperator><Convert Implicit=' true '/></ScalarOperator>";
        var result = Parse("<RelOp NodeId='0'><OutputList><ColumnReference Column='Expr'>" + converted +
            "</ColumnReference></OutputList><Filter><Predicate><ScalarOperator><Subquery><RelOp NodeId='1'>" +
            "<TableScan><Predicate>" + converted + "</Predicate></TableScan></RelOp></Subquery></ScalarOperator>" +
            "</Predicate></Filter></RelOp>");
        Assert.Equal(["b1/s1/p1/o1", "b1/s1/p1/o2"], result.Diagnostics.Select(item => item.OperatorKey));
    }

    [Fact]
    public void RetainsMultipleSpillDetailsWithoutSummingThem()
    {
        var plan = Parse("<RelOp><Warnings><SpillToTempDb/><SortSpillDetails ReadsFromTempDb='0'/>" +
            "<SortSpillDetails ReadsFromTempDb='8' WritesToTempDb='-1'/></Warnings></RelOp>");
        var diag = Assert.Single(plan.Diagnostics);
        Assert.Equal(["SpillToTempDb", "SortSpillDetails", "SortSpillDetails"], diag.SpillRecords!.Select(record => record.Kind));
        Assert.Equal(["0", "8"], diag.SpillRecords!.Skip(1).Select(record => record.Counters["ReadsFromTempDb"]));
        Assert.All(diag.SpillRecords!, record => Assert.DoesNotContain("WritesToTempDb", record.Counters.Keys));
    }

    [Theory]
    [InlineData(10, 100, 1, 1, 10d)]
    [InlineData(10, 1, 1, 1, 0.1)]
    [InlineData(10, 0, 1, 1, 0d)]
    [InlineData(10, 200, 2, 2, 10d)]
    [InlineData(10, 99, 1, 1, null)]
    [InlineData(10, 2, 1, 1, null)]
    public void UsesSharedComparisonIncludingThresholdsAndZero(int estimate, int rows, int executions, int scans, double? ratio)
    {
        var statement = Parse(Relation(estimate, Counter(rows, executions, scans)));
        var op = Assert.Single(statement.Operators);
        Assert.Equal(ratio.HasValue, op.ReviewCardinality);
        Assert.Empty(statement.CardinalityHoldCounts);
        if (!ratio.HasValue) Assert.Empty(statement.Diagnostics);
        else
        {
            var result = Assert.Single(statement.Diagnostics);
            Assert.Equal(op.OperatorKey, result.OperatorKey);
            Assert.Equal(ratio, result.Cardinality!.ActualToEstimatedRatio);
            Assert.Equal((double)rows / executions, result.Cardinality.ActualRowsPerExecution);
        }
    }

    [Theory]
    [InlineData(null, 100, 1, 1, "", "invalid-estimate")]
    [InlineData(0, 100, 1, 1, "", "invalid-estimate")]
    [InlineData(10, null, 1, 1, "", "missing-values")]
    [InlineData(10, 100, null, 1, "", "missing-values")]
    [InlineData(10, 100, 1, null, "", "missing-end-scans")]
    [InlineData(10, 0, 0, 0, "", "zero-executions")]
    [InlineData(10, 100, 2, 1, "", "scan-progress")]
    [InlineData(10, 100, 1, 1, "EstimateRowsWithoutRowGoal='50'", "row-goal")]
    [InlineData(10, 100, 1, 1, "EstimatedExecutionMode='Batch'", "execution-mode")]
    [InlineData(10, 100, 1, 1, "Parallel='true'", "worker-scope")]
    public void HoldsWhenRuntimeEvidenceIsInsufficient(int? estimate, int? rows, int? executions, int? scans,
        string attributes, string reason)
    {
        var statement = Parse(Relation(estimate, Counter(rows, executions, scans), attributes));
        Assert.Empty(statement.Diagnostics);
        Assert.Equal(reason, Assert.Single(statement.Operators).CardinalityHoldReason);
        Assert.Equal(1, statement.CardinalityHoldCounts[reason]);
        if (reason != "missing-end-scans") Assert.Null(Assert.Single(statement.Operators).ActualToEstimatedRatio);
    }

    [Fact]
    public void KeepsHoldReasonsForWorkersAndRepeatedInnerLoops()
    {
        var workers = Counter(0, 0, 0) + Counter(null, 1, 1).Replace("Thread='0'", "Thread='1'");
        var inner = Relation(10, Counter(1000, 2, 2));
        var statement = Parse("<RelOp><NestedLoops>" + Relation(10, workers) + inner + "</NestedLoops></RelOp>");
        Assert.Empty(statement.Diagnostics);
        Assert.Equal(2, statement.CardinalityHoldCounts["missing-values"]);
        Assert.Equal(1, statement.CardinalityHoldCounts["nested-context"]);
    }

    [Fact]
    public void DoesNotHoldIdenticalRowGoalEstimateOrMatchingModes()
    {
        var statement = Parse(Relation(10, Counter(100, 1, 1),
            "EstimateRowsWithoutRowGoal='10' EstimatedExecutionMode='Row'"));
        Assert.Equal(10, Assert.Single(statement.Diagnostics).Cardinality!.ActualToEstimatedRatio);
    }

    [Fact]
    public void UsesQueryPlanKeysWhenNodeIdRepeatsInCursorOperations()
    {
        var part = "<QueryPlan>" + Relation(1, Counter(100, 1, 1)) + "</QueryPlan>";
        var xml = $"<ShowPlanXML xmlns='{Ns}'><BatchSequence><Batch><Statements><StmtCursor><CursorPlan>" +
            $"<Operation>{part}</Operation><Operation>{part}</Operation></CursorPlan></StmtCursor></Statements></Batch>" +
            "</BatchSequence></ShowPlanXML>";
        using var input = new MemoryStream(Encoding.UTF8.GetBytes(xml));
        var result = Assert.Single(ShowplanParser.Parse(input).Statements);
        Assert.Equal(["b1/s1/p1/o1", "b1/s1/p2/o1"], result.Diagnostics.Select(diagnostic => diagnostic.OperatorKey));
    }

    [Fact]
    public async Task ApiKeepsSensitiveValuesOutOfNewDiagnostics()
    {
        await using var factory = new WebApplicationFactory<Program>();
        using var client = factory.CreateClient();
        using var body = new ByteArrayContent(ExecutionPlanTests.Fixture("diagnostics-2022"));
        body.Headers.ContentType = new("application/xml");
        using var response = await client.PostAsync("/api/execution-plan/analyze", body);
        response.EnsureSuccessStatusCode();
        var output = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("E2E_PRIVATE_", output);
        Assert.DoesNotContain("CONVERT_IMPLICIT(", output);
        using var json = JsonDocument.Parse(output);
        var statements = json.RootElement.GetProperty("statements");
        Assert.Equal(5, statements[0].GetProperty("diagnostics").GetArrayLength());
        Assert.Equal("b1/s2/p1/o1", statements[1].GetProperty("diagnostics")[0].GetProperty("operatorKey").GetString());
    }

    private static string Counter(int? rows, int? exec, int? scans) => "<RunTimeCountersPerThread Thread='0' ActualExecutionMode='Row'" +
        Attr("ActualRows", rows) + Attr("ActualExecutions", exec) + Attr("ActualEndOfScans", scans) + "/>";

    private static string Attr(string name, int? value) => value is null ? "" : $" {name}='{value}'";

    private static string Relation(int? estimate, string runtime, string extra = "") =>
        "<RelOp NodeId='0' EstimateRebinds='0' EstimateRewinds='0' " +
        (extra.Contains("Parallel=", StringComparison.Ordinal) ? "" : "Parallel='false' ") + extra + Attr("EstimateRows", estimate) +
        "><RunTimeInformation>" + runtime + "</RunTimeInformation>" + Scan + "</RelOp>";

    private static PlanStatement Parse(string relation, string statementWarnings = "")
    {
        using var input = new MemoryStream(Encoding.UTF8.GetBytes($"""
            <ShowPlanXML xmlns='{Ns}'><BatchSequence><Batch><Statements>
            <StmtSimple StatementType='SELECT' StatementText='SELECT CONVERT_IMPLICIT(1)'>
              {statementWarnings}<QueryPlan>{relation}</QueryPlan>
            </StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>
            """));
        return Assert.Single(ShowplanParser.Parse(input).Statements);
    }
}
