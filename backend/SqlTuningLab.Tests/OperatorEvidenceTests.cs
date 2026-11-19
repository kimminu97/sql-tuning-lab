using System.Text;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

public class OperatorEvidenceTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task UsesSharedTokensWithoutExposingObjectsExpressionsOrSql()
    {
        using var client = factory.CreateClient();
        var before = ExecutionPlanTests.Fixture("matching-before");
        var after = ExecutionPlanTests.Fixture("matching-after");
        using var match = new MultipartFormDataContent();
        match.Add(new ByteArrayContent(before), "before", "before.sqlplan");
        match.Add(new ByteArrayContent(after), "after", "after.sqlplan");
        using var response = await client.PostAsync("/api/execution-plan/compare", match);
        response.EnsureSuccessStatusCode();
        var json = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("REVIEW_DB_6B", json);
        Assert.DoesNotContain("REVIEW_LITERAL_6B", json);
        Assert.DoesNotContain("REVIEW_SECOND_LITERAL_6B", json);
        Assert.DoesNotContain("IX_Before", json);
        Assert.DoesNotContain("IX_After", json);
        Assert.DoesNotContain("SELECT Orders.Id", json);

        using var document = JsonDocument.Parse(json);
        var left = document.RootElement.GetProperty("beforePlanSummary").GetProperty("statements")[0].GetProperty("operators");
        var right = document.RootElement.GetProperty("afterPlanSummary").GetProperty("statements")[0].GetProperty("operators");
        Assert.Equal(7, left[1].GetProperty("nodeId").GetInt32());
        Assert.Equal(3, right[1].GetProperty("nodeId").GetInt32());
        var scan = left[1].GetProperty("comparisonEvidence");
        var seek = right[1].GetProperty("comparisonEvidence");
        Assert.Equal(scan.GetProperty("object").GetInt32(), seek.GetProperty("object").GetInt32());
        Assert.Equal(scan.GetProperty("output").GetInt32(), seek.GetProperty("output").GetInt32());
        Assert.Equal(scan.GetProperty("predicate").GetInt32(), seek.GetProperty("predicate").GetInt32());
        Assert.NotEqual(scan.GetProperty("index").GetInt32(), seek.GetProperty("index").GetInt32());
        Assert.Equal(JsonValueKind.Null, scan.GetProperty("seek").ValueKind);
        Assert.Equal(JsonValueKind.Number, seek.GetProperty("seek").ValueKind);

        using var single = new ByteArrayContent(before);
        single.Headers.ContentType = new MediaTypeHeaderValue("application/xml");
        using var singleResponse = await client.PostAsync("/api/execution-plan/analyze", single);
        singleResponse.EnsureSuccessStatusCode();
        Assert.DoesNotContain("comparisonEvidence", await singleResponse.Content.ReadAsStringAsync());
    }

    [Fact]
    public void PreservesLiteralWhitespaceAndMarksIncompleteObjectIdentity()
    {
        var pool = new OperatorEvidencePool();
        var before = Read(pool, "A  B", "Schema='[dbo]'");
        var after = Read(pool, "A B", "Schema='[dbo]'");
        var partial = Read(pool, "A B", "");
        var left = before.CompareWith(after);
        var first = Assert.Single(left.BeforePlanSummary.Statements[0].Operators).ComparisonEvidence!;
        var second = Assert.Single(left.AfterPlanSummary.Statements[0].Operators).ComparisonEvidence!;
        Assert.Equal(first.Object, second.Object);
        Assert.NotNull(first.Predicate);
        Assert.NotEqual(first.Predicate, second.Predicate);
        var missing = Assert.Single(before.CompareWith(partial).AfterPlanSummary.Statements[0].Operators).ComparisonEvidence!;
        Assert.Null(missing.Object);
        Assert.True(missing.Incomplete);
    }

    [Fact]
    public void SharesEvidenceAcrossDifferentXmlIndentation()
    {
        // The public Microsoft comparison files serialize identical output columns at different depths.
        var pool = new OperatorEvidencePool();
        var compact = Read(pool, "same value", "Schema='[dbo]'");
        var indented = Read(pool, "same value", "Schema='[dbo]'", "\n                ");
        var comparison = compact.CompareWith(indented);
        var left = Assert.Single(comparison.BeforePlanSummary.Statements[0].Operators).ComparisonEvidence!;
        var right = Assert.Single(comparison.AfterPlanSummary.Statements[0].Operators).ComparisonEvidence!;
        Assert.NotNull(left.Output);
        Assert.NotNull(left.Predicate);
        Assert.Equal(left.Output, right.Output);
        Assert.Equal(left.Predicate, right.Predicate);
    }

    [Fact]
    public void HoldsOverlargeFragments()
    {
        var pool = new OperatorEvidencePool();
        var before = Read(pool, new string('a', 16_384), "Schema='[dbo]'");
        var after = Read(pool, "a", "Schema='[dbo]'");
        var evidence = Assert.Single(before.CompareWith(after).BeforePlanSummary.Statements[0].Operators).ComparisonEvidence!;
        Assert.True(evidence.Incomplete);
        Assert.Null(evidence.Predicate);
    }

    private static PlanComparisonInput Read(OperatorEvidencePool pool, string literal, string schema, string indent = "")
    {
        var xml = $"""
            <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
              <BatchSequence><Batch><Statements><StmtSimple><QueryPlan>
                <RelOp PhysicalOp="Table Scan" LogicalOp="Table Scan">
                  <OutputList>{indent}<ColumnReference Column="Id"/>{indent}</OutputList>
                  <TableScan>
                    <Object Database="[Db]" {schema} Table="[Sample]"/>
                    <Predicate>{indent}<ScalarOperator><Const ConstValue="'{literal}'"/></ScalarOperator>{indent}</Predicate>
                  </TableScan>
                </RelOp>
              </QueryPlan></StmtSimple></Statements></Batch></BatchSequence>
            </ShowPlanXML>
            """;
        using var bytes = new MemoryStream(Encoding.UTF8.GetBytes(xml));
        return PlanComparisonInput.Read(bytes, evidence: pool);
    }
}
