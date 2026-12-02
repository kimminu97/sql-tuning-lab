using System.Text.Json;
using SqlTuningLab.Core;
using SqlTuningLab.Core.Rewrites;

internal static class RewriteEndpoint
{
    private sealed record Request(string? Sql, string? Dialect, string? Pattern, int SourceStart, int SourceLength);

    public static Task<IResult> Generate(HttpRequest request, CancellationToken cancellationToken) =>
        SchemaEndpoints.Read(request, cancellationToken, root =>
        {
            var input = root.Deserialize<Request>(SchemaEndpoints.RequestOptions);
            if (input?.Sql is null || string.IsNullOrWhiteSpace(input.Sql) ||
                !string.Equals(input.Dialect, "tsql", StringComparison.OrdinalIgnoreCase) ||
                input.Pattern is not { Length: > 0 and <= 32 })
                return Results.BadRequest(new { message = "T-SQL과 개선 후보 범위를 확인하세요." });
            if (input.Sql.Length > SqlAnalyzer.MaxLength)
                return Results.Json(new { message = "SQL은 최대 200,000자까지 입력할 수 있습니다." }, statusCode: 413);
            var schema = root.TryGetProperty("schema", out var value) && value.ValueKind != JsonValueKind.Null
                ? SchemaEndpoints.Schema(root) : null;
            return Results.Ok(RewriteEngine.Generate(input.Sql, input.Pattern, input.SourceStart, input.SourceLength, schema));
        });
}
