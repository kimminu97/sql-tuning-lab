using System.Text;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

public class ExecutionPlanTreeTests
{
    private const string Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    private const string Runtime = "<RunTimeInformation><RunTimeCountersPerThread Thread='0' ActualRows='1000' ActualExecutions='2' ActualEndOfScans='2'/></RunTimeInformation>";

    [Fact]
    public void PreservesBatchesStatementsAndCursorOperationPlansInDocumentOrder()
    {
        using var bytes = new MemoryStream(ExecutionPlanTests.Fixture("tree-2022"));
        var result = ShowplanParser.Parse(bytes);

        Assert.Equal([1, 2], result.Batches.Select(b => b.BatchIndex));
        Assert.Equal(["b1/s1", "b1/s2"], result.Batches[0].StatementKeys);
        Assert.Equal(["b2/s1"], result.Batches[1].StatementKeys);
        Assert.Equal([1, 2, 1], result.Statements.Select(s => s.StatementIndex));
        Assert.Equal([5, 7, 5], result.Statements.Select(s => s.XmlStatementId));
        var cursor = result.Statements[0];
        Assert.Equal(12, cursor.XmlStatementCompId);
        Assert.Equal(["PopulateQuery", "FetchQuery"], cursor.QueryPlans.Select(p => p.OperationType));
        Assert.Equal(["b1/s1/p1", "b1/s1/p2"], cursor.QueryPlans.Select(p => p.PlanKey));
        Assert.Empty(result.Statements[1].QueryPlans);
        Assert.Empty(result.Statements[1].Operators);
        Assert.Equal(3, result.Statements.SelectMany(s => s.Operators).Count(op => op.NodeId == 0));
        Assert.Equal(result.Statements.Sum(s => s.Operators.Count),
            result.Statements.SelectMany(s => s.Operators).Select(op => op.OperatorKey).Distinct().Count());
    }

    [Fact]
    public void LinksOnlyImmediateChildrenAcrossPhysicalWrappersAndKeepsXmlOrder()
    {
        using var bytes = new MemoryStream(ExecutionPlanTests.Fixture("tree-2022"));
        var statement = ShowplanParser.Parse(bytes).Statements[0];
        var plan = statement.QueryPlans[0];
        var lookup = statement.Operators.ToDictionary(o => o.OperatorKey);
        var byId = plan.OperatorKeys.Select(key => lookup[key]).ToDictionary(op => op.NodeId!.Value);

        Assert.Equal([0, 12, 4, 8, 2, 5, 3, 1], plan.OperatorKeys.Select(key => lookup[key].NodeId));
        var root = lookup[Assert.Single(plan.RootOperatorKeys)];
        Assert.Null(root.ParentOperatorKey);
        Assert.Equal(0, root.Depth);
        Assert.Equal(250, root.EstimateRowsWithoutRowGoal);
        Assert.Equal("Hash Match", root.PhysicalOp);
        Assert.Equal("Inner Join", root.LogicalOp);
        Assert.Equal([12, 3], root.ChildOperatorKeys.Select(key => lookup[key].NodeId));
        Assert.Equal([4, 5], byId[12].ChildOperatorKeys.Select(key => lookup[key].NodeId));
        Assert.Equal([8], byId[4].ChildOperatorKeys.Select(key => lookup[key].NodeId));
        Assert.Equal([2], byId[8].ChildOperatorKeys.Select(key => lookup[key].NodeId));
        Assert.Equal([1], byId[3].ChildOperatorKeys.Select(key => lookup[key].NodeId));
        Assert.Equal(4, byId[2].Depth);

        foreach (var op in byId.Values)
        {
            Assert.Equal(plan.PlanKey, op.PlanKey);
            Assert.Equal(statement.StatementKey, op.StatementKey);
            Assert.Equal(Enumerable.Range(1, op.ChildOperatorKeys.Count),
                op.ChildOperatorKeys.Select(key => lookup[key].SiblingOrder));
            Assert.All(op.ChildOperatorKeys, key =>
            {
                var child = lookup[key];
                Assert.Equal(op.OperatorKey, child.ParentOperatorKey);
                Assert.Equal(op.Depth + 1, child.Depth);
            });
        }
        var secondRoot = lookup[Assert.Single(statement.QueryPlans[1].RootOperatorKeys)];
        Assert.Equal(root.NodeId, secondRoot.NodeId);
        Assert.Null(secondRoot.ParentOperatorKey);
        Assert.Empty(secondRoot.ChildOperatorKeys);
    }

