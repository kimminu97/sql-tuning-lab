using System.Xml.Linq;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using SqlTuningLab.Core.ExecutionPlans;
using SqlTuningLab.Core.Schema;
using SqlTuningLab.Core.Structure;
using Xunit;

namespace SqlTuningLab.Tests;

public sealed class IndexProcedureFinalGoldenTests
{
    private static readonly XNamespace Showplan = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    private static IndexColumnGroup Group(string role, params string[] names) =>
        new(role, names.Select(name => new IndexColumn(name)).ToArray());

    private static IndexDraftInput Proposal(string[] keys, string[]? includes = null, string? build = "16.0") =>
        new("[Lab]", "[dbo]", "[T]", build,
            includes is { Length: > 0 } ? [Group("EQUALITY", keys), Group("INCLUDE", includes)] : [Group("EQUALITY", keys)]);

    private static SchemaUse Catalog(string ddl, int? version = 16)
    {
        var snapshot = SchemaInput.Import("ddl", "USE Lab; " + ddl);
        return new(snapshot with { ServerEnvironment = version is { } major ? new($"{major}.0", major, 3) : null }, "Lab", "dbo", true);
    }

    private static PlanAnalysis ReadPlan(Action<XDocument> mutate)
    {
        var xml = XDocument.Load(Path.Combine(AppContext.BaseDirectory, "Fixtures", "Showplan", "index-candidates-2022.sqlplan"));
        mutate(xml);
        using var stream = new MemoryStream();
        xml.Save(stream);
        stream.Position = 0;
        return ShowplanParser.Parse(stream);
    }

    [Theory]
    [InlineData("0", 0.0, "recorded")]
    [InlineData("24.75", 24.75, "recorded")]
    [InlineData("100", 100.0, "recorded")]
    [InlineData(null, null, "missing")]
    [InlineData("-0.1", null, "invalid")]
    [InlineData("100.001", null, "invalid")]
    [InlineData("NaN", null, "invalid")]
    [InlineData("INF", null, "invalid")]
    [InlineData("not-a-number", null, "invalid")]
    public void KeepsImpactAtItsGroupAndRetainsBothProposals(string? raw, double? impact, string status)
    {
        var plan = ReadPlan(xml => xml.Descendants(Showplan + "MissingIndexGroup").First().SetAttributeValue("Impact", raw));
        var first = plan.Statements[0];
        var record = Assert.Single(first.QueryPlans).MissingIndexGroups![0];
        Assert.Equal((impact, status, 2), (record.Impact, record.ImpactStatus, record.SuggestionCount));
        Assert.Equal(2, first.MissingIndexes.Count(row => row.Review!.GroupKey == record.GroupKey));
        Assert.Single(plan.Statements[1].MissingIndexes);
    }

    [Fact]
    public void DoesNotBindMissingIndexWithUnrecognizedServerAttributeToLocalLookup()
    {
        var plan = ReadPlan(xml => xml.Descendants(Showplan + "MissingIndex").First().SetAttributeValue("Server", "[Remote]"));
        var statement = plan.Statements[0];
        var remote = statement.MissingIndexes[0];
        Assert.Equal("[select]", remote.Equality[0]);
        Assert.Null(remote.Review!.TargetToken);
        Assert.Equal("unsupported-target", remote.Review.Draft.HoldReason);
    }

    [Fact]
    public void RejectsAmbiguousColumnIdEvidenceAcrossProposalsWithinAnObject()
    {
        var plan = ReadPlan(xml =>
        {
            var first = xml.Descendants(Showplan + "MissingIndex").First();
            var copy = new XElement(first);
            var include = copy.Elements(Showplan + "ColumnGroup").Single(group => (string?)group.Attribute("Usage") == "INCLUDE");
            include.Element(Showplan + "Column")!.SetAttributeValue("Name", "[DifferentNameSameId]");
            first.AddAfterSelf(copy);
        });
        var lookup = Assert.Single(plan.Statements[0].Operators, op => op.Category == "Key Lookup");
        Assert.Equal(1, lookup.IndexAccess!.Output!.Local);
        Assert.Empty(lookup.IndexAccess.Output.ProposalColumnIds ?? []);
        Assert.All(plan.Statements[0].MissingIndexes.Take(2), item =>
            Assert.Equal("column-identity", item.Review!.Draft.HoldReason));
    }

