using System.ComponentModel;
using System.Diagnostics;
using System.Net;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.FileProviders;

internal static class WindowsLocalPackage
{
    public static async Task<int> RunAsync(string[] args, Action<WebApplication> mapApi)
    {
        var noBrowser = args.Contains("--no-browser", StringComparer.Ordinal);
        try
        {
            var webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            var index = Path.Combine(webRoot, "index.html");
            var assetsPath = Path.Combine(webRoot, "assets");
            if (!File.Exists(index) || !Directory.Exists(assetsPath) ||
                !Directory.EnumerateFiles(assetsPath, "index-*.js").Any() ||
                !Directory.EnumerateFiles(assetsPath, "index-*.css").Any())
            {
                return StartupError("wwwroot의 화면 파일이 누락됐습니다. ZIP 전체를 같은 폴더에 다시 압축 해제하세요.", noBrowser);
            }

            // The packaged host owns its configuration. Only the development host reads deployment environment settings.
            var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions
            {
                Args = [],
                ContentRootPath = AppContext.BaseDirectory,
                EnvironmentName = Environments.Production
            });
            builder.Services.AddRouting();
            builder.WebHost.UseKestrelCore().ConfigureKestrel(options =>
            {
                options.Listen(IPAddress.Loopback, 0);
                options.AddServerHeader = false;
            });

            using var assets = new PhysicalFileProvider(assetsPath);
            await using var app = builder.Build();
            app.Use(CheckLocalRequest);
            app.UseStaticFiles(new StaticFileOptions { FileProvider = assets, RequestPath = "/assets" });
            app.MapMethods("/", [HttpMethods.Get, HttpMethods.Head], () => Results.File(index, "text/html; charset=utf-8"));
            mapApi(app);

            await app.StartAsync();
            var addresses = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>();
            var address = new Uri(addresses?.Addresses.Single() ?? throw new InvalidOperationException());
            if (address.Scheme != "http" || address.Host != "127.0.0.1" || address.Port <= 0)
                throw new InvalidOperationException("Unexpected local server address.");

            Console.WriteLine($"Now listening on: {address.AbsoluteUri}");
            Console.WriteLine("종료하려면 이 창에서 Ctrl+C를 누르세요.");
            if (!noBrowser)
                OpenBrowser(address);

            await app.WaitForShutdownAsync();
            return 0;
        }
        catch (Exception error)
        {
            // Exception details can contain local paths. Never log request data or configuration values.
            return StartupError($"로컬 서버를 실행할 수 없습니다 ({error.GetType().Name}, 0x{error.HResult:X8}).", noBrowser);
        }
    }

    private static Task CheckLocalRequest(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        var host = $"127.0.0.1:{context.Connection.LocalPort}";
        if (!string.Equals(request.Host.Value, host, StringComparison.Ordinal))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            return Task.CompletedTask;
        }

        context.Response.Headers.XContentTypeOptions = "nosniff";
        context.Response.Headers.XFrameOptions = "DENY";

        if (request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase))
        {
            context.Response.Headers.CacheControl = "no-store";
            var hasOrigin = request.Headers.TryGetValue("Origin", out var origin);
            var hasFetchSite = request.Headers.TryGetValue("Sec-Fetch-Site", out var fetchSite);
            if (HttpMethods.IsOptions(request.Method) ||
                (hasOrigin && !string.Equals(origin.ToString(), $"http://{host}", StringComparison.Ordinal)) ||
                (hasFetchSite && !string.Equals(fetchSite.ToString(), "same-origin", StringComparison.Ordinal)))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return Task.CompletedTask;
            }
        }

        return next(context);
    }

    private static void OpenBrowser(Uri address)
    {
        try
        {
            using var browser = Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException)
        {
            Console.Error.WriteLine($"기본 브라우저를 열 수 없습니다. 브라우저 주소창에 {address.AbsoluteUri}를 입력하세요.");
        }
    }

    private static int StartupError(string message, bool noBrowser)
    {
        Console.Error.WriteLine(message);
        if (!noBrowser && !Console.IsInputRedirected)
        {
            Console.Error.WriteLine("Enter 키를 누르면 종료합니다.");
            Console.ReadLine();
        }
        return 1;
    }
}
