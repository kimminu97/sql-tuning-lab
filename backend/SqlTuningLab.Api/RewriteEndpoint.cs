using System.Text.Json;
using SqlTuningLab.Core;
using SqlTuningLab.Core.Rewrites;

internal static class RewriteEndpoint
{
    private sealed record Request(string? Sql, string? Dialect, string? Pattern, int SourceStart, int SourceLength);

    public static async Task<IResult> Generate(HttpRequest request, CancellationToken cancellationToken)
    {
        if (!request.HasJsonContentType()) return Results.Problem("JSON 요청이 필요합니다.", statusCode: 415);
        Request? input;
        try
        {
            input = await request.ReadFromJsonAsync<Request>(cancellationToken);
        }
        catch (JsonException)
        {
            return Results.BadRequest(new { message = "요청 JSON 형식을 확인하세요." });
        }
        if (input?.Sql is null || string.IsNullOrWhiteSpace(input.Sql) ||
            !string.Equals(input.Dialect, "tsql", StringComparison.OrdinalIgnoreCase) ||
            input.Pattern is not { Length: > 0 and <= 32 })
            return Results.BadRequest(new { message = "T-SQL과 개선 후보 범위를 확인하세요." });
        if (input.Sql.Length > SqlAnalyzer.MaxLength)
            return Results.Json(new { message = "SQL은 최대 200,000자까지 입력할 수 있습니다." }, statusCode: 413);
        return Results.Ok(RewriteEngine.Generate(input.Sql, input.Pattern, input.SourceStart, input.SourceLength));
    }
}
