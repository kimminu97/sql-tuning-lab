using System.Diagnostics;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

// Loaded by the diagnostic child process only.
internal static class StartupHook
{
    public static void Initialize()
    {
        var settings = Environment.GetEnvironmentVariable("SQL_TUNING_MEMORY_SAMPLES");
        if (string.IsNullOrEmpty(settings)) return;
        var observer = new HostObserver();
        DiagnosticListener.AllListeners.Subscribe(observer);
        var probe = new Probe(settings, observer);
        _ = Task.Run(probe.RunAsync);
        _ = Task.Run(probe.Commands);
    }

    private sealed class HostObserver : IObserver<DiagnosticListener>, IObserver<KeyValuePair<string, object?>>
    {
        private IHostApplicationLifetime? lifetime;

        public void OnNext(DiagnosticListener listener)
        {
            if (listener.Name == "Microsoft.Extensions.Hosting") listener.Subscribe(this);
        }

        public void OnNext(KeyValuePair<string, object?> value)
        {
            if (value is { Key: "HostBuilt", Value: IHost host })
            {
                lifetime = host.Services.GetRequiredService<IHostApplicationLifetime>();
                lifetime.ApplicationStopped.Register(() => Console.WriteLine("memory-probe-stopped"));
            }
        }

        public bool Stop()
        {
            if (lifetime is null) return false;
            lifetime.StopApplication();
            return true;
        }

        public void OnCompleted() { }
        public void OnError(Exception error) { }
    }

    private sealed class Probe(string path, HostObserver host)
    {
        private readonly Process process = Process.GetCurrentProcess();
        private readonly object gate = new();

        public async Task RunAsync()
        {
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(100));
            using var output = new StreamWriter(new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
                { AutoFlush = true };
            while (await timer.WaitForNextTickAsync())
                output.WriteLine(JsonSerializer.Serialize(Sample()));
        }

        public void Commands()
        {
            while (Console.ReadLine() is { } line)
            {
                if (line == "stop")
                {
                    if (!host.Stop()) Console.WriteLine("memory-probe-no-host");
                    return;
                }
                if (line == "gc" && Environment.GetEnvironmentVariable("SQL_TUNING_MEMORY_DIAGNOSTIC") == "1")
                {
                    GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true);
                    GC.WaitForPendingFinalizers();
                    GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true);
                }
                else if (line != "sample") continue;
                Console.WriteLine("memory-probe " + JsonSerializer.Serialize(Sample()));
            }
        }

        private object Sample()
        {
            lock (gate)
            {
                process.Refresh();
                var info = GC.GetGCMemoryInfo();
                return new
                {
                    time = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    allocated = GC.GetTotalAllocatedBytes(),
                    managedEstimate = GC.GetTotalMemory(false),
                    heapAfterGc = info.HeapSizeBytes,
                    lohAfterGc = info.GenerationInfo[3].SizeAfterBytes,
                    pohAfterGc = info.GenerationInfo[4].SizeAfterBytes,
                    committed = info.TotalCommittedBytes,
                    fragmented = info.FragmentedBytes,
                    collections = new[] { GC.CollectionCount(0), GC.CollectionCount(1), GC.CollectionCount(2) },
                    pauseMs = GC.GetTotalPauseDuration().TotalMilliseconds,
                    cpuMs = process.TotalProcessorTime.TotalMilliseconds,
                    workingSet = process.WorkingSet64,
                    privateBytes = process.PrivateMemorySize64,
                    available = info.TotalAvailableMemoryBytes
                };
            }
        }
    }
}
