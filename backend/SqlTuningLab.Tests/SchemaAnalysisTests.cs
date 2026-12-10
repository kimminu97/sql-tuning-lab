using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using SqlTuningLab.Core.ExecutionPlans;
using SqlTuningLab.Core.Rewrites;
using SqlTuningLab.Core.Schema;
using Xunit;

public sealed class SchemaAnalysisTests
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
    private const string NullTest = "SELECT Id FROM dbo.T WHERE ISNULL(K,0)=0;";
    private const string Ddl = """
        USE [SchemaLab];
        GO
        CREATE TABLE dbo.T (
            Id int, K int NOT NULL, V nvarchar(20) COLLATE Latin1_General_100_CI_AS NULL,
            D datetime2(7) NOT NULL, Payload nvarchar(max), Rate decimal(12,2) NOT NULL,
            Flag AS (K + 1), CONSTRAINT [묶음 PK] PRIMARY KEY (Id, K),
            CONSTRAINT UQ_T UNIQUE (D), CONSTRAINT CK_T CHECK (K > 0)
        );
        GO
        CREATE INDEX IX_K_V ON dbo.T (K ASC) INCLUDE (V);
        CREATE INDEX [IX 긴 문자] ON dbo.T (D DESC, K ASC) INCLUDE (V) WHERE V IS NOT NULL;
        ALTER TABLE dbo.T ADD CONSTRAINT DF_T DEFAULT (0) FOR K;
        USE AnotherDb;
        CREATE TABLE dbo.T (K bigint NULL);
        """;

    private static string FileText(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "Golden", name));
    private static SchemaSnapshot Catalog() => SchemaInput.Import("json", FileText("schema-metadata.json"));
    private static SchemaUse Use(SchemaSnapshot? snapshot = null, bool confirmed = false) => new(snapshot ?? Catalog(), "SchemaLab", "dbo", confirmed);

    [Fact]
    public void SchemaIdentifierValidationPreservesUnicodeAndRejectsInvalidNames()
    {
        var schema = Use();
        foreach (var name in new[] { "키 😀", new string('x', 128) })
            Assert.Equal(name, SchemaInput.ValidateUse(schema with { DefaultSchema = name }).DefaultSchema);

        foreach (var name in new[] { "", " \t", "a\0b", "a\u0085b", "a\uFFFDb", "a\uD800b", new string('x', 129) })
            Assert.Equal("context", Assert.Throws<SchemaInputException>(
                () => SchemaInput.ValidateUse(schema with { DefaultSchema = name })).Code);
    }

    [Fact]
    public void SchemaExpressionValidationAllowsWhitespaceAndRejectsInvalidUnicode()
    {
        var schema = Use();
        var table = schema.Snapshot.Objects[0];
        var column = table.Columns[0];
        SchemaUse WithExpression(string expression)
        {
            var columns = table.Columns.ToArray();
            columns[0] = column with { Expression = expression };
            var objects = schema.Snapshot.Objects.ToArray();
            objects[0] = table with { Columns = columns };
            return schema with { Snapshot = schema.Snapshot with { Objects = objects } };
        }

        const string valid = "N'키 😀'\r\n\t";
        Assert.Equal(valid, SchemaInput.ValidateUse(WithExpression(valid)).Snapshot.Objects[0].Columns[0].Expression);
        foreach (var invalid in new[] { "'\0'", "'\uFFFD'", "'\uDC00'" })
            Assert.Equal("column", Assert.Throws<SchemaInputException>(
                () => SchemaInput.ValidateUse(WithExpression(invalid))).Code);
    }

    [Fact]
    public void IndexSummaryReusesLayoutsWithinTheResolvedObjectAndCurrentSnapshot()
    {
        var ddl = """
            USE LabOne;
            CREATE TABLE dbo.T(Id int NOT NULL);
            CREATE INDEX IX_Id ON dbo.T(Id);
            USE LabTwo;
            CREATE TABLE dbo.T(Id int NOT NULL);
            CREATE INDEX IX_Id ON dbo.T(Id) WHERE Id > 0;
            """;
        var schema = Use(SchemaInput.Import("ddl", ddl), confirmed: true);
        var first = Proposal("Id", "") with { Database = "[LabOne]" };
        var second = first with { Database = "[LabTwo]" };
        var summary = SchemaIndexReview.Summarize(schema, [first, second, first], CancellationToken.None);
        Assert.Equal(3, summary.Reviewed);
        Assert.Equal(3, summary.KeyChecks);
        Assert.Equal(0, summary.Unreviewed);
        Assert.Equal(2, summary.Relations["exact"]);
        Assert.Equal(1, summary.Relations["filtered-or-unknown"]);

        var changed = Use(SchemaInput.Import("ddl", ddl.Replace("CREATE INDEX IX_Id ON dbo.T(Id);", "")), confirmed: true);
        var next = SchemaIndexReview.Summarize(changed, [first, second, first], CancellationToken.None);
        Assert.Equal(3, next.Reviewed);
        Assert.Equal("filtered-or-unknown", Assert.Single(next.Relations).Key);
        Assert.Equal(1, next.Relations["filtered-or-unknown"]);
    }

    private sealed record Golden(string Id, string Sql, string Pattern, string Code, string State, string? Ddl, string? Scope);
    public static IEnumerable<object?[]> GoldenCases()
    {
        foreach (var file in new[] { "schema-binding.json", "schema-preconditions.json" })
        foreach (var row in JsonSerializer.Deserialize<Golden[]>(FileText(file), Web)!)
            yield return [row.Id, row.Sql, row.Pattern, row.Code, row.State, row.Ddl, row.Scope];
    }

    [Theory]
    [MemberData(nameof(GoldenCases))]
    public void UsesIndependentExpectedPrerequisites(string id, string sql, string pattern, string code, string state, string? ddl, string? scope)
    {
        var schema = Use(ddl is null ? null : SchemaInput.Import("ddl", ddl));
        var analysis = SqlAnalyzer.Analyze(sql, includeRewrites: true);
        var evaluation = SchemaEvaluation.Analyze(sql, schema);
        if (id is "left-null" or "right-null" or "full-null" or "apply-null" or "nested-join")
        {
            Assert.DoesNotContain(analysis.Rewrites!, item => item.State == "eligible" && item.Pattern == pattern);
            var diagnostic = Assert.Single(evaluation.Diagnostics, item => item.ContextAssessment is not null);
            var check = Assert.Single(diagnostic.ContextAssessment!.Requirements);
            Assert.Equal(state, check.State);
            Assert.Contains(check.Evidence, item => item.DeclaredNullable == false && item.EffectiveNull == "possible");
            return;
        }
        var option = Assert.Single(analysis.Rewrites!, item => item.Pattern == pattern && item.State == "eligible");
        var range = Assert.IsType<RewriteRange>(option.Range);
        var assessment = Assert.Single(evaluation.Candidates, item => item.Pattern == pattern &&
            item.SourceStart == range.SourceStart && item.SourceLength == range.SourceLength);
        var requirement = Assert.Single(assessment.Requirements, row => row.Code == code);
        Assert.True(state == requirement.State, $"{id}: expected {state}, actual {requirement.State} ({requirement.Reason})");
        if (scope is not null) Assert.Contains(requirement.Evidence, row => row.Scope == scope);
        var preview = RewriteEngine.Generate(sql, pattern, range.SourceStart, range.SourceLength, schema);
        Assert.Equal(assessment.Blocks ? "schema-precondition" : null, preview.Reason);
        Assert.Equal(assessment.Blocks, preview.CandidateSql is null);
        Assert.Equal("unverified", preview.Equivalence);
        Assert.False(preview.IsPerformanceMeasured);
    }

    [Fact]
    public void ParsesDdlAndCatalogIntoComparableTypedMetadata()
    {
        var ddl = SchemaInput.Import("ddl", Ddl);
        var catalog = Catalog();
        Assert.Equal(new[] { "SchemaLab", "AnotherDb" }, ddl.Databases.Select(row => row.Name));
        var table = Assert.Single(ddl.Objects, row => row.Database == "SchemaLab");
        Assert.Equal("provided", table.State);
        foreach (var name in new[] { "Id", "K", "D", "Payload", "Rate", "V" })
        {
            var declared = Assert.Single(table.Columns, row => row.Name == name);
            var recorded = Assert.Single(catalog.Objects[0].Columns, row => row.Name == name);
            Assert.Equal(recorded.Type.SystemName, declared.Type.SystemName);
            Assert.Equal(recorded.Type.MaxLength, declared.Type.MaxLength);
            if (name != "Payload") Assert.Equal(recorded.Nullable, declared.Nullable);
        }
        Assert.Null(Assert.Single(table.Columns, row => row.Name == "Payload").Nullable);
        Assert.Equal("primary-key", Assert.Single(table.Columns, row => row.Name == "Id").NullEvidence);
        Assert.Contains(table.Columns, row => row.Computed && row.Name == "Flag");
        Assert.Equal(new[] { "Id", "K" }, Assert.Single(table.Constraints, row => row.Kind == "primary-key").Columns);
        Assert.Contains(table.Constraints, row => row.Kind == "unique");
        Assert.Contains(table.Constraints, row => row.Kind == "check" && row.Definition!.Contains("K > 0"));
        Assert.Contains(table.Constraints, row => row.Kind == "default" && row.Columns.SequenceEqual(["K"]));
        var filtered = Assert.Single(table.Indexes, row => row.Filtered == true);
        Assert.Equal(new[] { "D", "K", "V" }, filtered.Columns.Select(row => row.Name));
        Assert.Equal(new bool?[] { true, false, null }, filtered.Columns.Select(row => row.Descending));
        Assert.True(filtered.Columns[2].Included);
        Assert.Equal(-1, catalog.Objects[0].Columns.Single(row => row.Name == "Payload").Type.MaxLength);
        Assert.Equal(160, catalog.Databases[0].CompatibilityLevel);
        Assert.True(catalog.Coverage.AccessMayBeLimited);
    }

    [Theory]
    [InlineData("ALTER TABLE dbo.T ALTER COLUMN K bigint;", "partial")]
    [InlineData("EXEC(N'ALTER TABLE dbo.T ALTER COLUMN K bigint');", "partial")]
    [InlineData("DROP TABLE dbo.T;", "conflict")]
    [InlineData("CREATE TABLE dbo.T(K varchar(10));", "conflict")]
    public void MarksUnsupportedOrConflictingDdl(string append, string expected)
    {
        var snapshot = SchemaInput.Import("ddl", "USE SchemaLab; CREATE TABLE dbo.T(K int); " + append);
        Assert.Equal(expected, Assert.Single(snapshot.Objects).State);
        Assert.NotEmpty(snapshot.Issues!);
    }

    [Fact]
    public void ReportsTypedJoinRepeatAndArithmeticGuidanceSeparatelyFromFindings()
    {
        const string sql = "SELECT a.Id FROM dbo.T a JOIN dbo.U b ON CONVERT(varchar(20),a.K)=b.V " +
            "WHERE CAST(a.V AS int)>1 AND CAST(a.V AS int)<50 AND a.K+1=5;";
        var result = SqlAnalyzer.Analyze(sql, includeRewrites: true);
        var evidence = SchemaEvaluation.Analyze(sql, Use());
        var byRule = evidence.Diagnostics.ToLookup(row => result.Findings[row.FindingIndex].RuleId);
        var join = Assert.Single(byRule["SQL007"]);
        Assert.Equal("varchar", join.ConversionTarget);
        Assert.Contains(join.Evidence, row => row.Type?.SystemName == "int" && row.IndexKeyCount > 0);
        Assert.Contains(join.Evidence, row => row.Type?.SystemName == "nvarchar" && row.Collation is not null);
        Assert.Contains(Assert.Single(byRule["SQL008"]).Evidence, row => row.Type?.SystemName == "nvarchar");
        var arithmetic = Assert.Single(byRule["SQL010"]);
        Assert.Equal("int", arithmetic.LiteralType);
        Assert.Contains(arithmetic.Evidence, row => row.Type?.SystemName == "int" && row.CheckCount > 0);
        Assert.Empty(evidence.Candidates);
        const string largeConstant = "SELECT K FROM dbo.T WHERE K+2147483648=0;";
        Assert.Equal("decimal", Assert.Single(SchemaEvaluation.Analyze(largeConstant, Use()).Diagnostics).LiteralType);
    }

    [Theory]
    [InlineData(16, 160, null, "oppo-requirement-missing")]
    [InlineData(17, 170, false, "oppo-requirement-missing")]
    [InlineData(17, 170, null, "oppo-unknown")]
    [InlineData(17, 170, true, "oppo-eligibility-recorded")]
    public void OppoSettingsAreEligibilityEvidenceOnly(int version, int compatibility, bool? enabled, string note)
    {
        var catalog = Catalog();
        catalog = catalog with { ServerEnvironment = new($"{version}.0", version, 3),
            Databases = [catalog.Databases[0] with { CompatibilityLevel = compatibility, Oppo = enabled }] };
        var evidence = SchemaEvaluation.Analyze("SELECT K FROM dbo.T WHERE @p IS NULL OR K=@p;", Use(catalog));
        Assert.Equal(note, Assert.Single(evidence.Diagnostics).Note);
        var execution = Assert.Single(Assert.Single(evidence.Candidates).Requirements, row => row.Code == "RequiresExecutionContext");
        Assert.Equal("unknown", execution.State);
    }

    [Theory]
    [InlineData("version", "format")]
    [InlineData("duplicate-field", "invalid-json")]
    [InlineData("missing-field", "invalid-json")]
    [InlineData("prototype", "reserved-property")]
    [InlineData("duplicate-object", "object")]
    [InlineData("invalid-type", "column")]
    [InlineData("invalid-column-ref", "index-column")]
    [InlineData("invalid-key-order", "key-order")]
    [InlineData("truncated", "invalid-json")]
    [InlineData("depth", "invalid-json")]
    [InlineData("size", "size")]
    public void RejectsInvalidMetadata(string mutation, string expected)
    {
        var raw = FileText("schema-metadata.json");
        var root = JsonNode.Parse(raw)!.AsObject();
        var objects = root["objects"]!.AsArray();
        var first = objects[0]!;
        switch (mutation)
        {
            case "version": root["schemaVersion"] = 2; break;
            case "missing-field": root.Remove("coverage"); break;
            case "prototype": root["__proto__"] = 1; break;
            case "duplicate-object": objects.Add(first.DeepClone()); break;
            case "invalid-type": first["columns"]![2]!["type"]!["maxLength"] = 41; break;
            case "invalid-column-ref": first["indexes"]![0]!["columns"]![0]!["name"] = "Absent"; break;
            case "invalid-key-order": first["indexes"]![0]!["columns"]![0]!["keyOrdinal"] = 2; break;
        }
        raw = mutation switch
        {
            "duplicate-field" => """{"schemaVersion":1,"schemaVersion":1}""",
            "truncated" => raw.TrimEnd()[..^1],
            "depth" => new string('[', 20) + "0" + new string(']', 20),
            "size" => new string(' ', SchemaInput.MaxBytes + 1),
            _ => root.ToJsonString()
        };
        Assert.Equal(expected, Assert.Throws<SchemaInputException>(() => SchemaInput.Import("json", raw)).Code);
    }

    [Theory]
    [InlineData("exact", "", "V")]
    [InlineData("includes-covered", "", "")]
    [InlineData("includes-extension", "", "V,D")]
    [InlineData("key-order", "K,D", "")]
    [InlineData("key-prefix", "K,D", "")]
    [InlineData("direction-or-unknown", "", "")]
    [InlineData("filtered-or-unknown", "", "")]
    [InlineData("inactive", "", "")]
    [InlineData("special-index", "", "")]
    [InlineData("uniqueness-or-constraint", "Id", "")]
    public void ComparesIndexLayoutsWithoutDeclaringRedundancy(string relation, string keys, string include)
    {
        var source = Catalog();
        var first = source.Objects[0];
        var ordered = first.Indexes[1] with
        {
            Name = "IX_D_K", IndexId = 8, Columns = [new("D", 1, false, false), new("K", 2, false, false)]
        };
        source = source with { Objects = [first with { Indexes = [.. first.Indexes, ordered] }, .. source.Objects.Skip(1)] };
        var input = Proposal(keys == "" ? "K" : keys, include);
        var assessment = SchemaIndexReview.Review(Use(source, true), input, generate: true);
        Assert.Contains(assessment.Relations, row => row.Relation == relation);
        if (relation is "exact" or "includes-covered")
        {
            Assert.Null(assessment.Draft);
            Assert.Equal("schema-existing-index", assessment.HoldReason);
        }
        if (!keys.Contains("Id")) Assert.Contains("Id", assessment.ImplicitLocatorKeys);
        Assert.Null(assessment.IndexesComplete);
        Assert.DoesNotContain("DROP", assessment.Draft?.Sql ?? "", StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER", assessment.Draft?.Sql ?? "", StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void SeparatesEnvironmentAndColumnConflictsAndNameCollisions()
    {
        var input = Proposal("K", "V,D");
        Assert.Equal("name-only", SchemaIndexReview.Review(Use(), input).State);
        Assert.Null(SchemaIndexReview.Review(Use(), input, true).Draft);
        Assert.Equal("schema-version", SchemaIndexReview.Review(Use(confirmed: true), input with { Build = "15.0" }).HoldReason);
        Assert.Equal("schema-column", SchemaIndexReview.Review(Use(confirmed: true), Proposal("NotCollected", ""), true).HoldReason);
        Assert.Equal("schema-column-id", SchemaIndexReview.Review(Use(confirmed: true),
            input with { ColumnGroups = [new("EQUALITY", [new("K", 3)])] }).HoldReason);
        var result = SchemaIndexReview.Review(Use(confirmed: true), input, true);
        Assert.Contains("CREATE NONCLUSTERED INDEX ", result.Draft!.Sql);
        var create = result.Draft.Sql!.Split('\n').Single(line => line.StartsWith("CREATE ", StringComparison.Ordinal));
        var existingName = create.Split('[')[1].Split(']')[0];
        var source = Catalog();
        var first = source.Objects[0];
        source = source with { Objects = [first with { Indexes = [.. first.Indexes, first.Indexes[1] with { Name = existingName, IndexId = 20 }] }, .. source.Objects.Skip(1)] };
        Assert.Equal("schema-index-name", SchemaIndexReview.Review(Use(source, true), input, true).HoldReason);
    }

    [Theory]
    [InlineData(12, "nvarchar(500)", 1000, 900, 16, "declared-over-variable")]
    [InlineData(16, "nvarchar(500)", 1000, 1700, 32, "within-declared-limit")]
    [InlineData(16, "nchar(1000)", 2000, 1700, 32, "hard-limit")]
    [InlineData(16, "decimal(29,4)", 17, 1700, 32, "within-declared-limit")]
    [InlineData(16, "varchar(max)", null, 1700, 32, "unsupported-key")]
    public void ComputesDeclaredKeyByteBounds(int version, string type, int? bytes, int limit, int count, string status)
    {
        var source = SchemaInput.Import("ddl", $"USE SchemaLab; CREATE TABLE dbo.T (K {type} NULL);") with
        { ServerEnvironment = new($"{version}.0", version, 3) };
        var evaluation = SchemaIndexReview.Review(Use(source, true), Proposal("K", "") with { Build = $"{version}.0" }, true);
        Assert.Equal(bytes, evaluation.KeyBytes);
        Assert.Equal(limit, evaluation.KeyByteLimit);
        Assert.Equal(count, evaluation.KeyCountLimit);
        Assert.Equal(status, evaluation.KeyStatus);
        Assert.Equal(status is "hard-limit" or "unsupported-key", evaluation.Draft is null);
    }

    [Fact]
    public void ExportScriptUsesOnlySystemCatalogsAndVariableDeclarations()
    {
        using var reader = new StringReader(FileText("export-schema-metadata.sql"));
        var root = Assert.IsType<TSqlScript>(new TSql160Parser(true).Parse(reader, out var errors));
        Assert.True(errors.Count == 0, string.Join(", ", errors.Select(error => $"{error.Line}:{error.Column} {error.Message}")));
        var statements = root.Batches.SelectMany(item => item.Statements).ToArray();
        Assert.Collection(statements, item => Assert.IsType<DeclareVariableStatement>(item),
            item => Assert.IsType<DeclareVariableStatement>(item), item => Assert.IsType<SelectStatement>(item));
        var audit = new CatalogAudit();
        root.Accept(audit);
        Assert.NotEmpty(audit.Tables);
        Assert.All(audit.Tables, name => Assert.StartsWith("sys.", name, StringComparison.Ordinal));
        Assert.False(audit.SelectInto);
        Assert.Contains("sys.columns", audit.Tables);
        Assert.Contains("sys.index_columns", audit.Tables);
        Assert.Contains("sys.computed_columns", audit.Tables);
        Assert.Contains("sys.key_constraints", audit.Tables);
        Assert.Contains("sys.check_constraints", audit.Tables);
        Assert.Contains(("c.user_type_id", "declaredType.user_type_id"), audit.Equalities);
        Assert.Contains(("c.system_type_id", "baseType.system_type_id"), audit.Equalities);
        Assert.Contains(("baseType.user_type_id", "baseType.system_type_id"), audit.Equalities);
        Assert.Contains(("ic.object_id", "c.object_id"), audit.Equalities);
        Assert.Contains(("ic.column_id", "c.column_id"), audit.Equalities);
        Assert.Contains(("ic.index_id", "i.index_id"), audit.Equalities);
        Assert.Contains(("ic.object_id", "k.parent_object_id"), audit.Equalities);
    }

    [Fact]
    public async Task ApiPreservesOriginalDiagnosesAndRejectsBlockedRewriteWithoutSqlOrRawDiagnostics()
    {
        using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
            host.ConfigureLogging(log => log.ClearProviders()));
        using var client = factory.CreateClient();
        var eligible = Assert.Single(SqlAnalyzer.Analyze(NullTest, includeRewrites: true).Rewrites!, row => row.State == "eligible");
        var start = eligible.Range!.SourceStart;
        var length = eligible.Range.SourceLength;
        var raw = "USE SchemaLab; CREATE TABLE dbo.T(K varchar(20) NULL, [SCHEMA_PRIVATE_SENTINEL] int);";
        using var imported = await client.PostAsJsonAsync("/api/schema/import", new { kind = "ddl", text = raw });
        Assert.Equal(HttpStatusCode.OK, imported.StatusCode);
        var schema = Use(SchemaInput.Import("ddl", raw));
        using var initial = await client.PostAsJsonAsync("/api/analyze/rewrite", new
        { sql = NullTest, dialect = "tsql", pattern = eligible.Pattern, sourceStart = start, sourceLength = length });
        var legacy = (await initial.Content.ReadFromJsonAsync<JsonElement>()).Clone();
        Assert.Equal("passed", legacy.GetProperty("validation").GetString());
        Assert.False(legacy.TryGetProperty("schemaAssessment", out _));
        using var blocked = await client.PostAsJsonAsync("/api/analyze/rewrite", new
        { sql = NullTest, dialect = "tsql", pattern = eligible.Pattern, sourceStart = start, sourceLength = length, schema });
        var response = await blocked.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(response);
        Assert.Equal("schema-precondition", document.RootElement.GetProperty("reason").GetString());
        Assert.Equal(JsonValueKind.Null, document.RootElement.GetProperty("candidateSql").ValueKind);
        Assert.DoesNotContain("SCHEMA_PRIVATE_SENTINEL", response);
        using var invalid = await client.PostAsJsonAsync("/api/schema/import", new { kind = "ddl", text = "CREATE TABLE SCHEMA_PRIVATE_SENTINEL (" });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.DoesNotContain("SCHEMA_PRIVATE_SENTINEL", await invalid.Content.ReadAsStringAsync());
        var evidence = SchemaEvaluation.Analyze(NullTest, schema);
        Assert.Equal("SQL009", SqlAnalyzer.Analyze(NullTest, includeRewrites: true).Findings[Assert.Single(evidence.Diagnostics).FindingIndex].RuleId);
    }

    private static IndexDraftInput Proposal(string keys, string includes) =>
        new("SchemaLab", "dbo", "T", "16.0", [new("EQUALITY", keys.Split(',').Select(name => new IndexColumn(name, null)).ToArray()),
        .. (includes.Length == 0 ? [] : new[] { new IndexColumnGroup("INCLUDE", includes.Split(',').Select(name => new IndexColumn(name, null)).ToArray()) })]);

    private sealed class CatalogAudit : TSqlFragmentVisitor
    {
        public List<string> Tables { get; } = [];
        public List<(string Left, string Right)> Equalities { get; } = [];
        public bool SelectInto { get; private set; }
        public override void ExplicitVisit(NamedTableReference node) =>
            Tables.Add(string.Join('.', node.SchemaObject.Identifiers.Select(id => id.Value)));
        public override void ExplicitVisit(BooleanComparisonExpression node)
        {
            if (node is
                {
                    ComparisonType: BooleanComparisonType.Equals,
                    FirstExpression: ColumnReferenceExpression { MultiPartIdentifier: { } left },
                    SecondExpression: ColumnReferenceExpression { MultiPartIdentifier: { } right }
                })
                Equalities.Add((string.Join('.', left.Identifiers.Select(id => id.Value)),
                    string.Join('.', right.Identifiers.Select(id => id.Value))));
            base.ExplicitVisit(node);
        }
        public override void ExplicitVisit(SelectStatement node)
        {
            SelectInto |= node.Into is not null;
            base.ExplicitVisit(node);
        }
    }
}