    [Theory]
    [InlineData("2147483648")]
    [InlineData("not-an-integer")]
    public void LeavesInvalidColumnIdOutOfEvidenceAndHoldsTheDraft(string value)
    {
        var plan = ReadPlan(xml => xml.Descendants(Showplan + "Column").First().SetAttributeValue("ColumnId", value));
        var record = plan.Statements[0].MissingIndexes[0].Review!;
        Assert.Null(record.ColumnGroups[0]!.Columns![0]!.ColumnId);
        Assert.Equal("column-identity", record.Draft.HoldReason);
    }

    [Fact]
    public void HoldsTheDraftWhenColumnNamesMayCompareEqualUnderUnknownCollation()
    {
        var result = IndexDraftService.Generate(Proposal(["A", "Á"]));
        Assert.Equal("role-conflict", result.HoldReason);
        Assert.Null(result.Sql);
    }

    [Theory]
    [InlineData(12, "char(899)", 899, "within-declared-limit")]
    [InlineData(12, "char(900)", 900, "within-declared-limit")]
    [InlineData(12, "char(901)", 901, "hard-limit")]
    [InlineData(16, "char(1699)", 1699, "within-declared-limit")]
    [InlineData(16, "char(1700)", 1700, "within-declared-limit")]
    [InlineData(16, "char(1701)", 1701, "hard-limit")]
    [InlineData(16, "varbinary(1701)", 1701, "declared-over-variable")]
    [InlineData(16, "nchar(850)", 1700, "within-declared-limit")]
    [InlineData(16, "nvarchar(851)", 1702, "declared-over-variable")]
    [InlineData(16, "binary(900)", 900, "within-declared-limit")]
    [InlineData(16, "int", 4, "within-declared-limit")]
    [InlineData(16, "bigint", 8, "within-declared-limit")]
    [InlineData(16, "decimal(19,5)", 9, "within-declared-limit")]
    [InlineData(16, "datetime2(7)", 8, "within-declared-limit")]
    [InlineData(16, "uniqueidentifier", 16, "within-declared-limit")]
    public void UsesIndependentDeclarationByteBounds(int major, string type, int width, string status)
    {
        var result = SchemaIndexReview.Review(Catalog($"CREATE TABLE dbo.T (A {type});", major),
            Proposal(["A"], build: $"{major}.0"), generate: true);
        Assert.Equal((width, status), (result.KeyBytes, result.KeyStatus));
        Assert.Equal(major == 12 ? 900 : 1700, result.KeyByteLimit);
        Assert.Equal(status == "hard-limit", result.Draft is null);
    }

    [Theory]
    [InlineData(12, 15, 24, true)]
    [InlineData(12, 16, 24, true)]
    [InlineData(12, 17, 0, false)]
    [InlineData(16, 31, 12, true)]
    [InlineData(16, 32, 1, true)]
    [InlineData(16, 33, 0, false)]
    public void CountsKeysSeparatelyFromIncludedColumns(int major, int count, int includeCount, bool allowed)
    {
        var keys = Enumerable.Range(1, count).Select(number => $"K{number}").ToArray();
        var includes = Enumerable.Range(1, includeCount).Select(number => $"V{number}").ToArray();
        var ddl = "CREATE TABLE dbo.T (" + string.Join(", ", keys.Concat(includes).Select(name => name + " int")) + ");";
        var result = SchemaIndexReview.Review(Catalog(ddl, major), Proposal(keys, includes, $"{major}.0"), generate: true);
        Assert.Equal(count, result.KeyCount);
        Assert.Equal(count * 4, result.KeyBytes);
        Assert.Equal(allowed, result.Draft?.Sql is not null);
    }

