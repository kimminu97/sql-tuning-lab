using System.Text.Json;
using System.Text.Json.Serialization;
using SqlTuningLab.Core.ExecutionPlans;

internal static class IndexDraftEndpoint
{
    private const int MaxRequest = 1024 * 1024;
    private static readonly JsonSerializerOptions InputOptions = new(JsonSerializerDefaults.Web)
    {
        MaxDepth = 10,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        NumberHandling = JsonNumberHandling.Strict
    };

    public static async Task<IResult> Generate(HttpRequest request, CancellationToken token)
    {
        if (!request.HasJsonContentType()) return Results.StatusCode(415);
        if (request.ContentLength > MaxRequest) return Results.StatusCode(413);
        using var body = new MemoryStream();
        var buffer = new byte[8192];
        int read;
        while ((read = await request.Body.ReadAsync(buffer, token)) != 0)
        {
            if (body.Length + read > MaxRequest) return Results.StatusCode(413);
            body.Write(buffer, 0, read);
        }
        body.Position = 0;
        try
        {
            var input = await JsonSerializer.DeserializeAsync<IndexDraftInput>(body, InputOptions, token);
            if (input is null) return Results.BadRequest(new { message = "인덱스 제안 JSON을 확인하세요." });
            token.ThrowIfCancellationRequested();
            return Results.Ok(IndexDraftService.Generate(input));
        }
        catch (JsonException)
        {
            return Results.BadRequest(new { message = "인덱스 제안 JSON을 확인하세요." });
        }
    }
}
