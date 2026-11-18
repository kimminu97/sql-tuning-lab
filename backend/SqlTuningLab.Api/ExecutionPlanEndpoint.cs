using SqlTuningLab.Core.ExecutionPlans;

internal static class ExecutionPlanEndpoint
{
    public static async Task<IResult> Analyze(HttpRequest request, CancellationToken cancellationToken)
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
            return Results.Ok(ShowplanParser.Parse(bytes, cancellationToken));
        }
        catch (PlanFormatException error)
        {
            return Results.BadRequest(new { message = error.Message });
        }
    }

    private static IResult TooLarge() =>
        Results.Json(new { message = "파일은 최대 10 MiB까지 분석할 수 있습니다." }, statusCode: 413);
}
