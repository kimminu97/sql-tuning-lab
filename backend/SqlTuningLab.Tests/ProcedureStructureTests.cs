using System.Text.Json;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using SqlTuningLab.Core;
using SqlTuningLab.Core.Structure;
using Xunit;

public class ProcedureStructureTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    public static TheoryData<string> GoldenIds => new()
    {
        "G01-utf16", "G02-dml-roles", "G03-procedure-branches", "G04-cte-scope", "G05-dynamic-and-unsupported"
    };

    [Theory]
    [MemberData(nameof(GoldenIds))]
    public void MatchesIndependentlyWrittenGoldenEvidence(string id)
    {
        using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory,
            "Fixtures", "Golden", "procedure-structure.json")));
        var expected = fixture.RootElement.EnumerateArray().Single(row => row.GetProperty("caseId").GetString() == id);
        var sql = expected.GetProperty("sql").GetString()!;
        var model = Analyze(sql);
        var nodes = model.Statements.ToDictionary(item => item.Key);
        var objects = model.Objects.ToDictionary(item => item.Key);
        string Name(string? key) => key is not null && objects.TryGetValue(key, out var item) ? item.Name ?? "?" : "?";
        int Statement(string? key) => key is not null ? nodes[key].LexicalOrder : 0;
        string Endpoint(string key) => nodes.TryGetValue(key, out var node) ? node.LexicalOrder.ToString() :
            key.StartsWith("result-", StringComparison.Ordinal) ? "result" :
            key.StartsWith("query-", StringComparison.Ordinal) ? "cte" : Name(key);
        void EqualSorted(string name, IEnumerable<string> actual) =>
            Assert.Equal(expected.GetProperty(name).EnumerateArray().Select(x => x.GetString()).Order(), actual.Order());

        Assert.Equal(expected.GetProperty("batches").GetInt32(), model.Scopes.Count(item => item.Kind == "batch"));
        Assert.Equal(expected.GetProperty("procedures").GetInt32(), model.Scopes.Count(item => item.Kind == "procedure"));
        Assert.Equal(expected.GetProperty("statements").EnumerateArray().Select(x => x.GetString()), model.Statements.Select(item => item.Kind));
        Assert.Equal(expected.GetProperty("parents").EnumerateArray().Select(x => x.GetInt32()),
            model.Statements.Select(item => Statement(item.ParentStatementKey)));
        Assert.Equal(expected.GetProperty("positions").EnumerateArray().Select(x => (x[0].GetInt32(), x[1].GetInt32())),
            model.Statements.Select(item => (item.Range.StartLine, item.Range.StartColumn)));
        foreach (var node in model.Statements)
            Assert.NotEmpty(sql.Substring(node.Range.SourceStart, node.Range.SourceLength).Trim());
        EqualSorted("refs", model.References.Select(refs => $"{Statement(refs.StatementKey)}:{Name(refs.ObjectKey)}:{refs.Role}"));
        EqualSorted("edges", model.Edges.Select(edge => $"{Statement(edge.StatementKey)}:{Endpoint(edge.From)}>{Endpoint(edge.To)}:{edge.Kind}"));
        EqualSorted("reviews", model.Reviews.Select(review => $"{review.Kind}:{Name(review.ObjectKey)}:{review.EvidenceCount}"));
        EqualSorted("holds", model.Objects.SelectMany(item => item.Flags.Select(flag => $"{item.Name ?? "?"}:{flag}")));
        if (expected.TryGetProperty("contexts", out var contexts))
            Assert.Equal(contexts.EnumerateArray().Select(x => string.Join('/', x.EnumerateArray().Select(y => y.GetString()))),
                model.Statements.Select(item => string.Join('/', item.Context.Select(frame => frame.Kind))));
        if (expected.TryGetProperty("scopes", out var scopes))
            foreach (var scope in scopes.EnumerateArray())
                Assert.Contains(model.Objects, item => $"{item.Kind}:{item.Name}:{item.ScopeKey}" == scope.GetString());
        var unsupported = expected.TryGetProperty("unsupported", out var codes)
            ? codes.EnumerateArray().Select(code => code.GetInt32()) : [];
        Assert.Equal(unsupported, model.Statements.Where(item => item.Role == "unsupported").Select(item => item.LexicalOrder));
    }

    [Theory]
    [InlineData("CREATE PROC dbo.p AS SELECT 1;", "CreateProcedureStatement")]
    [InlineData("ALTER PROCEDURE dbo.p AS SELECT 1;", "AlterProcedureStatement")]
    [InlineData("CREATE OR ALTER PROC dbo.p AS SELECT 1;", "CreateOrAlterProcedureStatement")]
    public void IdentifiesEachDefinition(string sql, string kind)
    {
        var model = Analyze(sql);
        var definition = model.Statements[0];
        Assert.Equal(kind, definition.Kind);
        Assert.Equal("container", definition.Role);
        Assert.Equal(definition.Key, model.Statements[1].ParentStatementKey);
        Assert.Equal(definition.ProcedureKey, model.Statements[1].ProcedureKey);
    }

    [Theory]
    [InlineData("SELECT s.Id FROM dbo.T AS s CROSS APPLY (SELECT x.Id FROM dbo.U AS x) AS a WHERE EXISTS (SELECT 1 FROM dbo.V AS b);", "[dbo].[V]", "read")]
    [InlineData("INSERT dbo.T VALUES (1);", "[dbo].[T]", "insert")]
    [InlineData("UPDATE dbo.T SET Id=1;", "[dbo].[T]", "update")]
    [InlineData("DELETE FROM dbo.T;", "[dbo].[T]", "delete")]
    [InlineData("MERGE dbo.T t USING dbo.S s ON t.Id=s.Id WHEN MATCHED THEN UPDATE SET t.Id=s.Id;", "[dbo].[T]", "merge")]
    [InlineData("SELECT o.Id FROM [linked].[Db].[dbo].[T] AS o;", "[linked].[Db].[dbo].[T]", "read")]
    [InlineData("SELECT Id FROM SampleDb..T;", "[SampleDb]..[T]", "read")]
    [InlineData("SELECT 1 FROM OPENQUERY([linked], 'SELECT PROCEDURE_PRIVATE_INNER') q;", "q", "read")]
    [InlineData("ALTER TABLE #t ADD x int;", "#t", "alter")]
    [InlineData("TRUNCATE TABLE #t;", "#t", "truncate")]
    [InlineData("UPDATE A SET Id=1 FROM dbo.T AS a;", "A", "update")]
    [InlineData("DELETE a FROM dbo.T AS a JOIN dbo.U AS a ON a.Id=1;", "a", "delete")]
    public void AssignsOnlyAstSupportedRoles(string sql, string name, string role)
    {
        var model = Analyze(sql);
        var target = Assert.Single(model.Objects, item => item.Name == name);
        Assert.Contains(model.References, item => item.ObjectKey == target.Key && item.Role == role);
        if (name is "A" or "a")
        {
            Assert.Equal("unresolved", target.Kind);
            Assert.Contains("target-alias-unconfirmed", target.Flags);
        }
    }

    [Fact]
    public void DoesNotMergeQualifiedNamesOrCaseAndCountsSelfJoinPositions()
    {
        var model = Analyze("SELECT a.Id FROM A.dbo.T AS a JOIN A.dbo.T AS b ON a.Id=b.Id JOIN B.dbo.T AS c ON a.Id=c.Id JOIN A.other.T AS d ON a.Id=d.Id; SELECT 1 FROM A.dbo.t;");
        Assert.Equal(4, model.Objects.Count);
        var repeated = Assert.Single(model.Reviews);
        Assert.Equal(("same-statement-read", 2), (repeated.Kind, repeated.EvidenceCount));
        Assert.Single(repeated.StatementKeys);
    }

    [Fact]
    public void KeepsTemporaryRolesAndUncertainLifetimes()
    {
        var model = Analyze("""
            CREATE TABLE #w(Id int PRIMARY KEY);
            CREATE INDEX ix ON #w(Id);
            INSERT #w VALUES (1);
            INSERT #w SELECT Id FROM dbo.Input;
            UPDATE #w SET Id=2;
            UPDATE #w SET Id=3;
            DELETE #w WHERE Id = 99;
            TRUNCATE TABLE #w;
            DROP TABLE IF EXISTS #w;
            CREATE TABLE #w(Id int);
            WHILE EXISTS(SELECT 1 FROM #w)
            BEGIN
              SELECT Id INTO ##shared FROM #w;
              BREAK;
            END;
            EXEC(N'SELECT 1 FROM #w');
            GO
            SELECT Id FROM #w;
            SELECT Id FROM #external;
            """);
        var temp = Assert.Single(model.Objects, item => item.Name == "#w");
        Assert.Equal("script", temp.ScopeKey);
        Assert.Contains("lifetime-uncertain", temp.Flags);
        Assert.Contains("dynamic-scope-uncertain", temp.Flags);
        Assert.Contains("conditional-definition", model.Objects.Single(item => item.Name == "##shared").Flags);
        Assert.Contains("external-possible", model.Objects.Single(item => item.Name == "#external").Flags);
        Assert.Equal(new[] { "create", "delete", "drop", "index", "insert", "read", "truncate", "update" },
            model.References.Where(item => item.ObjectKey == temp.Key).Select(item => item.Role).Distinct().Order());
        Assert.Equal(2, model.Reviews.Single(item => item.Kind == "temp-repeated-update").EvidenceCount);
        Assert.Contains(model.Statements, item => item.Flags.Contains("if-exists"));
    }

    [Fact]
    public void IsolatesTableVariablesAndRecognizesTableParameters()
    {
        var model = Analyze("""
            CREATE PROC dbo.r @p dbo.SampleList READONLY AS
            DECLARE @v TABLE (Id int PRIMARY KEY);
            DECLARE @s int;
            INSERT @v SELECT Id FROM @p;
            UPDATE @v SET Id = 4;
            SELECT @s=Id FROM @v;
            GO
            SELECT Id FROM @v;
            """);
        var parameter = Assert.Single(model.Objects, item => item.Kind == "table-parameter");
        Assert.Contains("parameter-type-unknown", parameter.Flags);
        Assert.Equal(2, model.Objects.Count(item => item.Name == "@v"));
        Assert.DoesNotContain(model.Objects, item => item.Name == "@s");
        var declared = Assert.Single(model.Objects, item => item.Name == "@v" && item.Columns is not null);
        Assert.Equal("Id", Assert.Single(declared.Columns!).Name);
        Assert.Equal(1, declared.Constraints);
        Assert.Contains("declaration-unconfirmed", model.Objects.Single(item => item.Name == "@v" && item.Columns is null).Flags);
        Assert.False(model.Statements[^2].PossibleResult);
        Assert.True(model.Statements[^1].PossibleResult);
    }

    [Fact]
    public void KeepsBranchAndExitEvidenceLexicalAndIncludesLoopWrites()
    {
        var model = Analyze("""
            BEGIN TRAN;
            BEGIN TRY
              WHILE 1=1
              BEGIN
                WHILE 2=2
                BEGIN
                  IF EXISTS (SELECT 1 FROM dbo.T) UPDATE dbo.T SET Id=0;
                  ELSE BEGIN CONTINUE; END
                  BREAK;
                END
                RETURN;
              END
            END TRY
            BEGIN CATCH
              ROLLBACK;
              THROW;
            END CATCH;
            GOTO ending;
            ending:
            COMMIT;
            """);
        var update = Assert.Single(model.Statements, item => item.Kind == "UpdateStatement");
        Assert.Equal(new[] { "try", "while", "while", "if" }, update.Context.Select(item => item.Kind));
        Assert.Equal(2, model.Reviews.Count(item => item.Kind == "loop-write"));
        var branch = Assert.Single(model.Statements, item => item.Kind == "IfStatement");
        Assert.NotNull(branch.Condition);
        Assert.Contains(model.References, item => item.StatementKey == branch.Key);
        Assert.Contains(model.Statements, item => item.Kind == "ContinueStatement" && item.Context.Last().Kind == "else");
        Assert.Contains(model.Statements, item => item.Kind == "ThrowStatement" && item.Context.Last().Kind == "catch");
        Assert.Contains(model.Statements, item => item.Kind == "GoToStatement" && item.Flags.Contains("flow-uncertain"));
        Assert.Contains(model.Statements, item => item.Kind == "ReturnStatement" && item.Flags.Contains("possible-exit"));
    }

    [Fact]
    public void CteRecursionAndForwardOrCaseVariantHoldDoNotBecomeBaseTableReads()
    {
        var model = Analyze("""
            WITH r AS (SELECT 1 AS Id UNION ALL SELECT Id+1 FROM r WHERE Id<5)
            SELECT Id FROM r;
            WITH c AS (SELECT Id FROM later), later AS (SELECT Id FROM dbo.T)
            SELECT Id FROM C;
            """);
        Assert.Contains("recursive-reference", model.Objects.Single(item => item.Name == "r").Flags);
        Assert.Contains(model.Objects, item => item.Kind == "unresolved" && item.Name == "later");
        Assert.Contains(model.Objects, item => item.Kind == "unresolved" && item.Name == "C");
        Assert.Single(model.References, item => model.Objects.Any(o => o.Name == "[dbo].[T]" && o.Key == item.ObjectKey));
    }

    [Fact]
    public void CursorsAndCallsDoNotClaimExecutionOrReadAnExecutableBody()
    {
        var model = Analyze("""
            DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT Id FROM dbo.Source;
            DECLARE g CURSOR GLOBAL FOR SELECT Id FROM dbo.Other;
            OPEN c;
            WHILE 1=1 BEGIN FETCH NEXT FROM c; BREAK; END;
            CLOSE c;
            DEALLOCATE c;
            GO
            OPEN GLOBAL g;
            FETCH FROM missing;
            EXEC dbo.[External] @p=N'PROCEDURE_PRIVATE_PARAMETER';
            EXEC (N'SELECT * FROM dbo.PROCEDURE_PRIVATE_DYNAMIC');
            EXEC (@sql);
            EXEC sys.sp_executesql N'SELECT * FROM dbo.PROCEDURE_PRIVATE_BODY';
            EXEC(N'SELECT ' + @sql);
            EXEC @proc;
            """);
        var cursor = Assert.Single(model.Objects, item => item.Kind == "cursor" && item.Name == "c");
        Assert.Equal(new[] { "Local", "FastForward" }, cursor.CursorOptions);
        Assert.Equal(new[] { "declare", "open", "fetch", "close", "deallocate" },
            model.References.Where(item => item.ObjectKey == cursor.Key).Select(item => item.Role));
        Assert.Contains(model.Objects, item => item.Name == "g" && item.ScopeKey == "script");
        Assert.Contains(model.Objects, item => item.Name == "missing" && item.Kind == "unresolved");
        Assert.Equal(new[] { "static", "dynamic-literal", "dynamic-expression", "sp-executesql", "dynamic-expression", "unresolved" },
            model.Statements.Where(item => item.CallKind is not null).Select(item => item.CallKind));
        Assert.DoesNotContain("PROCEDURE_PRIVATE_", JsonSerializer.Serialize(model));
        Assert.DoesNotContain(model.Statements.Where(item => item.Kind == "DeclareCursorStatement"), item => item.PossibleResult);
    }

    [Fact]
    public async Task PreservesLegacyJsonAndKeepsSourceAndArgumentsOutOfNewModelAndLogs()
    {
        var logger = new ExecutionPlanApiTests.RecordingLogger();
        await using var host = factory.WithWebHostBuilder(builder =>
            builder.ConfigureLogging(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(logger)));
        using var client = host.CreateClient();
        const string sql = "SELECT N'PROCEDURE_PRIVATE_VALUE'; SELECT * FROM dbo.T WHERE YEAR(CreatedAt)=2024; EXEC (N'PROCEDURE_PRIVATE_INNER');";
        using var legacy = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        using var expanded = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql", includeStructure = true });
        using var invalid = await client.PostAsJsonAsync("/api/analyze", new { sql = "SELECT FROM", dialect = "tsql", includeStructure = true });
        legacy.EnsureSuccessStatusCode();
        expanded.EnsureSuccessStatusCode();
        var text = await expanded.Content.ReadAsStringAsync();
        using var oldJson = JsonDocument.Parse(await legacy.Content.ReadAsStringAsync());
        using var newJson = JsonDocument.Parse(text);
        using var badJson = JsonDocument.Parse(await invalid.Content.ReadAsStringAsync());
        Assert.False(oldJson.RootElement.TryGetProperty("structure", out _));
        Assert.False(badJson.RootElement.TryGetProperty("structure", out _));
        Assert.True(newJson.RootElement.TryGetProperty("structure", out _));
        foreach (var field in oldJson.RootElement.EnumerateObject())
            Assert.Equal(field.Value.GetRawText(), newJson.RootElement.GetProperty(field.Name).GetRawText());
        Assert.DoesNotContain("PROCEDURE_PRIVATE_", text);
        Assert.DoesNotContain(logger.Messages, message => message.Contains("PROCEDURE_PRIVATE_"));
        Assert.NotEmpty(logger.Messages);
    }

    [Fact]
    public void ChoosesDeepestSerializableFindingOwnerAndExcludesContainersFromDuplicates()
    {
        var analysis = SqlAnalyzer.Analyze("CREATE PROC dbo.p AS BEGIN IF EXISTS(SELECT 1 FROM (SELECT * FROM dbo.B) AS q) SELECT * FROM dbo.A; END;", true);
        Assert.True(analysis.ParseSucceeded);
        var model = analysis.Structure!;
        Assert.Equal(new[] { 0, 1 }, model.Statements.SelectMany(item => item.FindingIndexes).Order());
        Assert.Equal(new[] { "IfStatement", "SelectStatement" },
            model.Statements.Where(item => item.FindingIndexes.Count > 0).Select(item => item.Kind));
    }

    [Fact]
    public void QualifiesIdentifiersAndDoesNotMatchAliasesFromNestedQueries()
    {
        var model = Analyze("""
            SELECT t.Id FROM [샘플].[스키마].[표] AS t JOIN "샘플"."스키마"."표" AS x ON t.Id=x.Id;
            UPDATE a SET Id=(SELECT MAX(a.Id) FROM dbo.InnerSource AS a) FROM dbo.OuterTarget AS a;
            SELECT Id FROM T;
            SELECT Id FROM dbo.T;
            """);
        var quoted = Assert.Single(model.Objects, item => item.Name == "[샘플].[스키마].[표]");
        Assert.Equal(2, model.References.Count(item => item.ObjectKey == quoted.Key));
        var update = Assert.Single(model.Statements, item => item.Kind == "UpdateStatement");
        Assert.Equal(new[] { "[Id]" }, update.ModifiedColumns);
        var target = model.Objects.Single(item => item.Key == model.References.Single(item => item.Role == "update").ObjectKey);
        Assert.Equal("[dbo].[OuterTarget]", target.Name);
        Assert.Contains(model.Objects, item => item.Name == "[T]" && item.Flags.Contains("binding-unconfirmed"));
        Assert.Contains(model.Objects, item => item.Name == "[dbo].[T]" && item.Flags.Contains("binding-unconfirmed"));
    }

    [Fact]
    public void HoldsCursorVariablesAndCaseAmbiguityWithoutFollowingArguments()
    {
        var model = Analyze("""
            DECLARE @c CURSOR;
            SET @c = CURSOR STATIC FOR SELECT Id FROM dbo.CursorSource;
            OPEN @c;
            DECLARE named CURSOR LOCAL FOR SELECT 1;
            DECLARE NAMED CURSOR LOCAL FOR SELECT 2;
            FETCH FROM named;
            """);
        Assert.Contains(model.Objects, item => item.Name == "[dbo].[CursorSource]");
        Assert.Equal(3, model.Objects.Count(item => item.Flags.Contains("cursor-binding-unconfirmed")));
        Assert.All(model.Reviews, item => Assert.False(item.IsPerformanceMeasured));
    }

    [Fact]
    public void DoesNotShareProcedureLocalDefinitionsAndCountsBatchesOnce()
    {
        var model = Analyze("""
            CREATE PROC dbo.FirstProc AS CREATE TABLE #scratch(Id int);
            GO
            ALTER PROC dbo.SecondProc AS SELECT Id FROM #scratch;
            GO
            SELECT 1;
            """);
        Assert.Equal(3, model.Scopes.Count(item => item.Kind == "batch"));
        Assert.Equal(2, model.Scopes.Count(item => item.Kind == "procedure"));
        Assert.Equal(2, model.Objects.Count(item => item.Name == "#scratch"));
        Assert.Single(model.Objects, item => item.Name == "#scratch" && item.Flags.Contains("external-possible"));
    }

    [Fact]
    public void DoesNotResolveCteNamesAcrossCollationDependentConflicts()
    {
        var model = Analyze("WITH p AS (SELECT 1 AS id), P AS (SELECT id FROM p) SELECT id FROM P;");
        Assert.Equal(2, model.Objects.Count(item => item.Kind == "cte" && item.Flags.Contains("duplicate-definition")));
        Assert.Equal(2, model.Objects.Count(item => item.Kind == "unresolved" && item.Flags.Contains("cte-binding")));
    }

    [Fact]
    public void KeepsAllRelationsAndPositionsNearInputLimit()
    {
        var sql = string.Concat(Enumerable.Range(1, 1000).Select(index => $"SELECT Id FROM dbo.Source{index};\r\n"))
            .PadRight(SqlAnalyzer.MaxLength - 1);
        var model = Analyze(sql);
        Assert.Equal(1000, model.Statements.Count);
        Assert.Equal(1000, model.Objects.Count);
        Assert.Equal(2000, model.Edges.Count);
        Assert.Equal(1000, model.Statements[^1].Range.StartLine);
    }

    private static ProcedureStructureAnalysis Analyze(string sql)
    {
        var result = SqlAnalyzer.Analyze(sql, includeStructure: true);
        Assert.True(result.ParseSucceeded, string.Join(", ", result.ParseErrors.Select(item => $"{item.Line}:{item.Column} {item.Message}")));
        return Assert.IsType<ProcedureStructureAnalysis>(result.Structure);
    }
}
