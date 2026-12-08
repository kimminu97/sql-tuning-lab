using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using SqlTuningLab.Core.Rewrites;
using SqlTuningLab.Core.Schema;
using Xunit;

public sealed class RewriteCandidateTests
{
    private sealed record Golden(string CaseId, string Sql, string RuleId, string Pattern,
        int? SourceStart, int? SourceLength, string? Expected, string[]? Requires, string? Reason);

    public static IEnumerable<object?[]> Cases()
    {
        var data = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "Golden", "rewrite-candidates.json"));
        foreach (var row in JsonSerializer.Deserialize<Golden[]>(data, new JsonSerializerOptions(JsonSerializerDefaults.Web))!)
            yield return [row.CaseId, row.Sql, row.RuleId, row.Pattern, row.SourceStart, row.SourceLength, row.Expected, row.Requires, row.Reason];
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void MatchesManuallyAuthoredPatterns(string id, string sql, string rule, string pattern,
        int? offset, int? length, string? expected, string[]? requirements, string? reason)
    {
        var analysis = Analyze(sql, id);
        var options = analysis.Rewrites!.Where(item => analysis.Findings[item.FindingIndex].RuleId == rule).ToArray();
        var eligible = options.Where(item => item.State == "eligible" && item.Pattern == pattern).ToArray();
        if (expected is null)
        {
            Assert.Empty(eligible);
            if (reason is not null) Assert.Contains(options, item => item.Reason == reason);
            return;
        }
        var option = Assert.Single(eligible);
        var range = Assert.IsType<RewriteRange>(option.Range);
        Assert.Equal(offset, range.SourceStart);
        Assert.Equal(length, range.SourceLength);
        var preview = Generate(sql, option);
        Assert.True(preview.Validation == "passed", $"{id} {preview.Reason}");
        Assert.False(preview.IsPerformanceMeasured);
        Assert.Equal("unverified", preview.Equivalence);
        Assert.Equal(sql.Substring(offset!.Value, length!.Value), preview.OriginalSql);
        Assert.Equal(expected, preview.CandidateSql);
        Assert.Equal(range, preview.Range);
        Assert.All(requirements!, code => Assert.Contains(preview.Preconditions, item => item.Code == code && item.Status == "unconfirmed"));
        using var reader = new StringReader(preview.CandidateStatement!);
        var script = Assert.IsType<TSqlScript>(new TSql160Parser(true).Parse(reader, out var errors));
        Assert.Empty(errors);
        var statement = Assert.Single(Assert.Single(script.Batches).Statements);
        if (pattern == "optional-null") Assert.IsType<IfStatement>(statement);
        else Assert.IsType<SelectStatement>(statement);
        if (id == "year-utf16") Assert.Equal((2, 36), (range.StartLine, range.StartColumn));
    }

    [Fact]
    public void MonthAndYearAlternativesOverlapWithoutComposingChanges()
    {
        const string sql = "SELECT Id FROM dbo.T WHERE YEAR(D)=2026 AND MONTH(D)=11;";
        var options = Analyze(sql).Rewrites!.Where(item => item.State == "eligible").ToArray();
        Assert.Equal(2, options.Length);
        Assert.All(options, option => Assert.True(option.OverlapsAnother));
        var year = Generate(sql, options.Single(option => option.Pattern == "year-range"));
        var month = Generate(sql, options.Single(option => option.Pattern == "month-range"));
        Assert.Contains("MONTH(D)=11", year.CandidateStatement);
        Assert.DoesNotContain("MONTH(D)", month.CandidateStatement);
    }

    [Fact]
    public void UsesOnlySelectedDuplicateRangeAndPreservesUntouchedUtf16Bytes()
    {
        const string sql = "SELECT N'한국🚀' AS Label FROM dbo.T WHERE YEAR(D)=2026 AND EXISTS\r\n(SELECT 1 FROM dbo.U WHERE YEAR(D)=2026);";
        var items = Analyze(sql).Rewrites!.Where(item => item.Pattern == "year-range").ToArray();
        Assert.Equal(2, items.Length);
        Assert.False(items[0].OverlapsAnother);
        Assert.NotEqual(items[0].QueryStart, items[1].QueryStart);
        var nested = Generate(sql, items[1]);
        Assert.Equal(2, nested.Range!.StartLine);
        Assert.Contains("WHERE YEAR(D)=2026 AND EXISTS\r\n", nested.CandidateStatement);
        Assert.Contains("WHERE (D >= '20260101' AND D < '20270101'))", nested.CandidateStatement);
        Assert.Contains("N'한국🚀'", nested.CandidateStatement);
        Assert.Equal("stale-or-unsupported", RewriteEngine.Generate(sql, "year-range", items[1].Range!.SourceStart + 1, 12).Reason);
    }

    [Fact]
    public void KeepsTopLevelAndSiblingsInBothOptionalBranches()
    {
        const string sql = "SELECT Id FROM dbo.T WHERE Flag=1 AND (@p IS NULL OR Id=@p) AND State=2 ORDER BY Id OFFSET 0 ROWS;";
        var candidate = Generate(sql, Assert.Single(Analyze(sql).Rewrites!, option => option.Pattern == "optional-null"));
        Assert.Equal("passed", candidate.Validation);
        Assert.Contains("WHERE Flag=1 AND State=2 ORDER BY Id OFFSET 0 ROWS;", candidate.CandidateSql);
        Assert.Contains("WHERE Flag=1 AND (Id=@p) AND State=2 ORDER BY Id OFFSET 0 ROWS;", candidate.CandidateSql);
    }

    [Theory]
    [InlineData("00010101", false, false)]
    [InlineData("17530101", true, false)]
    [InlineData("19000101", true, true)]
    [InlineData("20790605", true, true)]
    [InlineData("20790606", true, false)]
    public void ReportsDateTypeSpecificBoundaries(string day, bool dateTime, bool smallDateTime)
    {
        var sql = $"SELECT Id FROM dbo.T WHERE CAST(D AS date)='{day}';";
        var preview = Generate(sql, Assert.Single(Analyze(sql).Rewrites!));
        var requirement = Assert.Single(preview.Preconditions, item => item.Code == "RequiresColumnType");
        var types = requirement.Description.Split(" · ").Last().Split(", ");
        Assert.Contains("date", types);
        Assert.Contains("datetime2", types);
        Assert.Equal(dateTime, types.Contains("datetime"));
        Assert.Equal(smallDateTime, types.Contains("smalldatetime"));
        Assert.DoesNotContain("datetimeoffset", types);
    }

    [Theory]
    [InlineData("SELECT Id FROM dbo.T WHERE Id LIKE '%end';", "SQL003", "guidance")]
    [InlineData("SELECT DISTINCT Id FROM dbo.T;", "SQL006", "guidance")]
    [InlineData("SELECT * FROM dbo.T;", "SQL001", "guidance")]
    [InlineData("SELECT t.Id FROM dbo.T t JOIN dbo.U u ON CONVERT(int, t.Code)=u.Id;", "SQL007", "metadata")]
    [InlineData("SELECT Id FROM dbo.T WHERE CAST(Code AS int)>0 AND CAST(Code AS int)<50;", "SQL008", "metadata")]
    [InlineData("SELECT Id FROM dbo.T WHERE Qty+10=100;", "SQL010", "metadata")]
    [InlineData("SELECT Id FROM dbo.T WHERE Qty/3=4;", "SQL010", "metadata")]
    [InlineData("SELECT Id FROM dbo.T WHERE Code+'suffix'='xsuffix';", "SQL010", "metadata")]
    public void KeepsMetadataAndBusinessDecisionsSeparate(string sql, string rule, string state)
    {
        var result = Analyze(sql);
        var item = Assert.Single(result.Rewrites!, option => result.Findings[option.FindingIndex].RuleId == rule);
        Assert.Equal(state, item.State);
        Assert.Null(item.Range);
    }

    private static RewritePreview Generate(string sql, RewriteOption option) =>
        RewriteEngine.Generate(sql, option.Pattern, option.Range!.SourceStart, option.Range.SourceLength);
    private static AnalysisResult Analyze(string sql, string? id = null)
    {
        var result = SqlAnalyzer.Analyze(sql, includeRewrites: true);
        Assert.True(result.ParseSucceeded, id + " " + string.Join(", ", result.ParseErrors));
        return result;
    }
}