    [Theory]
    [InlineData("varchar(max)", true)]
    [InlineData("nvarchar(max)", true)]
    [InlineData("varbinary(max)", true)]
    [InlineData("xml", true)]
    [InlineData("text", false)]
    [InlineData("ntext", false)]
    [InlineData("image", false)]
    public void SeparatesUnsupportedKeysFromAllowedIncludes(string type, bool canInclude)
    {
        var schema = Catalog($"CREATE TABLE dbo.T (A int, B {type});");
        var key = SchemaIndexReview.Review(schema, Proposal(["B"]), generate: true);
        Assert.Equal("schema-key-type", key.HoldReason);
        Assert.Null(key.Draft);
        var include = SchemaIndexReview.Review(schema, Proposal(["A"], ["B"]), generate: true);
        Assert.Equal(canInclude, include.Draft?.Sql is not null);
    }

    [Fact]
    public void HoldsAtKnownFixedLimitEvenWithAnUnknownOtherKey()
    {
        var schema = Catalog("CREATE TABLE dbo.T (A char(1701), B AS (1 + 2));");
        var result = SchemaIndexReview.Review(schema, Proposal(["A", "B"]), generate: true);
        Assert.Equal("schema-key-limit", result.HoldReason);
        Assert.Equal("hard-limit", result.KeyStatus);
        Assert.Null(result.KeyBytes);
    }

    [Theory]
    [InlineData("exact", "A", "D,C", "A", "C,D")]
    [InlineData("includes-covered", "A", "C", "A", "C,D")]
    [InlineData("includes-extension", "A", "C,D", "A", "C")]
    [InlineData("key-prefix", "A", "B", "A,B", "")]
    [InlineData("shared-key", "A,C", "", "A,B,C", "")]
    [InlineData("key-order", "B,A", "", "A,B", "")]
    public void UsesOrderedKeysAndUnorderedIncludeSets(string expected, string keys, string includes, string existing, string cover)
    {
        static string[] Names(string list) => list.Split(',', StringSplitOptions.RemoveEmptyEntries);
        var schema = Catalog($"CREATE TABLE dbo.T (A int, B int, C int, D int); CREATE INDEX ix ON dbo.T ({existing}) " +
            (cover.Length == 0 ? ";" : $"INCLUDE ({cover});"));
        var result = SchemaIndexReview.Review(schema, Proposal(Names(keys), Names(includes)), generate: true);
        Assert.Equal(expected, Assert.Single(result.Relations).Relation);
    }

    [Theory]
    [InlineData(false, false, false, "exact")]
    [InlineData(true, false, false, "inactive")]
    [InlineData(false, true, false, "inactive")]
    [InlineData(false, false, true, "filtered-or-unknown")]
    [InlineData(null, false, false, "availability-unknown")]
    [InlineData(false, null, false, "availability-unknown")]
    public void SeparatesCatalogAvailabilityFromDeclarations(bool? disabled, bool? hypothetical, bool filtered, string expected)
    {
        var schema = Catalog("CREATE TABLE dbo.T (A int); CREATE INDEX ix ON dbo.T(A);");
        var table = Assert.Single(schema.Snapshot.Objects);
        var index = Assert.Single(table.Indexes) with { Disabled = disabled, Hypothetical = hypothetical, Filtered = filtered };
        schema = schema with { Snapshot = schema.Snapshot with { SourceKind = "catalog", Objects = [table with { Indexes = [index] }] } };
        var result = SchemaIndexReview.Review(schema, Proposal(["A"]), generate: true);
        Assert.Equal(expected, Assert.Single(result.Relations).Relation);
        Assert.Equal(expected == "exact", result.Draft is null);
    }

