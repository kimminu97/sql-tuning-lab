using System.Text;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;
using SqlTuningLab.Core;
using SqlTuningLab.Core.ExecutionPlans;

internal static class SqlPlanLinkEndpoint
{
    private const int MaxSqlBytes = SqlAnalyzer.MaxLength * 3;
    private const int MaxBodyBytes = MaxSqlBytes + ShowplanParser.MaxBytes + 64 * 1024;

    public static async Task<IResult> Match(HttpRequest request, CancellationToken token)
    {
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var type) ||
            !string.Equals(type.MediaType.Value, "multipart/form-data", StringComparison.OrdinalIgnoreCase))
            return Results.Json(new { message = "SQL과 계획 파일을 담은 multipart 요청이 필요합니다." }, statusCode: 415);
        var boundary = HeaderUtilities.RemoveQuotes(type.Boundary).Value;
        if (string.IsNullOrWhiteSpace(boundary) || boundary.Length > 70) return Invalid();
        if (request.ContentLength > MaxBodyBytes) return TooLarge();
        var size = request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (size is { IsReadOnly: false } && (size.MaxRequestBodySize is null || size.MaxRequestBodySize > MaxBodyBytes))
            size.MaxRequestBodySize = MaxBodyBytes;

        try
        {
            // Read the two bounded sections directly to avoid form buffering and temporary files.
            var reader = new MultipartReader(boundary, request.Body);
            var sqlSection = await reader.ReadNextSectionAsync(token);
            if (!HasName(sqlSection, "sql")) return Invalid();
            using var sqlBytes = new MemoryStream();
            if (!await ReadSection(sqlSection!.Body, sqlBytes, MaxSqlBytes, token)) return TooLarge();
            var sql = new UTF8Encoding(false, true).GetString(sqlBytes.GetBuffer(), 0, (int)sqlBytes.Length);
            if (string.IsNullOrWhiteSpace(sql)) return Invalid();
            if (sql.Length > SqlAnalyzer.MaxLength) return TooLarge();

            var planSection = await reader.ReadNextSectionAsync(token);
            if (!HasName(planSection, "plan")) return Invalid();
            using var plan = new MemoryStream();
            if (!await ReadSection(planSection!.Body, plan, ShowplanParser.MaxBytes, token)) return TooLarge();
            if (await reader.ReadNextSectionAsync(token) is not null) return Invalid();

            var matches = SqlPlanMatcher.Match(sql, plan, token);
            return matches is null ? Invalid() : Results.Ok(matches);
        }
        catch (BadHttpRequestException error) when (error.StatusCode == 413)
        {
            return TooLarge();
        }
        catch (PlanFormatException error)
        {
            return Results.BadRequest(new { message = error.Message });
        }
        catch (Exception error) when (error is InvalidDataException or IOException or DecoderFallbackException)
        {
            return Invalid();
        }
    }

    private static bool HasName(MultipartSection? section, string name) =>
        ContentDispositionHeaderValue.TryParse(section?.ContentDisposition, out var disposition) &&
        disposition.DispositionType == "form-data" && HeaderUtilities.RemoveQuotes(disposition.Name) == name;

    private static async Task<bool> ReadSection(Stream source, MemoryStream destination, int limit, CancellationToken token)
    {
        var bytes = new byte[65536];
        int read;
        while ((read = await source.ReadAsync(bytes, token)) != 0)
        {
            if (destination.Length + read > limit) return false;
            destination.Write(bytes, 0, read);
        }
        return true;
    }

    private static IResult Invalid() => Results.BadRequest(new { message = "문장 연결에 필요한 SQL과 실행계획 파일을 확인하세요." });
    private static IResult TooLarge() =>
        Results.Json(new { message = "문장 연결 요청의 크기 제한을 초과했습니다." }, statusCode: 413);
}