public sealed class RewriteApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task HoldsKnownNullableWithPartialSchemaRegardlessOfClientAssessment()
    {
        const string marker = "REWRITE_PRIVATE_OUTER";
        const string ddl = "CREATE TABLE dbo.REWRITE_PRIVATE_OUTER(K int NULL);";
        const string edit = "A.K NOT IN (SELECT B.K FROM dbo.B B)";
        const string sql = "SELECT A.K FROM dbo.REWRITE_PRIVATE_OUTER A WHERE " + edit + ";";
        var schema = new SchemaUse(SchemaInput.Import("ddl", ddl), DefaultSchema: "dbo");
        var logger = new ExecutionPlanApiTests.RecordingLogger();
        await using var host = factory.WithWebHostBuilder(builder =>
            builder.ConfigureLogging(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(logger)));
        using var client = host.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/analyze/rewrite", new
        {
            sql, dialect = "tsql", pattern = "not-in-exists", schema,
            sourceStart = sql.IndexOf(edit, StringComparison.Ordinal), sourceLength = edit.Length,
            schemaAssessment = new { state = "satisfied" }
        });
        response.EnsureSuccessStatusCode();
        var result = Assert.IsType<RewritePreview>(await response.Content.ReadFromJsonAsync<RewritePreview>());
        Assert.Equal("schema-precondition", result.Reason);
        Assert.Null(result.CandidateSql);
        Assert.Null(result.CandidateStatement);
        var check = Assert.Single(result.SchemaAssessment!.Requirements, row => row.Code == "RequiresNonNullableOperand");
        Assert.Equal("not-satisfied", check.State);
        Assert.Equal("possible-null", check.Reason);
        Assert.DoesNotContain(logger.Messages, message => message.Contains(marker, StringComparison.Ordinal));
    }

    [Fact]
    public async Task RechecksTheSuppliedStatementAndExactPatternRange()
    {
        const string first = "SELECT Id FROM dbo.FirstT WHERE YEAR(D)=2026;";
        const string second = "SELECT Id FROM dbo.SecondT WHERE YEAR(D)=2026;";
        const string edit = "YEAR(D)=2026";
        const string sql = first + "\r\nGO\r\n" + second;
        var start = sql.LastIndexOf(edit, StringComparison.Ordinal);
        using var client = factory.CreateClient();

        var valid = await Request(sql, "year-range", start, edit.Length);
        Assert.Equal("passed", valid.Validation);
        Assert.Equal(second, valid.OriginalStatement);
        Assert.Equal(start, valid.Range!.SourceStart);
        Assert.DoesNotContain("FirstT", valid.CandidateStatement);

        var changed = sql[..start] + "MONTH(D)=1;";
        foreach (var rejected in new[]
        {
            await Request(sql, "or-in", start, edit.Length),
            await Request(sql, "year-range", start + 1, edit.Length - 1),
            await Request(sql, "year-range", start, edit.Length - 1),
            await Request(changed, "year-range", start, "MONTH(D)=1".Length)
        })
        {
            Assert.Equal("stale-or-unsupported", rejected.Reason);
            Assert.Null(rejected.CandidateStatement);
        }

        async Task<RewritePreview> Request(string source, string pattern, int offset, int length)
        {
            using var response = await client.PostAsJsonAsync("/api/analyze/rewrite", new
            {
                sql = source, dialect = "tsql", pattern, sourceStart = offset, sourceLength = length
            });
            response.EnsureSuccessStatusCode();
            return Assert.IsType<RewritePreview>(await response.Content.ReadFromJsonAsync<RewritePreview>());
        }
    }

    [Fact]
    public async Task KeepsTheLegacyResponseAndUsesOnlyExplicitLocalPreview()
    {
        var logger = new ExecutionPlanApiTests.RecordingLogger();
        await using var host = factory.WithWebHostBuilder(builder =>
            builder.ConfigureLogging(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(logger)));
        using var client = host.CreateClient();
        const string name = "REWRITE_PRIVATE_IDENTIFIER";
        const string sql = "SELECT Id FROM dbo.Sample WHERE ISNULL(REWRITE_PRIVATE_IDENTIFIER,0)=0;";
        using var legacy = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql" });
        using var analysis = await client.PostAsJsonAsync("/api/analyze", new { sql, dialect = "tsql", includeRewrites = true });
        legacy.EnsureSuccessStatusCode();
        analysis.EnsureSuccessStatusCode();
        using var oldJson = JsonDocument.Parse(await legacy.Content.ReadAsStringAsync());
        var raw = await analysis.Content.ReadAsStringAsync();
        using var newJson = JsonDocument.Parse(raw);
        foreach (var field in oldJson.RootElement.EnumerateObject())
            Assert.Equal(field.Value.GetRawText(), newJson.RootElement.GetProperty(field.Name).GetRawText());
        Assert.False(oldJson.RootElement.TryGetProperty("rewrites", out _));
        Assert.DoesNotContain(name, raw);
        var range = newJson.RootElement.GetProperty("rewrites")[0].GetProperty("range");
        using var preview = await client.PostAsJsonAsync("/api/analyze/rewrite", new { sql, dialect = "tsql",
            pattern = "isnull-int", sourceStart = range.GetProperty("sourceStart").GetInt32(),
            sourceLength = range.GetProperty("sourceLength").GetInt32(), candidateSql = "DROP TABLE dbo.Sample;" });
        preview.EnsureSuccessStatusCode();
        var content = await preview.Content.ReadAsStringAsync();
        Assert.Contains(name, content);
        Assert.DoesNotContain("DROP TABLE", content);
        Assert.Contains("\"validation\":\"passed\"", content);
        Assert.DoesNotContain(logger.Messages, message => message.Contains(name, StringComparison.Ordinal));
    }

    [Fact]
    public async Task RejectsInvalidSyntaxAndBoundsWithoutEchoingTheRequest()
    {
        using var client = factory.CreateClient();
        using var invalid = await client.PostAsJsonAsync("/api/analyze/rewrite",
            new { sql = "SELECT FROM REWRITE_PRIVATE_MARKER;", dialect = "tsql", pattern = "year-range", sourceStart = 7, sourceLength = 4 });
        invalid.EnsureSuccessStatusCode();
        var payload = await invalid.Content.ReadAsStringAsync();
        Assert.Contains("source-syntax", payload);
        Assert.DoesNotContain("REWRITE_PRIVATE_MARKER", payload);
        using var oversized = await client.PostAsJsonAsync("/api/analyze/rewrite",
            new { sql = new string('x', 200_001), dialect = "tsql", pattern = "year-range", sourceStart = 7, sourceLength = 4 });
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, oversized.StatusCode);
    }
}
