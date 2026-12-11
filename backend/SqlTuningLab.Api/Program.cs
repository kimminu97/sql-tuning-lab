using System.Text.Json;
using System.Text.Json.Serialization;
using SqlTuningLab.Core;

#if WINDOWS_LOCAL_PACKAGE
return await WindowsLocalPackage.RunAsync(args, MapApi);
#else
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddCors(options => options.AddDefaultPolicy(policy =>
    policy.WithOrigins("http://localhost:5173", "http://127.0.0.1:5173")
        .WithMethods("POST").WithHeaders("Content-Type")));
var app = builder.Build();

if (app.Environment.IsDevelopment())
    app.UseCors();

MapApi(app);
app.Run();
return 0;
#endif

static void MapApi(WebApplication app)
{
    var analyzeInput = new JsonSerializerOptions(JsonSerializerDefaults.Web)
    {
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    app.MapPost("/api/analyze", async (HttpRequest request, CancellationToken cancellationToken) =>
    {
        if (!request.HasJsonContentType())
            return Results.Problem("JSON 요청이 필요합니다.", statusCode: 415);

        AnalyzeRequest? input;
        try
        {
            input = await request.ReadFromJsonAsync<AnalyzeRequest>(analyzeInput, cancellationToken);
        }
        catch (JsonException)
        {
            return Results.BadRequest(new { message = "요청 JSON 형식을 확인하세요." });
        }
        catch (InvalidOperationException)
        {
            return Results.Problem("지원하는 JSON 문자 인코딩을 사용하세요.", statusCode: 415);
        }

        if (string.IsNullOrWhiteSpace(input?.Sql))
            return Results.BadRequest(new { message = "분석할 SQL을 입력하세요." });

        if (input.Sql.Length > SqlAnalyzer.MaxLength)
            return Results.Json(new { message = "SQL은 최대 200,000자까지 입력할 수 있습니다." }, statusCode: 413);

        if (!string.Equals(input.Dialect, "tsql", StringComparison.OrdinalIgnoreCase))
            return Results.BadRequest(new { message = "T-SQL 방언만 지원합니다." });

        return Results.Ok(SqlAnalyzer.Analyze(input.Sql, input.IncludeStructure, input.IncludeRewrites));
    });

    app.MapPost("/api/analyze/rewrite", RewriteEndpoint.Generate);
    app.MapPost("/api/schema/import", SchemaEndpoints.Import);
    app.MapPost("/api/schema/evaluate", SchemaEndpoints.Evaluate);
    app.MapPost("/api/schema/index", SchemaEndpoints.Index);
    app.MapPost("/api/schema/index-summary", SchemaEndpoints.IndexSummary);
    app.MapPost("/api/schema/existing-indexes", SchemaEndpoints.ExistingIndexes);
    app.MapPost("/api/execution-plan/analyze", ExecutionPlanEndpoint.Analyze);
    app.MapPost("/api/schema/plan-objects", ExecutionPlanEndpoint.AnalyzeSchemaObjects);
    app.MapPost("/api/execution-plan/compare", PlanComparisonEndpoint.Compare);
    app.MapPost("/api/execution-plan/index-draft", IndexDraftEndpoint.Generate);
    app.MapPost("/api/sql-plan-links", SqlPlanLinkEndpoint.Match);
}

public record AnalyzeRequest(string? Sql, string? Dialect, bool IncludeStructure = false, bool IncludeRewrites = false);
public partial class Program;