    [Fact]
    public void PreservesScalarSubqueryRelOpAndIgnoresNonOperatorPayloads()
    {
        var plan = Parse("""
            <RelOp NodeId='30'>
              <InternalInfo><Hash><RelOp NodeId='99'/></Hash></InternalInfo>
              <Filter><RelOp NodeId='31'/><Predicate><ScalarOperator><Subquery Operation='EXISTS'>
                <RelOp NodeId='32' Parallel='false' EstimateRows='2'>
                  <RunTimeInformation><RunTimeCountersPerThread Thread='0' ActualRows='60' ActualExecutions='1'/></RunTimeInformation>
                </RelOp>
              </Subquery></ScalarOperator></Predicate></Filter>
            </RelOp>
            <RelOp NodeId='33'/>
            """);
        var query = Assert.Single(plan.QueryPlans);
        Assert.Equal([30, 31, 32, 33], plan.Operators.Select(op => op.NodeId));
        Assert.Equal([plan.Operators[0].OperatorKey, plan.Operators[3].OperatorKey], query.RootOperatorKeys);
        Assert.Equal(2, plan.Operators[3].SiblingOrder);
        Assert.Equal([plan.Operators[1].OperatorKey, plan.Operators[2].OperatorKey], plan.Operators[0].ChildOperatorKeys);
        Assert.Null(plan.Operators[2].ActualToEstimatedRatio);
    }

    [Fact]
    public void KeepsSeparateRowsAndRelationWhenNodeIdIsMissingOrRepeatedInsideOnePlan()
    {
        var statement = Parse("<RelOp><NestedLoops><RelOp NodeId='5'/><RelOp NodeId='5'/></NestedLoops></RelOp>");
        var (root, first, second) = (statement.Operators[0], statement.Operators[1], statement.Operators[2]);
        Assert.Null(root.NodeId);
        Assert.Equal(first.NodeId, second.NodeId);
        Assert.NotEqual(first.OperatorKey, second.OperatorKey);
        Assert.Equal([first.OperatorKey, second.OperatorKey], root.ChildOperatorKeys);
        Assert.Equal(root.OperatorKey, second.ParentOperatorKey);
    }

    [Fact]
    public void DistinguishesRepeatedRootFromTheInnerSideOfNestedLoops()
    {
        var statement = Parse($"""
            <RelOp PhysicalOp='Nested Loops' Parallel='false' EstimateRows='5' EstimateRebinds='0' EstimateRewinds='0'>
                {Runtime}
              <NestedLoops><RelOp NodeId='2'/><RelOp NodeId='1' Parallel='false' EstimateRows='5'>
                {Runtime}
              </RelOp></NestedLoops>
            </RelOp>
            """);
        var root = statement.Operators[0];
        var inner = statement.Operators[2];
        Assert.Equal([statement.Operators[1].OperatorKey, inner.OperatorKey], root.ChildOperatorKeys);
        Assert.Equal(100, root.ActualToEstimatedRatio);
        Assert.Equal(500, inner.ActualRowsPerExecution);
        Assert.Equal("1000", inner.ActualRows);
        Assert.Null(inner.ActualToEstimatedRatio);
        Assert.False(inner.ReviewCardinality);
        Assert.Contains("Nested Loops", inner.ComparisonLimitation);
    }

