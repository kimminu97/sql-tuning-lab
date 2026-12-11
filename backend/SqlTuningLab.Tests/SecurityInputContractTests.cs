using System.Net;
using System.Net.Http.Json;
using System.Text;
using Microsoft.AspNetCore.Mvc.Testing;
using SqlTuningLab.Core;
using Xunit;

public sealed class SecurityInputContractTests(WebApplicationFactory<Program> factory)
    : IClassFixture<WebApplicationFactory<Program>>
{
    [Theory]
    [InlineData("/api/analyze", """{"sql":"SELECT 1","sql":"SELECT 2","dialect":"tsql"}""")]
    [InlineData("/api/analyze", """{"sql":"SELECT 1","dialect":"tsql","unexpected":"synthetic"}""")]
    [InlineData("/api/execution-plan/index-draft", """{"database":"Demo","database":"Sample","schema":"dbo","table":"T"}""")]
    [InlineData("/api/execution-plan/index-draft", """{"database":"Demo","schema":"dbo","table":"T","columnGroups":[{"usage":"EQUALITY","columns":[{"name":"Id","columnId":"1"}]}]}""")]
    public async Task RejectsNoncanonicalInputAndAcceptsNextAnalysis(string path, string body)
    {
        using var client = factory.CreateClient();
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var rejected = await client.PostAsync(path, content);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var message = await rejected.Content.ReadAsStringAsync();
        Assert.DoesNotContain(body, message, StringComparison.Ordinal);

        using var accepted = await client.PostAsJsonAsync("/api/analyze", new
        {
            sql = "SELECT * FROM dbo.Sample;",
            dialect = "tsql",
            includeStructure = false,
            includeRewrites = false
        });
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
        var report = Assert.IsType<AnalysisResult>(await accepted.Content.ReadFromJsonAsync<AnalysisResult>());
        Assert.Equal("SQL001", Assert.Single(report.Findings).RuleId);
    }

    [Fact]
    public async Task ReportsUnsupportedCharsetWithoutEchoingRequestData()
    {
        using var client = factory.CreateClient();
        using var content = new StringContent("""{"sql":"SELECT 1; -- SyntheticPrivateMarker","dialect":"tsql"}""",
            Encoding.UTF8, "application/json");
        content.Headers.ContentType!.CharSet = "unsupported-test-charset";
        using var response = await client.PostAsync("/api/analyze", content);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, response.StatusCode);
        var error = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("SyntheticPrivateMarker", error, StringComparison.Ordinal);
        Assert.DoesNotContain("unsupported-test-charset", error, StringComparison.Ordinal);
    }
}
