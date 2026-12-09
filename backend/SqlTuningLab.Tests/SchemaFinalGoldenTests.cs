using System.Text.Json.Nodes;
using SqlTuningLab.Core;
using SqlTuningLab.Core.Rewrites;
using SqlTuningLab.Core.Schema;
using Xunit;

public sealed class SchemaFinalGoldenTests
{
    private const string Ddl = """
        USE Lab;
        CREATE TABLE dbo.A (Id int NOT NULL, K int NOT NULL);
        CREATE TABLE dbo.B (Id int NOT NULL, V varchar(20) NULL);
        CREATE TABLE dbo.C (Id int NOT NULL, K varchar(20) NULL);
        """;

    public static TheoryData<string, string, string, string, string?, string?> Bindings => new()
    {
        // The expected range must select the ISNULL operand, with exactly one matching pattern.
        { "direct", "", "SELECT 1 FROM dbo.A WHERE ISNULL(K,0)=0", "bound", "int", "not-null" },
        { "alias-name-hidden", "", "SELECT 1 FROM dbo.A a WHERE ISNULL(A.K,0)=0", "ambiguous", null, null },
        { "alias-name-hidden-3part", "", "SELECT 1 FROM dbo.A x WHERE ISNULL(dbo.A.K,0)=0", "unknown-context", null, null },
        { "one-known-column", "", "SELECT 1 FROM dbo.A x JOIN dbo.B y ON x.Id=y.Id WHERE ISNULL(K,0)=0", "bound", "int", "not-null" },
        { "one-unknown-relation", "", "SELECT 1 FROM dbo.A x JOIN dbo.Unrecorded y ON 1=1 WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "two-known-columns", "", "SELECT 1 FROM dbo.A x JOIN dbo.C y ON x.Id=y.Id WHERE ISNULL(K,0)=0", "ambiguous", null, null },
        { "accent-same-scope", "", "SELECT 1 FROM dbo.A [Cafe] JOIN dbo.C [Café] ON 1=1 WHERE ISNULL([Cafe].K,0)=0", "ambiguous", null, null },
        { "width-same-scope", "", "SELECT 1 FROM dbo.A [X] JOIN dbo.C [Ｘ] ON 1=1 WHERE ISNULL([X].K,0)=0", "ambiguous", null, null },
        { "kana-same-scope", "", "SELECT 1 FROM dbo.A [かな] JOIN dbo.C [カナ] ON 1=1 WHERE ISNULL([かな].K,0)=0", "ambiguous", null, null },
        { "accent-inner-shadow", "", "SELECT 1 FROM dbo.A [Cafe] WHERE EXISTS (SELECT 1 FROM dbo.C [Café] WHERE ISNULL([Cafe].K,0)=0)", "ambiguous", null, null },
        { "ordinary-shadow", "", "SELECT 1 FROM dbo.A x WHERE EXISTS (SELECT 1 FROM dbo.C x WHERE ISNULL(x.K,0)=0)", "bound", "varchar", "possible" },
        { "implicit-outer", "", "SELECT 1 FROM dbo.A x WHERE EXISTS (SELECT 1 FROM dbo.B y WHERE ISNULL(K,0)=0)", "bound", "int", "not-null" },
        { "implicit-inner", "", "SELECT 1 FROM dbo.A x WHERE EXISTS (SELECT 1 FROM dbo.C y WHERE ISNULL(K,0)=0)", "bound", "varchar", "possible" },
        { "implicit-inner-missing", "", "SELECT 1 FROM dbo.A x WHERE EXISTS (SELECT 1 FROM dbo.Missing y WHERE ISNULL(K,0)=0)", "not-recorded", null, null },
        { "implicit-outer-no-from", "", "SELECT 1 FROM dbo.A x WHERE EXISTS (SELECT 1 WHERE ISNULL(K,0)=0)", "bound", "int", "not-null" },
        { "ordinary-derived-outer-name", "", "SELECT 1 FROM dbo.A x JOIN (SELECT 1 j FROM dbo.B WHERE ISNULL(x.K,0)=0) z ON 1=1", "unknown-context", null, null },
        { "ordinary-derived-implicit-outer", "", "SELECT 1 FROM dbo.A x JOIN (SELECT 1 j FROM dbo.B WHERE ISNULL(K,0)=0) z ON 1=1", "not-recorded", null, null },
        { "lateral-current-input", "", "SELECT 1 FROM dbo.A x CROSS APPLY (SELECT 1 AS j WHERE ISNULL(x.K,0)=0) z", "bound", "int", "not-null" },
        { "lateral-later-input", "", "SELECT 1 FROM dbo.A x CROSS APPLY (SELECT 1 AS j WHERE ISNULL(y.K,0)=0) z JOIN dbo.C y ON 1=1", "unknown-context", null, null },
        { "lateral-projection", "", "SELECT 1 FROM dbo.A x CROSS APPLY (SELECT x.K AS code) z WHERE ISNULL(z.code,0)=0", "bound", "int", "not-null" },
        { "outer-apply-projection", "", "SELECT 1 FROM dbo.A x OUTER APPLY (SELECT x.K AS code) z WHERE ISNULL(z.code,0)=0", "bound", "int", "possible" },
        { "left", "", "SELECT 1 FROM dbo.A x LEFT JOIN dbo.C y ON 1=1 WHERE ISNULL(x.K,0)=0", "bound", "int", "not-null" },
        { "right", "", "SELECT 1 FROM dbo.A x RIGHT JOIN dbo.C y ON 1=1 WHERE ISNULL(x.K,0)=0", "bound", "int", "possible" },
        { "full", "", "SELECT 1 FROM dbo.A x FULL JOIN dbo.C y ON 1=1 WHERE ISNULL(x.K,0)=0", "bound", "int", "possible" },
        { "nested", "", "SELECT 1 FROM dbo.B z LEFT JOIN (dbo.A x JOIN dbo.C y ON 1=1) ON 1=1 WHERE ISNULL(x.K,0)=0", "bound", "int", "possible" },
        { "no-null-upgrade", "", "SELECT 1 FROM dbo.B z LEFT JOIN dbo.A x ON 1=1 WHERE x.K IS NOT NULL AND ISNULL(x.K,0)=0", "bound", "int", "possible" },
        { "cte-list", "", "WITH x(code) AS (SELECT K FROM dbo.A), y(code2) AS (SELECT code FROM x) SELECT 1 FROM y WHERE ISNULL(y.code2,0)=0", "bound", "int", "not-null" },
        { "projection-list", "", "SELECT 1 FROM (SELECT K FROM dbo.A) x(code) WHERE ISNULL(x.code,0)=0", "bound", "int", "not-null" },
        { "projection-variant", "", "SELECT 1 FROM (SELECT K AS [Cafe], Id AS [Café] FROM dbo.A) x WHERE ISNULL(x.[Cafe],0)=0", "unsupported", null, null },
        { "cte-variant", "", "WITH [Cafe] AS (SELECT K FROM dbo.A), [Café] AS (SELECT K FROM dbo.C) SELECT 1 FROM [Cafe] x WHERE ISNULL(x.K,0)=0", "unsupported", null, null },
        { "set-projection", "", "SELECT 1 FROM (SELECT K FROM dbo.A UNION ALL SELECT K FROM dbo.C) x WHERE ISNULL(x.K,0)=0", "unsupported", null, null },
        { "derived-expression", "", "SELECT 1 FROM (SELECT K+1 AS K FROM dbo.A) x WHERE ISNULL(x.K,0)=0", "unsupported", null, null },
        { "object-variant", "CREATE TABLE dbo.[Café](K varchar(20)); CREATE TABLE dbo.[Cafe](K int NOT NULL);", "SELECT 1 FROM dbo.[Cafe] WHERE ISNULL(K,0)=0", "ambiguous", null, null },
        { "column-variant", "CREATE TABLE dbo.T([Cafe] int NOT NULL, [Café] varchar(20));", "SELECT 1 FROM dbo.T WHERE ISNULL([Cafe],0)=0", "ambiguous", null, null },
        { "schema-variant", "CREATE TABLE [Cafe].T(K int NOT NULL); CREATE TABLE [Café].T(K varchar(20));", "SELECT 1 FROM [Cafe].T WHERE ISNULL(K,0)=0", "ambiguous", null, null },
        { "database-variant", "CREATE TABLE dbo.T(K int NOT NULL); USE [Láb]; CREATE TABLE dbo.T(K varchar(20));", "SELECT 1 FROM Lab.dbo.T WHERE ISNULL(K,0)=0", "ambiguous", null, null },
        { "explicit-other-db", "USE OtherDb; CREATE TABLE dbo.A(K varchar(20));", "SELECT 1 FROM OtherDb.dbo.A WHERE ISNULL(K,0)=0", "bound", "varchar", "unknown" },
        { "cross-db-omitted-schema", "USE OtherDb; CREATE TABLE dbo.A(K int NOT NULL);", "SELECT 1 FROM OtherDb..A WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "remote", "", "SELECT 1 FROM Remote.Lab.dbo.A WHERE ISNULL(K,0)=0", "unsupported", null, null },
        { "quoted-dot", "CREATE TABLE [o. b].[x]]한😀]([k.y] int NOT NULL);", "SELECT 1 FROM [o. b].[x]]한😀] x WHERE ISNULL(x.[k.y],0)=0", "bound", "int", "not-null" },
        { "case-variant-alter", "ALTER TABLE dbo.a ALTER COLUMN K varchar(20);", "SELECT 1 FROM dbo.A WHERE ISNULL(K,0)=0", "unsupported", null, null },
        { "unqualified-alter", "ALTER TABLE A ALTER COLUMN K varchar(20);", "SELECT 1 FROM dbo.A WHERE ISNULL(K,0)=0", "unsupported", null, null },
        { "case-variant-drop", "DROP TABLE dbo.a;", "SELECT 1 FROM dbo.A WHERE ISNULL(K,0)=0", "unsupported", null, null },
        { "duplicate-conflict-after-alter", "CREATE TABLE dbo.A (Id int); ALTER TABLE dbo.A ALTER COLUMN K varchar(20);", "SELECT 1 FROM dbo.A WHERE ISNULL(K,0)=0", "conflict", null, null },
        { "local-go", "", "CREATE TABLE #R(K int NOT NULL);\nGO\nSELECT 1 FROM #R WHERE ISNULL(K,0)=0;", "bound", "int", "not-null" },
        { "local-drop-recreate", "", "CREATE TABLE #R(K int NOT NULL); DROP TABLE #R; CREATE TABLE #R(K varchar(20)); SELECT 1 FROM #R WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "local-conditional", "", "IF @p=1 CREATE TABLE #R(K int NOT NULL); SELECT 1 FROM #R WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "local-variant", "", "CREATE TABLE [#Cafe](K int NOT NULL); CREATE TABLE [#Café](K varchar(20)); SELECT 1 FROM [#Cafe] WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "remote-local-name", "", "CREATE TABLE #R(K int NOT NULL); SELECT 1 FROM Remote.tempdb.dbo.#R WHERE ISNULL(K,0)=0", "unsupported", null, null },
        { "global-temp", "", "CREATE TABLE ##R(K int NOT NULL); SELECT 1 FROM ##R WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "table-variable-go", "", "DECLARE @r TABLE(K int NOT NULL);\nGO\nSELECT 1 FROM @r WHERE ISNULL(K,0)=0", "unknown-context", null, null },
        { "tvp-kind-separate", "CREATE TABLE dbo.R(K varchar(20)); CREATE TYPE dbo.R AS TABLE(K int NOT NULL);", "CREATE PROCEDURE dbo.P @r dbo.R READONLY AS SELECT 1 FROM @r WHERE ISNULL(K,0)=0", "bound", "int", "not-null" },
    };

    [Theory]
    [MemberData(nameof(Bindings))]
    public void MatchesIndependentColumnAndNullExpectations(string id, string added, string sql, string state,
        string? type, string? nullable)
    {
        var schema = new SchemaUse(SchemaInput.Import("ddl", Ddl + "\n" + added), "Lab", "dbo");
        CheckBinding(id, sql, schema, state, type, nullable);
    }

    [Theory]
    [InlineData("provided", "bound")]
    [InlineData("partial", "unknown-context")]
    [InlineData("missing", "unknown-context")]
    public void MissingColumnInAPartialCatalogCannotProveUniqueness(string coverage, string state)
    {
        var file = Catalog();
        file["coverage"]!["columns"] = coverage;
        const string sql = "SELECT 1 FROM dbo.T x JOIN dbo.OnlyId y ON x.Id=y.Id WHERE ISNULL(K,0)=0";
        var obj = file["objects"]!.AsArray();
        var clone = obj[0]!.DeepClone();
        clone["name"] = "OnlyId";
        clone["objectId"] = 999;
        var id = clone["columns"]!.AsArray()[0]!.DeepClone();
        clone["columns"] = new JsonArray(id);
        clone["indexes"] = new JsonArray();
        clone["constraints"] = new JsonArray();
        obj.Add(clone);
        CheckBinding(coverage, sql, Load(file), state, state == "bound" ? "int" : null, state == "bound" ? "not-null" : null);
    }

    [Theory]
    [InlineData("alias-flag")]
    [InlineData("primary-key-nullable")]
    [InlineData("duplicate-column-id")]
    [InlineData("duplicate-object-id")]
    [InlineData("null-array")]
    [InlineData("unknown-version")]
    [InlineData("excess-scale")]
    [InlineData("constraint-index")]
    public void RejectsInconsistentCatalogSnapshots(string fault)
    {
        var file = Catalog();
        var table = file["objects"]![0]!;
        var col = table["columns"]![0]!;
        switch (fault)
        {
            case "alias-flag": col["type"]!["name"] = "DifferentName"; break;
            case "primary-key-nullable": col["nullable"] = true; break;
            case "duplicate-column-id": table["columns"]![1]!["columnId"] = 1; break;
            case "duplicate-object-id": file["objects"]![1]!["objectId"] = 100; break;
            case "null-array": table["columns"] = null; break;
            case "unknown-version": file["schemaVersion"] = 2; break;
            case "excess-scale":
                col["type"] = JsonNode.Parse("""{"name":"decimal","systemName":"decimal","alias":false,"maxLength":5,"precision":8,"scale":9}""");
                break;
            case "constraint-index": table["constraints"]![0]!["indexId"] = 8000; break;
        }
        Assert.Throws<SchemaInputException>(() => Load(file));
    }

    [Theory]
    [InlineData("float(0)")]
    [InlineData("float(54)")]
    [InlineData("varchar(999999999999998)")]
    [InlineData("nvarchar(2147483649)")]
    [InlineData("decimal(10,11)")]
    [InlineData("time(8)")]
    public void RejectsInvalidDdlParametersRatherThanFallingBackToDefaults(string type) =>
        Assert.Throws<SchemaInputException>(() => SchemaInput.Import("ddl", $"CREATE TABLE dbo.T (K {type});"));

    [Theory]
    [InlineData("CREATE TYPE dbo.AliasInt FROM int NOT NULL;\nGO\nCREATE TABLE dbo.T(K dbo.AliasInt);", true)]
    [InlineData("CREATE TABLE dbo.T(K int);", false)]
    public void KeepsKnownScalarAliasOutOfBuiltinRewriteEvenWithItsIndependentDeclaration(string ddl, bool alias)
    {
        const string sql = "SELECT 1 FROM dbo.T WHERE ISNULL(K,0)=0";
        var schema = new SchemaUse(SchemaInput.Import("ddl", ddl), DefaultSchema: "dbo");
        var assessment = Assert.Single(SchemaEvaluation.Analyze(sql, schema).Candidates);
        var requirement = Assert.Single(assessment.Requirements, item => item.Code == "RequiresColumnType");
        Assert.Equal(alias, Assert.Single(requirement.Evidence).Type?.Alias);
        Assert.Equal(alias ? "not-satisfied" : "satisfied", requirement.State);
        var preview = RewriteEngine.Generate(sql, assessment.Pattern, assessment.SourceStart, assessment.SourceLength, schema);
        Assert.Equal(alias ? "schema-precondition" : null, preview.Reason);
        Assert.Equal(alias, preview.CandidateSql is null);
        Assert.Equal(alias, preview.CandidateStatement is null);
    }

    [Fact]
    public void DistinguishesDeclaredKeysAndNullabilityFromCheckAndUnique()
    {
        const string ddl = """
            CREATE TABLE dbo.T (Id int, K int, Qty int NULL CHECK (Qty >= 0),
                Code int NULL DEFAULT (0), CONSTRAINT PK_T PRIMARY KEY NONCLUSTERED (Id, K),
                CONSTRAINT UQ_T UNIQUE (Qty, Code));
            CREATE UNIQUE INDEX IX_Filter ON dbo.T (Qty) WHERE Qty IS NOT NULL;
            """;
        var model = Assert.Single(SchemaInput.Import("ddl", ddl).Objects);
        Assert.All(model.Columns.Take(2), col =>
        {
            Assert.False(col.Nullable);
            Assert.Equal("primary-key", col.NullEvidence);
        });
        Assert.All(model.Columns.Skip(2), col => Assert.True(col.Nullable));
        Assert.Equal(new[] { "Id", "K" }, Assert.Single(model.Constraints, row => row.Kind == "primary-key").Columns);
        Assert.Equal(new[] { "Qty", "Code" }, Assert.Single(model.Constraints, row => row.Kind == "unique").Columns);
        Assert.Null(Assert.Single(model.Constraints, row => row.Kind == "check").NotTrusted);
        Assert.Equal("Qty >= 0", Assert.Single(model.Constraints, row => row.Kind == "check").Definition);
        Assert.True(Assert.Single(model.Indexes, row => row.Name == "IX_Filter").Filtered);
    }

    [Fact]
    public void SameObjectIdInDifferentDatabasesRetainsDistinctTypeAndNull()
    {
        var file = Catalog();
        file["databases"]!.AsArray().Add(JsonNode.Parse("""{"name":"OtherDb","collation":null,"compatibilityLevel":160,"oppo":null}"""));
        var other = file["objects"]![0]!.DeepClone();
        other["database"] = "OtherDb";
        var column = other["columns"]![1]!;
        column["type"] = JsonNode.Parse("""{"name":"varchar","systemName":"varchar","alias":false,"maxLength":20,"precision":0,"scale":0}""");
        other["constraints"] = new JsonArray();
        column["nullable"] = true;
        file["objects"]!.AsArray().Add(other);
        var scope = Load(file);
        CheckBinding("original", "SELECT 1 FROM SchemaLab.dbo.T WHERE ISNULL(K,0)=0", scope, "bound", "int", "not-null");
        CheckBinding("other", "SELECT 1 FROM OtherDb.dbo.T WHERE ISNULL(K,0)=0", scope, "bound", "varchar", "possible");
    }

    [Theory]
    [InlineData("tinyint",1)] [InlineData("smallint",2)] [InlineData("int",4)] [InlineData("bigint",8)]
    [InlineData("varchar(20)",20)] [InlineData("nvarchar(20)",40)] [InlineData("char(10)",10)] [InlineData("nchar(10)",20)]
    [InlineData("binary(16)",16)] [InlineData("varbinary(100)",100)] [InlineData("uniqueidentifier",16)]
    [InlineData("date",3)] [InlineData("datetime",8)] [InlineData("smalldatetime",4)]
    [InlineData("decimal(9,9)",5)] [InlineData("numeric(10,0)",9)] [InlineData("decimal(19,2)",9)]
    [InlineData("decimal(20,0)",13)] [InlineData("decimal(28,4)",13)] [InlineData("decimal(29,10)",17)]
    [InlineData("decimal(38,0)",17)] [InlineData("decimal",9)]
    [InlineData("datetime2(0)",6)] [InlineData("datetime2(2)",6)] [InlineData("datetime2(3)",7)]
    [InlineData("datetime2(4)",7)] [InlineData("datetime2(5)",8)] [InlineData("datetime2(7)",8)]
    [InlineData("time(2)",3)] [InlineData("time(4)",4)] [InlineData("time(7)",5)]
    [InlineData("datetimeoffset(2)",8)] [InlineData("datetimeoffset(4)",9)] [InlineData("datetimeoffset(7)",10)]
    [InlineData("varchar(max)",-1)] [InlineData("nvarchar(max)",-1)] [InlineData("varbinary(max)",-1)]
    [InlineData("varchar",1)] [InlineData("nvarchar",2)] [InlineData("float(24)",4)] [InlineData("float(25)",8)]
    public void PreservesIndependentlyCalculatedByteLength(string type, int bytes)
    {
        var model = SchemaInput.Import("ddl", $"CREATE TABLE dbo.T (K {type});");
        Assert.Equal(bytes, Assert.Single(Assert.Single(model.Objects).Columns).Type.MaxLength);
    }

    private static void CheckBinding(string id, string sql, SchemaUse schema, string state, string? type, string? nullable)
    {
        var analysis = SqlAnalyzer.Analyze(sql, includeRewrites: true);
        var selected = Assert.Single(analysis.Rewrites!, item => item.Pattern == "isnull-int" && item.State == "eligible");
        var range = Assert.IsType<RewriteRange>(selected.Range);
        var assessed = Assert.Single(SchemaEvaluation.Analyze(sql, schema).Candidates,
            item => item.Pattern == "isnull-int" && item.SourceStart == range.SourceStart);
        var binding = Assert.Single(Assert.Single(assessed.Requirements, item => item.Code == "RequiresObjectBinding").Evidence);
        Assert.True(state == binding.State, $"{id}: expected {state}, got {binding.State}");
        Assert.Equal(type, binding.Type?.SystemName);
        if (nullable is not null) Assert.Equal(nullable, binding.EffectiveNull);
        var typeState = Assert.Single(assessed.Requirements, item => item.Code == "RequiresColumnType").State;
        Assert.Equal(state == "bound" ? type == "int" ? "satisfied" : "not-satisfied" :
            state == "conflict" ? "conflicting-evidence" : "unknown", typeState);
        var preview = RewriteEngine.Generate(sql, selected.Pattern, range.SourceStart, range.SourceLength, schema);
        Assert.Equal(typeState is "not-satisfied" or "conflicting-evidence", preview.CandidateSql is null);
        Assert.Equal("unverified", preview.Equivalence);
    }

    private static JsonNode Catalog() => JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory,
        "Fixtures", "Golden", "schema-metadata.json")))!;

    private static SchemaUse Load(JsonNode file) => new(SchemaInput.Import("json", file.ToJsonString()),
        "SchemaLab", "dbo");
}