    [Fact]
    public void DistinguishesExplicitPrefixCoverageFromCandidateKeyPlacement()
    {
        var schema = Catalog("CREATE TABLE dbo.T (A int, B int, C int, D int); CREATE INDEX ix ON dbo.T(A,B) INCLUDE (C);");
        var covering = Assert.Single(SchemaIndexReview.Review(schema, Proposal(["A"], ["B", "C", "D"])).Relations);
        Assert.Equal("key-prefix", covering.Relation);
        var relation = System.Text.Json.JsonSerializer.SerializeToElement(covering);
        Assert.Equal(new[] { "D" }, relation.GetProperty("MissingIncludes").EnumerateArray().Select(item => item.GetString()));
        Assert.Empty(SchemaIndexReview.Review(schema, Proposal(["C"])).Relations);
    }

    [Fact]
    public void DoesNotInventAnImplicitLocatorFromUnavailableOrAmbiguousClusteredMetadata()
    {
        var schema = Catalog("CREATE TABLE dbo.T (A int, B bigint, C bigint);");
        var table = Assert.Single(schema.Snapshot.Objects);
        var clustered = new SchemaIndex("cx", 1, "clustered", true, false, false, false, null, false, false, [new("B", 1, false, false)]);
        SchemaUse With(params SchemaIndex[] rows) =>
            schema with { Snapshot = schema.Snapshot with { Objects = [table with { Indexes = rows }] } };
        Assert.Equal(new[] { "B" }, SchemaIndexReview.Review(With(clustered), Proposal(["A"])).ImplicitLocatorKeys);
        Assert.Empty(SchemaIndexReview.Review(With(clustered with { Hypothetical = true }), Proposal(["A"])).ImplicitLocatorKeys);
        Assert.Empty(SchemaIndexReview.Review(With(clustered, clustered with { Name = "cx2", IndexId = 2, Columns = [new("C", 1, false, false)] }), Proposal(["A"])).ImplicitLocatorKeys);
        Assert.Empty(SchemaIndexReview.Review(With(clustered), Proposal(["A"], ["B"])).ImplicitLocatorKeys);
    }

    [Fact]
    public void SeparatesTruncatedPairCountFromNonComparablePairs()
    {
        var schema = Catalog("CREATE TABLE dbo.T (A int, B int);");
        var table = Assert.Single(schema.Snapshot.Objects);
        var rows = Enumerable.Range(0, 65).Select(i =>
            new SchemaIndex($"ix{i}", i + 1, "nonclustered", false, false, false, false, null, false, false,
                [new(i < 64 ? "A" : "B", 1, false, false)])).ToArray();
        // 64 shared-key indexes give 2,016 comparable pairs, below the budget. Add another matching index to exceed it.
        rows = [.. rows, rows[0] with { Name = "ix-extra", IndexId = 66 }];
        schema = schema with { Snapshot = schema.Snapshot with { Objects = [table with { Indexes = rows }] } };
        var result = SchemaIndexReview.Existing(schema, 0);
        Assert.Equal(2048, result.Rows.Count);
        Assert.Equal(32, result.Unreviewed); // C(65,2) - 2,048. The isolated B index contributes 65 ineligible pairs.
        Assert.Equal(65, System.Text.Json.JsonSerializer.SerializeToElement(result).GetProperty("Ineligible").GetInt64());
    }

    [Theory]
    [InlineData("[dot.name]", "dot.name")]
    [InlineData("[close]]name]", "close]name")]
    [InlineData("[ select ]", " select ")]
    [InlineData("[double\"quote]", "double\"quote")]
    [InlineData("[한글😀]", "한글😀")]
    public void ChecksSingleUnfilteredNonUniqueNonclusteredDraftAst(string raw, string identity)
    {
        var draft = IndexDraftService.Generate(new("[Lab]", "[d.bo]", "[ta]]ble]", "16.0", [Group("EQUALITY", raw), Group("INCLUDE", "[v]")]));
        var parser = new TSql160Parser(true);
        using var reader = new StringReader(Assert.IsType<string>(draft.Sql));
        var script = Assert.IsType<TSqlScript>(parser.Parse(reader, out var errors));
        Assert.Empty(errors);
        var index = Assert.IsType<CreateIndexStatement>(Assert.Single(Assert.Single(script.Batches).Statements));
        Assert.Equal(new[] { "d.bo", "ta]ble" }, index.OnName.Identifiers.Select(part => part.Value));
        Assert.Equal(identity, Assert.Single(index.Columns).Column.MultiPartIdentifier.Identifiers.Single().Value);
        Assert.Equal("v", Assert.Single(index.IncludeColumns).MultiPartIdentifier.Identifiers.Single().Value);
        Assert.False(index.Unique);
        Assert.False(index.Clustered);
        Assert.Null(index.FilterPredicate);
        Assert.Empty(index.IndexOptions);
    }

