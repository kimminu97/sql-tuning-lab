using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.ExecutionPlans;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class IndexCandidateTests
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    private static XDocument Fixture() => XDocument.Load(Path.Combine(AppContext.BaseDirectory,
        "Fixtures", "Showplan", "index-candidates-2022.sqlplan"));

    private static PlanAnalysis Read(XDocument xml)
    {
        using var stream = new MemoryStream();
        xml.Save(stream);
        return ShowplanParser.Parse(stream);
    }

    [Fact]
    public void PreservesEveryGroupAndSuggestionIncludingRepeatedConfiguration()
    {
        var read = Read(Fixture());
        var statement = read.Statements[0];
        var query = Assert.Single(statement.QueryPlans);
        Assert.Collection(query.MissingIndexGroups!,
            group => { Assert.Equal(87.4, group.Impact); Assert.Equal(2, group.SuggestionCount); },
            group => { Assert.Equal(42, group.Impact); Assert.Equal(2, group.SuggestionCount); },
            group => { Assert.Equal(0, group.Impact); Assert.Equal(2, group.SuggestionCount); },
            group => { Assert.Equal(12, group.Impact); Assert.Equal(2, group.SuggestionCount); });
        Assert.Equal(8, statement.MissingIndexes.Count);
        var first = statement.MissingIndexes[0];
        var second = statement.MissingIndexes[1];
        Assert.Equal(first.Review!.GroupKey, second.Review!.GroupKey);
        Assert.Equal(query.PlanKey, first.Review.PlanKey);
        Assert.NotEqual(first.Review.SuggestionKey, second.Review.SuggestionKey);
        Assert.NotEqual(first.Review.TargetToken, second.Review.TargetToken);
        Assert.Equal(new[] { "[select]", "[고객 번호]" }, first.Equality);
        Assert.Equal(new[] { "[일자]" }, first.Inequality);
        Assert.Equal(new[] { "[금액]]합계]" }, first.Include);
        Assert.Equal(new[] { 1, 2 }, first.Review.ColumnGroups[0]!.Columns!.Select(column => column?.ColumnId ?? 0));
        Assert.Equal("role-conflict", statement.MissingIndexes[6].Review!.Draft.HoldReason);
        Assert.Equal("no-key", statement.MissingIndexes[7].Review!.Draft.HoldReason);
        var last = Assert.Single(read.Statements[1].MissingIndexes);
        Assert.NotEqual(first.Review.PlanKey, last.Review!.PlanKey);
        Assert.Equal(70, last.EstimatedImpact);
        Assert.Equal(first.Equality, last.Equality);
    }

    [Theory]
    [InlineData(null, "missing")]
    [InlineData("NaN", "invalid")]
    [InlineData("Infinity", "invalid")]
    [InlineData("-1", "invalid")]
    [InlineData("100.1", "invalid")]
    public void UnusableImpactKeepsAllSourceRecords(string? text, string status)
    {
        var xml = Fixture();
        xml.Descendants(Ns + "MissingIndexGroup").First().SetAttributeValue("Impact", text);
        var item = Read(xml).Statements[0];
        Assert.Equal(8, item.MissingIndexes.Count);
        Assert.Null(item.MissingIndexes[0].EstimatedImpact);
        Assert.Equal(status, item.QueryPlans[0].MissingIndexGroups![0].ImpactStatus);
    }

    [Fact]
    public void RetainsUnsupportedRoleAndScopingUnderMultiplePlans()
    {
        var xml = Fixture();
        xml.Descendants(Ns + "ColumnGroup").First().SetAttributeValue("Usage", "unrecognized-role");
        var statement = xml.Descendants(Ns + "StmtSimple").First();
        var firstPlan = statement.Element(Ns + "QueryPlan")!;
        firstPlan.Remove();
        statement.Name = Ns + "StmtCursor";
        statement.Add(new XElement(Ns + "CursorPlan",
            new XElement(Ns + "Operation", new XAttribute("OperationType", "PopulateQuery"), firstPlan),
            new XElement(Ns + "Operation", new XAttribute("OperationType", "FetchQuery"), new XElement(firstPlan))));
        var result = Read(xml).Statements[0];
        Assert.Equal(2, result.QueryPlans.Count);
        Assert.Equal(16, result.MissingIndexes.Count);
        Assert.Null(result.MissingIndexes[0].Review!.ColumnGroups[0]!.Usage);
        Assert.Equal("column-groups", result.MissingIndexes[0].Review!.Draft.HoldReason);
        Assert.NotEqual(result.MissingIndexes[0].Review!.PlanKey, result.MissingIndexes[8].Review!.PlanKey);
    }

    [Fact]
    public void AssociatesSpecificObjectsAndStructuralSourcesWithoutExposingPrivateAccessNames()
    {
        var output = Read(Fixture());
        var statement = output.Statements[0];
        var lookup = statement.Operators[2];
        var scan = statement.Operators[1];
        Assert.Equal("Key Lookup", lookup.Category);
        Assert.Equal(statement.MissingIndexes[0].Review!.TargetToken, lookup.IndexAccess!.TargetToken);
        Assert.Equal(statement.MissingIndexes[1].Review!.TargetToken, scan.IndexAccess!.TargetToken);
        Assert.NotEqual(lookup.IndexAccess.TargetToken, scan.IndexAccess.TargetToken);
        Assert.Equal(1, lookup.IndexAccess.Output!.Local);
        Assert.Equal(1, lookup.IndexAccess.Output.OtherObject);
        Assert.Equal(1, lookup.IndexAccess.Output.Computed);
        Assert.Equal(new[] { 4 }, lookup.IndexAccess.Output.ProposalColumnIds);
        Assert.Equal(new[] { 3 }, lookup.IndexAccess.Residual!.ProposalColumnIds);
        Assert.Equal(new[] { 1 }, lookup.IndexAccess.Seek!.ProposalColumnIds);
        Assert.Equal("18446744073709551615", lookup.WorkerCounters[0].ActualLogicalReads);
        Assert.Equal("0", lookup.WorkerCounters[0].ActualPhysicalReads);
        var wire = JsonSerializer.Serialize(output);
        Assert.DoesNotContain("IX_Incognito_11", wire);
        Assert.DoesNotContain("88776611", wire);
        Assert.DoesNotContain("SYNTHETIC_PRIVATE_INDEX11_PARAM", wire);
    }

    [Fact]
    public void RecordsAccessWhenObjectOrProposalIsUnconfirmed()
    {
        var xml = Fixture();
        xml.Descendants(Ns + "MissingIndexes").Remove();
        var lookup = xml.Descendants(Ns + "RelOp").Single(node => (string?)node.Attribute("LogicalOp") == "Key Lookup");
        lookup.SetAttributeValue("LogicalOp", "RID Lookup");
        lookup.SetAttributeValue("PhysicalOp", "RID Lookup");
        lookup.Descendants(Ns + "Object").First().SetAttributeValue("Server", "SyntheticUnknownServer");
        lookup.Descendants(Ns + "RunTimeCountersPerThread").First().SetAttributeValue("ActualExecutions", null);
        var parsed = Read(xml).Statements[0];
        var op = parsed.Operators[2];
        Assert.Empty(parsed.MissingIndexes);
        Assert.Equal("RID Lookup", op.Category);
        Assert.NotNull(op.IndexAccess);
        Assert.False(op.IndexAccess.ObjectRecorded);
        Assert.Null(op.IndexAccess.TargetToken);
        Assert.Null(op.WorkerCounters[0].ActualExecutions);
    }

    private static IndexColumnGroup Group(string usage, params string[] columns) =>
        new(usage, columns.Select(column => new IndexColumn(column)).ToArray());

    [Fact]
    public void GeneratesOneCheckedStatementUsingOnlyTheProposalColumnGrouping()
    {
        var proposal = Read(Fixture()).Statements[0].MissingIndexes[0];
        var input = new IndexDraftInput(proposal.Database, proposal.Schema, proposal.Table, "16.0.1000.6", proposal.Review!.ColumnGroups);
        var draft = IndexDraftService.Generate(input);
        Assert.Null(draft.HoldReason);
        Assert.NotNull(draft.Sql);
        Assert.DoesNotContain("SYNTHETIC_PRIVATE_INDEX11_DB", draft.Sql);
        Assert.Contains("ON [dbo].[정산. 내역]]2026]", draft.Sql);
        Assert.Contains("[금액]]합계]", draft.Sql);
        var parsed = new TSql160Parser(true).Parse(new StringReader(draft.Sql), out var errors);
        Assert.Empty(errors);
        var statement = Assert.IsType<CreateIndexStatement>(Assert.Single(Assert.Single(Assert.IsType<TSqlScript>(parsed).Batches).Statements));
        Assert.False(statement.Clustered);
        Assert.False(statement.Unique);
        Assert.Null(statement.FilterPredicate);
        Assert.Empty(statement.IndexOptions);
        Assert.Equal(new[] { "select", "고객 번호", "일자" }, statement.Columns.Select(item => item.Column.MultiPartIdentifier.Identifiers.Single().Value));
        Assert.Equal("금액]합계", Assert.Single(statement.IncludeColumns).MultiPartIdentifier.Identifiers.Single().Value);
    }

    [Theory]
    [InlineData("[broken")]
    [InlineData("[]")]
    [InlineData("A; SELECT 1")]
    [InlineData("A\nGO")]
    [InlineData("[Q] DROP INDEX [Name]")]
    [InlineData("a-- comment")]
    [InlineData("a\u202eView")]
    [InlineData("a/*b*/")]
    [InlineData("")]
    public void UnsafeOrAmbiguousIdentifierDoesNotProduceSql(string raw)
    {
        var draft = IndexDraftService.Generate(new("Db", "dbo", "Items", "16.0", [Group("EQUALITY", raw)]));
        Assert.Equal("identifier", draft.HoldReason);
        Assert.Null(draft.Sql);
    }

    [Theory]
    [InlineData("12.0", 16, 17, false)]
    [InlineData("13.0", 32, 17, true)]
    [InlineData(null, 16, 16, true)]
    [InlineData("16.0", 32, 32, true)]
    [InlineData("16.0", 32, 33, false)]
    public void KeysRespectVersionPolicy(string? build, int limit, int keys, bool valid)
    {
        var draft = IndexDraftService.Generate(new("Db", "dbo", "Items", build,
            [Group("INEQUALITY", Enumerable.Range(1, keys).Select(index => "Key " + index).ToArray())]));
        Assert.Equal(limit, draft.KeyLimit);
        Assert.Equal(valid, draft.Sql is not null);
        Assert.Equal(valid ? null : "column-limit", draft.HoldReason);
        if (valid) Assert.DoesNotContain("INCLUDE", draft.Sql);
    }

    [Fact]
    public void DeduplicatesUnambiguousSameRoleColumnsAndHoldsCrossRoleCollisions()
    {
        var input = new IndexDraftInput("Db", "schema.name", "A]B", "15.0",
            [Group("INCLUDE", "포함", "[포함]"), Group("EQUALITY", "A", "[A]")]);
        var draft = IndexDraftService.Generate(input);
        Assert.Equal(2, draft.DuplicateColumns);
        Assert.Contains("ON [schema.name].[A]]B]", draft.Sql);
        Assert.Equal("role-conflict", IndexDraftService.Generate(input with
            { ColumnGroups = [Group("EQUALITY", "A"), Group("INCLUDE", "A")] }).HoldReason);
        Assert.Equal("no-key", IndexDraftService.Generate(input with
            { ColumnGroups = [Group("INCLUDE", "x")] }).HoldReason);
        Assert.Equal("identifier", IndexDraftService.Generate(input with
            { ColumnGroups = [Group("EQUALITY", new string('n', 129))] }).HoldReason);
        Assert.Equal("target", IndexDraftService.Generate(input with { Database = null }).HoldReason);
    }

    [Fact]
    public async Task LocalEndpointRejectsMalformedAndOversizedRequestsWithoutEchoingSource()
    {
        await using var factory = new WebApplicationFactory<Program>();
        using var client = factory.CreateClient();
        const string route = "/api/execution-plan/index-draft";
        using var malformed = await client.PostAsync(route, new StringContent("{ PRIVATE_11_INVALID", Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
        Assert.DoesNotContain("PRIVATE_11_INVALID", await malformed.Content.ReadAsStringAsync());
        using var large = await client.PostAsync(route, new StringContent(new string('x', 1024 * 1024 + 1), Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, large.StatusCode);
        using var malicious = await client.PostAsJsonAsync(route, new IndexDraftInput("Db", "dbo", "x; DROP TABLE SYNTHETIC_11", null,
            [Group("EQUALITY", "K")]));
        Assert.Equal(HttpStatusCode.OK, malicious.StatusCode);
        Assert.DoesNotContain("SYNTHETIC_11", await malicious.Content.ReadAsStringAsync());
        Assert.Null((await malicious.Content.ReadFromJsonAsync<IndexDraftResult>())!.Sql);
    }
}
