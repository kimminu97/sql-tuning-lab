using SqlTuningLab.Core.ExecutionPlans;

internal static class ExecutionPlanEndpoint
{
    public static Task<IResult> Analyze(HttpRequest request, CancellationToken token) => Read(request, token, false);
    public static Task<IResult> AnalyzeSchemaObjects(HttpRequest request, CancellationToken token) => Read(request, token, true);

    private static async Task<IResult> Read(HttpRequest request, CancellationToken cancellationToken, bool schemaObjects)
    {
        if (!string.Equals(request.ContentType?.Split(';')[0].Trim(), "application/xml", StringComparison.OrdinalIgnoreCase))
            return Results.Json(new { message = "application/xml 파일 본문이 필요합니다." }, statusCode: 415);
        if (request.ContentLength > ShowplanParser.MaxBytes) return TooLarge();

        // Do not use multipart form buffering, which may spool files to disk.
        using var bytes = new MemoryStream();
        var buffer = new byte[65536];
        int read;
        while ((read = await request.Body.ReadAsync(buffer, cancellationToken)) != 0)
        {
            if (bytes.Length + read > ShowplanParser.MaxBytes) return TooLarge();
            bytes.Write(buffer, 0, read);
        }

        try
        {
            if (!schemaObjects) return Results.Ok(ShowplanParser.Parse(bytes, cancellationToken));
            var parsed = ShowplanParser.ParseWithSchemaObjects(bytes, cancellationToken);
            return Results.Ok(parsed.Statements.SelectMany(statement => statement.Operators)
                .Where(op => op.IndexAccess?.SchemaObject is not null)
                .Select(op => new { op.OperatorKey, identity = op.IndexAccess!.SchemaObject }));
        }
        catch (PlanFormatException error)
        {
            return Results.BadRequest(new { message = error.Message });
        }
    }

    private static IResult TooLarge() =>
        Results.Json(new { message = "파일은 최대 10 MiB까지 분석할 수 있습니다." }, statusCode: 413);
}