    private static ProcedureStructureAnalysis Structure(string sql)
    {
        var result = SqlAnalyzer.Analyze(sql, includeStructure: true);
        Assert.Empty(result.ParseErrors);
        return Assert.IsType<ProcedureStructureAnalysis>(result.Structure);
    }

    [Theory]
    [InlineData("UPDATE a SET V=b.V FROM dbo.S b JOIN #T a ON a.Id=b.Id;", "update", "#T", "read", "[dbo].[S]")]
    [InlineData("DELETE a FROM dbo.S b JOIN #T a ON a.Id=b.Id;", "delete", "#T", "read", "[dbo].[S]")]
    [InlineData("INSERT #T OUTPUT inserted.Id INTO #Audit SELECT Id FROM dbo.S;", "output", "#Audit", "read", "[dbo].[S]")]
    [InlineData("SELECT Id INTO #T FROM dbo.S;", "select-into", "#T", "read", "[dbo].[S]")]
    [InlineData("MERGE dbo.T t USING dbo.S s ON t.Id=s.Id WHEN MATCHED THEN DELETE OUTPUT deleted.Id INTO #Audit;", "output", "#Audit", "read", "[dbo].[S]")]
    [InlineData("INSERT #T EXEC dbo.Load;", "insert", "#T", "call", "[dbo].[Load]")]
    public void KeepsIndependentReadWriteAndCallEdgeDirections(string sql, string outputRole, string output, string inputRole, string input)
    {
        var model = Structure(sql);
        var stmt = Assert.Single(model.Statements);
        var target = Assert.Single(model.Objects, item => item.Name == output);
        var source = Assert.Single(model.Objects, item => item.Name == input);
        Assert.Contains(model.References, item => item.Role == outputRole && item.ObjectKey == target.Key);
        Assert.Contains(model.References, item => item.Role == inputRole && item.ObjectKey == source.Key);
        Assert.Contains(new StructureEdge(stmt.Key, target.Key, "write", stmt.Key), model.Edges);
        Assert.Contains(inputRole == "call" ? new StructureEdge(stmt.Key, source.Key, "call", stmt.Key) :
            new StructureEdge(source.Key, stmt.Key, "read", stmt.Key), model.Edges);
    }

    [Theory]
    [InlineData("UPDATE A SET Id=0 FROM dbo.T AS A JOIN dbo.U AS Á ON A.Id=Á.Id;")]
    [InlineData("DELETE A FROM dbo.T AS A JOIN dbo.U AS Ａ ON A.Id=Ａ.Id;")]
    public void HoldsTargetWithCollationVariantOfAnotherAlias(string sql)
    {
        var model = Structure(sql);
        var reference = Assert.Single(model.References, item => item.Role is "update" or "delete");
        var target = Assert.Single(model.Objects, item => item.Key == reference.ObjectKey);
        Assert.Equal("unresolved", target.Kind);
        Assert.Contains("target-alias-unconfirmed", target.Flags);
    }

    [Theory]
    [InlineData("UPDATE @p SET Id=1;")]
    [InlineData("DELETE r FROM @p r;")]
    [InlineData("INSERT dbo.T OUTPUT inserted.Id INTO @p VALUES (1);")]
    public void DoesNotRepresentReadOnlyTableParameterAsConfirmedWrite(string body)
    {
        var model = Structure("CREATE PROC dbo.P @p dbo.Tvp READONLY AS " + body);
        var parameter = Assert.Single(model.Objects, item => item.Kind == "table-parameter");
        Assert.DoesNotContain(model.Edges, item => item.To == parameter.Key && item.Kind == "write");
        Assert.Contains(model.Objects, item => item.Kind == "unresolved" && item.Flags.Contains("read-only-target"));
    }

