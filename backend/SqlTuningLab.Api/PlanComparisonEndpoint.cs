using System.Diagnostics;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;
using SqlTuningLab.Core.ExecutionPlans;

internal static class PlanComparisonEndpoint
{
    internal const int MaxRequestBytes = 2 * ShowplanParser.MaxBytes + 64 * 1024;

    public static async Task<IResult> Compare(HttpRequest request, CancellationToken token)
    {
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var type) ||
            !string.Equals(type.MediaType.Value, "multipart/form-data", StringComparison.OrdinalIgnoreCase))
            return Results.Json(new { message = "전후 파일을 담은 multipart 요청이 필요합니다." }, statusCode: 415);
        var boundary = HeaderUtilities.RemoveQuotes(type.Boundary).Value;
        if (string.IsNullOrWhiteSpace(boundary) || boundary.Length > 70) return Invalid(null, "비교 요청 형식을 확인하세요.");
        if (request.ContentLength > MaxRequestBytes) return TooLarge(null);

        var size = request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (size is { IsReadOnly: false } && (size.MaxRequestBodySize is null || size.MaxRequestBodySize > MaxRequestBytes))
            size.MaxRequestBodySize = MaxRequestBytes;

        string? side = "before";
        try
        {
            using var body = new ComparisonBody(request.Body);
            var reader = new MultipartReader(boundary, body);
            var buffer = new byte[65536];
            var evidence = new OperatorEvidencePool();
            // Release the raw buffer and the XML tree for one file before reading the next part.
            var (before, beforeMs) = await ReadPlan(reader, "before", buffer, evidence, token);
            side = "after";
            var (after, afterMs) = await ReadPlan(reader, "after", buffer, evidence, token);
            side = null;
            if (await reader.ReadNextSectionAsync(token) is not null)
                return Invalid(null, "비교 요청에는 전후 파일 두 개가 필요합니다.");

            var start = Stopwatch.GetTimestamp();
            var result = before.CompareWith(after);
            var compareMs = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            request.HttpContext.Response.Headers["Server-Timing"] = FormattableString.Invariant(
                $"before-parse;dur={beforeMs:F3}, after-parse;dur={afterMs:F3}, match;dur={compareMs:F3}");
            return Results.Ok(result);
        }
        catch (FileLimitException)
        {
            return TooLarge(side);
        }
        catch (BadHttpRequestException error) when (error.StatusCode == 413)
        {
            return TooLarge(null);
        }
        catch (PlanFormatException error)
        {
            return Invalid(side, error.Message);
        }
        catch (Exception error) when (error is InvalidDataException or IOException)
        {
            return Invalid(side, "비교 요청 또는 파일을 읽을 수 없습니다.");
        }
    }

    private static async Task<(PlanComparisonInput Plan, double Milliseconds)> ReadPlan(
        MultipartReader reader, string name, byte[] buffer, OperatorEvidencePool evidence, CancellationToken token)
    {
        var section = await reader.ReadNextSectionAsync(token);
        if (section is null || !ContentDispositionHeaderValue.TryParse(section.ContentDisposition, out var disposition) ||
            disposition.DispositionType != "form-data" || HeaderUtilities.RemoveQuotes(disposition.Name) != name)
            throw new PlanFormatException("비교할 파일을 선택하세요.");

        using var bytes = new MemoryStream();
        int read;
        while ((read = await section.Body.ReadAsync(buffer, token)) != 0)
        {
            if (bytes.Length + read > ShowplanParser.MaxBytes) throw new FileLimitException();
            bytes.Write(buffer, 0, read);
        }
        var start = Stopwatch.GetTimestamp();
        var plan = PlanComparisonInput.Read(bytes, token, evidence);
        return (plan, Stopwatch.GetElapsedTime(start).TotalMilliseconds);
    }

    private static IResult Invalid(string? side, string message) => Results.BadRequest(new { side, message });
    private static IResult TooLarge(string? side) => Results.Json(new
    {
        side,
        message = side is null ? "비교 요청 전체 크기 제한을 초과했습니다." : "파일은 최대 10 MiB까지 분석할 수 있습니다."
    }, statusCode: 413);

    private sealed class FileLimitException : Exception;

    // Also enforce the aggregate cap when the HTTP host does not expose a request-size feature.
    private sealed class ComparisonBody(Stream input) : Stream
    {
        private int remaining = MaxRequestBytes;
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count) =>
            Account(input.Read(buffer, offset, Math.Min(count, remaining + 1)));

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default) =>
            Account(await input.ReadAsync(buffer[..Math.Min(buffer.Length, remaining + 1)], token));

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken token) =>
            ReadAsync(buffer.AsMemory(offset, count), token).AsTask();

        private int Account(int read)
        {
            if (read > remaining) throw new BadHttpRequestException("비교 요청의 크기 제한을 초과했습니다.", 413);
            remaining -= read;
            return read;
        }

        public override void Flush() => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
