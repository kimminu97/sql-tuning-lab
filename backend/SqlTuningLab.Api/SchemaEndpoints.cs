using System.Diagnostics;
using System.Text.Json;
using SqlTuningLab.Core.ExecutionPlans;
using SqlTuningLab.Core.Schema;

internal static class SchemaEndpoints
{
    internal static readonly JsonSerializerOptions RequestOptions = new(JsonSerializerDefaults.Web) { MaxDepth = SchemaInput.MaxJsonDepth };

    public static Task<IResult> Import(HttpRequest request, CancellationToken token) =>
        Read(request, token, root => Timed(request, timing => new
        {
            snapshot = SchemaInput.Import(String(root, "kind"), String(root, "text"), timing)
        }));

    public static Task<IResult> Evaluate(HttpRequest request, CancellationToken token) =>
        Read(request, token, root => Timed(request, timing => SchemaEvaluation.Analyze(String(root, "sql"), Schema(root), timing)));

    public static Task<IResult> Index(HttpRequest request, CancellationToken token) =>
        Read(request, token, root =>
        {
            var proposal = root.TryGetProperty("proposal", out var value) ? value.Deserialize<IndexDraftInput>(RequestOptions) : null;
            if (proposal is null) throw new SchemaInputException("index");
            var generate = root.TryGetProperty("generate", out var action) && action.ValueKind == JsonValueKind.True;
            return Timed(request, timing =>
            {
                var started = Stopwatch.GetTimestamp();
                var result = SchemaIndexReview.Review(Schema(root), proposal, generate);
                timing("index-review", Stopwatch.GetElapsedTime(started).TotalMilliseconds);
                return result;
            });
        });

    public static Task<IResult> IndexSummary(HttpRequest request, CancellationToken token) =>
        Read(request, token, root =>
        {
            if (!root.TryGetProperty("proposals", out var value) || value.ValueKind != JsonValueKind.Array ||
                value.GetArrayLength() > 2048) throw new SchemaInputException("index");
            var proposals = value.Deserialize<IndexDraftInput[]>(RequestOptions);
            if (proposals is null || proposals.Any(item => item is null)) throw new SchemaInputException("index");
            return Results.Ok(SchemaIndexReview.Summarize(Schema(root), proposals, token));
        });

    public static Task<IResult> ExistingIndexes(HttpRequest request, CancellationToken token) =>
        Read(request, token, root => Results.Ok(SchemaIndexReview.Existing(Schema(root),
            root.TryGetProperty("objectIndex", out var index) && index.ValueKind == JsonValueKind.Number && index.TryGetInt32(out var i) ? i : -1)));

    private static IResult Timed<T>(HttpRequest request, Func<Action<string, double>, T> action)
    {
        var values = new List<string>();
        var value = action((name, elapsed) => values.Add(FormattableString.Invariant($"{name};dur={elapsed:F2}")));
        request.HttpContext.Response.Headers["Server-Timing"] = string.Join(", ", values);
        return Results.Ok(value);
    }

    internal static SchemaUse Schema(JsonElement root) => root.TryGetProperty("schema", out var schema)
        ? SchemaInput.ReadUse(schema) : throw new SchemaInputException("context");
    private static string String(JsonElement root, string key) =>
        root.TryGetProperty(key, out var property) && property.ValueKind == JsonValueKind.String
            ? property.GetString()! : throw new SchemaInputException("format");

    internal static async Task<IResult> Read(HttpRequest request, CancellationToken token, Func<JsonElement, IResult> action)
    {
        if (!request.HasJsonContentType()) return Results.Problem("JSON 요청이 필요합니다.", statusCode: 415);
        if (request.ContentLength > SchemaInput.MaxWireBytes) return Results.StatusCode(413);
        using var buffer = new MemoryStream();
        var chunk = new byte[16384];
        int count;
        while ((count = await request.Body.ReadAsync(chunk, token)) != 0)
        {
            if (buffer.Length + count > SchemaInput.MaxWireBytes) return Results.StatusCode(413);
            buffer.Write(chunk, 0, count);
        }
        buffer.Position = 0;
        try
        {
            using var doc = await JsonDocument.ParseAsync(buffer, new JsonDocumentOptions
            {
                MaxDepth = SchemaInput.MaxJsonDepth, AllowDuplicateProperties = false
            }, token);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return Results.BadRequest(new { code = "format" });
            SchemaInput.CheckProperties(doc.RootElement);
            token.ThrowIfCancellationRequested();
            return action(doc.RootElement);
        }
        catch (JsonException error)
        {
            return Results.BadRequest(new { code = "invalid-json", line = error.LineNumber + 1, column = error.BytePositionInLine + 1 });
        }
        catch (SchemaInputException error)
        {
            return Results.Json(new { code = error.Code, line = error.Line, column = error.Column },
                statusCode: error.Code is "size" or "sql-size" ? 413 : 400);
        }
        catch (InvalidOperationException)
        {
            // Ill-formed escaped Unicode can fail while reading a JSON string.
            return Results.BadRequest(new { code = "invalid-json" });
        }
    }
}