    [Theory]
    [InlineData("DROP TABLE #t; CREATE TABLE #t(Id bigint);", true)]
    [InlineData("EXEC sys.sp_executesql @Sql;", true)]
    [InlineData("EXEC dbo.MaybeRebuild;", true)]
    [InlineData("BEGIN TRAN; ROLLBACK;", true)]
    [InlineData("RETURN;", true)]
    [InlineData("IF @Flag=1 RETURN;", true)]
    [InlineData("THROW 50000, N'error', 1;", true)]
    [InlineData("SELECT Id FROM #t;", false)]
    [InlineData("INSERT #t VALUES(2);", false)]
    public void SeparatesRepeatedUpdateEvidenceAtLifetimeAndOpaqueBoundaries(string middle, bool held)
    {
        var model = Structure("CREATE TABLE #t(Id int); UPDATE #t SET Id=1; " + middle + " UPDATE #t SET Id=3;");
        Assert.Equal(!held, model.Reviews.Any(review => review.Kind == "temp-repeated-update"));
        Assert.Equal(2, model.References.Count(reference => reference.Role == "update"));
    }

    [Fact]
    public void DistinguishesMutuallyExclusiveUpdatesFromTwoUpdatesInTheSameBranch()
    {
        var model = Structure("IF @Flag=1 BEGIN UPDATE #t SET Id=1; UPDATE #t SET Id=2; END ELSE UPDATE #t SET Id=3;");
        var review = Assert.Single(model.Reviews, row => row.Kind == "temp-repeated-update");
        Assert.Equal(2, review.EvidenceCount);
        var first = model.Statements.Where(row => row.Kind == "UpdateStatement").Take(2).Select(row => row.Key);
        Assert.Equal(first, review.StatementKeys);
    }

    [Fact]
    public void DoesNotExposeColumnsFromOneOfSeveralPossibleTempDefinitions()
    {
        var model = Structure("IF @Flag=1 CREATE TABLE #t(A int); ELSE CREATE TABLE #t(B bigint); SELECT 1 FROM #t;");
        var temp = Assert.Single(model.Objects, row => row.Name == "#t");
        Assert.Contains("conditional-definition", temp.Flags);
        Assert.Contains("lifetime-uncertain", temp.Flags);
        Assert.Null(temp.Columns);
        Assert.Equal(2, model.References.Count(row => row.ObjectKey == temp.Key && row.Role == "create"));
    }

    [Theory]
    [InlineData("\n")]
    [InlineData("\r\n")]
    public void MapsScopesAndQueryOwnershipUsingUtf16Offsets(string newline)
    {
        var sql = string.Join(newline, "-- 한글😀", "GO", "CREATE OR ALTER PROC dbo.P AS", "BEGIN",
            "IF EXISTS (SELECT 1 FROM dbo.A) SELECT N'한😀' FROM dbo.B;", "END", "GO", "SELECT 1 FROM dbo.C;");
        var model = Structure(sql);
        Assert.Single(model.Scopes, scope => scope.Kind == "procedure");
        var branch = Assert.Single(model.Statements, row => row.Kind == "IfStatement");
        var select = model.Statements.Single(row => row.Context.Count == 1);
        var marker = "SELECT N'한😀' FROM dbo.B";
        Assert.Equal(sql.IndexOf(marker, StringComparison.Ordinal), select.Range.SourceStart);
        Assert.StartsWith(marker, sql.Substring(select.Range.SourceStart, select.Range.SourceLength));
        Assert.Equal(branch.Key, select.ParentStatementKey);
        Assert.Equal(branch.ProcedureKey, select.ProcedureKey);
        Assert.Equal(3, model.Queries.Count(row => row.Kind == "select"));
        Assert.Null(model.Statements[^1].ProcedureKey);
    }
}