    [Theory]
    [InlineData("", "", "반복 실행")]
    [InlineData("EstimateRebinds='1' EstimateRewinds='0'", "", "재바인드")]
    [InlineData("EstimateRebinds='0' EstimateRewinds='0'", "ActualRewinds='2'", "재바인드")]
    [InlineData("EstimateRebinds='0' EstimateRewinds='0'", "ActualEndOfScans='1'", "스캔 종료")]
    public void WithholdsComparisonForUnconfirmedRepeatedExecutions(string estimates, string runtime, string reason)
    {
        var statement = Parse($"""
            <RelOp Parallel='false' EstimateRows='5' {estimates}>
              <RunTimeInformation><RunTimeCountersPerThread Thread='0' ActualRows='1000' ActualExecutions='2' {runtime}/></RunTimeInformation>
            </RelOp>
            """);
        var op = Assert.Single(statement.Operators);
        Assert.Equal(500, op.ActualRowsPerExecution);
        Assert.Null(op.ActualToEstimatedRatio);
        Assert.False(op.ReviewCardinality);
        Assert.Contains(reason, op.ComparisonLimitation);
    }

    [Fact]
    public void RetainsWorkerOrderAndNullsAndSkipsExchangeComparison()
    {
        var statement = Parse("""
            <RelOp PhysicalOp='Parallelism' LogicalOp='Repartition Streams' Parallel='false' EstimateRows='1'>
                <RunTimeInformation>
                    <RunTimeCountersPerThread Thread='2' ActualRows='500' ActualExecutions='1' ActualEndOfScans='1' ActualRowsRead='801'/>
                    <RunTimeCountersPerThread Thread='0' ActualRows='0' ActualExecutions='0' ActualEndOfScans='0'/>
                </RunTimeInformation>
                <Parallelism><RelOp NodeId='1'/></Parallelism>
            </RelOp>
            """);
        var exchange = statement.Operators[0];
        Assert.Equal([2, 0], exchange.WorkerCounters.Select(w => w.Thread));
        Assert.Equal(("500", "1", "1"), (exchange.ActualRows, exchange.ActualExecutions, exchange.ActualEndOfScans));
        Assert.Equal("0", exchange.WorkerCounters[1].ActualExecutions);
        Assert.Null(exchange.WorkerCounters[1].ActualRowsRead);
        Assert.Null(exchange.ActualRowsRead);
        Assert.Null(exchange.ActualRowsPerExecution);
        Assert.False(exchange.ReviewCardinality);
        Assert.Contains("교환", exchange.ComparisonLimitation);

        var coordinatorOnly = Parse($"""
            <RelOp PhysicalOp='Parallelism' LogicalOp='Gather Streams' Parallel='false' EstimateRows='2'>
              {Runtime}
              <Parallelism><RelOp NodeId='1'/></Parallelism>
            </RelOp>
            """).Operators[0];
        Assert.Null(coordinatorOnly.ActualToEstimatedRatio);
        Assert.Equal(1, coordinatorOnly.CounterCount);
    }

    [Theory]
    [InlineData("ActualRows='0'", "0")]
    [InlineData("", null)]
    public void MissingWorkerRowsDoNotContributeAnImplicitZero(string attribute, string? workerRows)
    {
        var op = Assert.Single(Parse($"""
            <RelOp Parallel='true'>
              <RunTimeInformation>
                <RunTimeCountersPerThread Thread='1' ActualRows='5' ActualExecutions='1'/>
                <RunTimeCountersPerThread Thread='2' {attribute} ActualExecutions='1'/>
              </RunTimeInformation>
            </RelOp>
            """).Operators);
        Assert.Equal(workerRows, op.WorkerCounters[1].ActualRows);
        Assert.Equal(workerRows == null ? null : "5", op.ActualRows);
        Assert.Equal("2", op.ActualExecutions);
        Assert.Null(op.ActualToEstimatedRatio);
    }

    private static PlanStatement Parse(string operators)
    {
        var xml = $"<ShowPlanXML xmlns='{Ns}'><BatchSequence><Batch><Statements><StmtSimple><QueryPlan>{operators}</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>";
        using var bytes = new MemoryStream(Encoding.UTF8.GetBytes(xml));
        return Assert.Single(ShowplanParser.Parse(bytes).Statements);
    }
}
