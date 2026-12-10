using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Runtime;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.AspNetCore.Http;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core;
using SqlTuningLab.Core.ExecutionPlans;
using SqlTuningLab.Core.Rewrites;
using SqlTuningLab.Core.Schema;

if (args.Length != 4 || !int.TryParse(args[2], out var warmups) || warmups < 0 ||
    !int.TryParse(args[3], out var rounds) || rounds <= 0)
    throw new ArgumentException("Specify the synthetic fixture directory, result file, warmups and repetitions.");

var directory = args[0];
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
using var process = Process.GetCurrentProcess();
var profiles = new List<object>();
var filters = new Regex(Environment.GetEnvironmentVariable("SQL_TUNING_CORE_CASES") ?? ".");
var api = Assembly.Load("SqlTuningLab.Api");
var core = typeof(SqlAnalyzer).Assembly;
var read = api.GetType("SchemaEndpoints", throwOnError: true)!.GetMethod("Read", BindingFlags.Static | BindingFlags.NonPublic)!
    .CreateDelegate<Func<HttpRequest, CancellationToken, Func<JsonElement, IResult>, Task<IResult>>>();
var accept = Results.Ok();
foreach (var label in new[] { "schema-evaluate-10", "schema-evaluate-100", "schema-evaluate-500",
    "schema-evaluate-1000", "schema-evaluate-2000", "schema-evaluate-500-wide", "rewrite-2000" })
{
    var bytes = Fixture(label);
    var context = new DefaultHttpContext();
    context.Request.ContentType = "application/json";
    context.Request.ContentLength = bytes.Length;
    using var stream = new MemoryStream(bytes, writable: false);
    context.Request.Body = stream;
    Measure("request-read/" + label, () =>
    {
        stream.Position = 0;
        var result = read(context.Request, CancellationToken.None, _ => accept).GetAwaiter().GetResult();
        if (!ReferenceEquals(result, accept)) throw new InvalidOperationException("Unexpected request read result.");
    });
    using var document = JsonDocument.Parse(bytes);
    var schemaValue = document.RootElement.GetProperty("schema");
    Measure("schema-deserialize/" + label, () => _ = SchemaInput.ReadUse(schemaValue));
    var schema = SchemaInput.ReadUse(schemaValue);
    Measure("schema-validate/" + label, () => _ = SchemaInput.ValidateUse(schema));
    if (label == "rewrite-2000")
    {
        var root = document.RootElement;
        var source = root.GetProperty("sql").GetString()!;
        var pattern = root.GetProperty("pattern").GetString()!;
        var start = root.GetProperty("sourceStart").GetInt32();
        var length = root.GetProperty("sourceLength").GetInt32();
        Measure("rewrite-core/" + label, () => _ = RewriteEngine.Generate(source, pattern, start, length, schema));
    }
}

foreach (var label in new[] { "index-summary-500-same", "index-summary-501-spread" })
{
    using var document = JsonDocument.Parse(Fixture(label));
    var schema = SchemaInput.ReadUse(document.RootElement.GetProperty("schema"));
    var proposals = document.RootElement.GetProperty("proposals").Deserialize<IndexDraftInput[]>(json)!;
    Measure("index-summary/" + label, () =>
    {
        var summary = SchemaIndexReview.Summarize(schema, proposals, CancellationToken.None);
        if (summary.Reviewed != proposals.Length || summary.Unreviewed != 0)
            throw new InvalidOperationException("Unexpected index summary counts.");
    });
}

foreach (var label in new[] { "sql-small", "sql-joins-100", "sql-dense-1088-expanded", "procedure-expanded" })
{
    using var document = JsonDocument.Parse(Fixture(label));
    var sql = document.RootElement.GetProperty("sql").GetString()!;
    TSqlFragment Parse()
    {
        using var source = new StringReader(sql);
        var fragment = new TSql160Parser(true).Parse(source, out var errors);
        if (errors.Count != 0) throw new InvalidOperationException("Invalid SQL fixture.");
        return fragment;
    }
    var parseTree = Parse();
    Measure("scriptdom-parse/" + label, () => _ = Parse());
    var analysis = SqlAnalyzer.Analyze(sql, includeStructure: true, includeRewrites: true);
    Measure("sql-analysis-basic/" + label, () => _ = SqlAnalyzer.Analyze(sql));
    Measure("sql-analysis-expanded/" + label, () => _ = SqlAnalyzer.Analyze(sql, true, true));
    Measure("json-response/" + label, () => _ = JsonSerializer.SerializeToUtf8Bytes(analysis, json));
    if (label != "sql-joins-100") continue;

    foreach (var name in new[] { "SelectStarRule", "ColumnFunctionRule", "LeadingWildcardLikeRule", "NotInSubqueryRule",
        "MultipleOrRule", "SelectDistinctRule", "ConditionConversionRule", "SearchPredicateRule" })
    {
        var constructor = core.GetType("SqlTuningLab.Core.Rules." + name, throwOnError: true)!.GetConstructors().Single();
        var defaults = constructor.GetParameters().Select(parameter => parameter.DefaultValue).ToArray();
        Measure("ast-visitor/" + name, () => parseTree.Accept((TSqlFragmentVisitor)constructor.Invoke(defaults)));
    }
}

foreach (var label in new[] { "showplan-500", "showplan-near-10-mib" })
{
    using var input = new MemoryStream(Fixture(label), writable: false);
    var settings = new XmlReaderSettings
    {
        DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, ValidationType = ValidationType.None,
        MaxCharactersInDocument = ShowplanParser.MaxBytes, MaxCharactersFromEntities = ShowplanParser.MaxBytes,
    };
    Measure("xml-limit-pass/" + label, () =>
    {
        input.Position = 0;
        using var reader = XmlReader.Create(input, settings);
        var nodes = 0;
        while (reader.Read())
        {
            nodes += 1 + reader.AttributeCount;
            if (reader.Depth > ShowplanParser.MaxDepth || nodes > ShowplanParser.MaxNodesAndAttributes)
                throw new InvalidOperationException("Unexpected XML limit.");
        }
    });
    Measure("xml-dom-pass/" + label, () =>
    {
        input.Position = 0;
        using var reader = XmlReader.Create(input, settings);
        _ = XElement.Load(reader);
    });
    var plan = ShowplanParser.Parse(input);
    Measure("showplan-parser/" + label, () => _ = ShowplanParser.Parse(input));
    Measure("json-response/" + label, () => _ = JsonSerializer.SerializeToUtf8Bytes(plan, json));
    if (label != "showplan-500") continue;

    var plain = JsonSerializer.SerializeToUtf8Bytes(plan, json);
    foreach (var kind in new[] { "gzip", "brotli" })
    {
        Stream Encode(Stream output) => kind == "gzip" ? new GZipStream(output, CompressionLevel.Fastest, true)
            : new BrotliStream(output, CompressionLevel.Fastest, true);
        byte[] Compress()
        {
            using var output = new MemoryStream();
            using (var encoder = Encode(output)) encoder.Write(plain);
            return output.ToArray();
        }
        var compressed = Compress();
        Measure("compress/" + kind, () => _ = Compress(), new { bytes = compressed.Length, plainBytes = plain.Length });
        Measure("decompress/" + kind, () =>
        {
            using var source = new MemoryStream(compressed, writable: false);
            using Stream decoder = kind == "gzip" ? new GZipStream(source, CompressionMode.Decompress)
                : new BrotliStream(source, CompressionMode.Decompress);
            decoder.CopyTo(Stream.Null);
        });
    }
    MeasurePlanRules(plan);
}

File.WriteAllText(args[1], JsonSerializer.Serialize(new
{
    warmups, rounds, serverGc = GCSettings.IsServerGC, framework = Environment.Version.ToString(), profiles
}, new JsonSerializerOptions { WriteIndented = true }));

byte[] Fixture(string label) => File.ReadAllBytes(Path.Combine(directory, label));

void Measure(string label, Action action, object? input = null, Action? reset = null)
{
    if (!filters.IsMatch(label)) return;
    for (var index = 0; index < warmups; index++)
    {
        action();
        reset?.Invoke();
    }
    var samples = new (double Ms, long Bytes)[rounds];
    var genBefore = Collections();
    var pauseBefore = GC.GetTotalPauseDuration();
    var cpuBefore = process.TotalProcessorTime;
    process.Refresh();
    var workingBefore = process.WorkingSet64;
    for (var index = 0; index < samples.Length; index++)
    {
        var before = GC.GetAllocatedBytesForCurrentThread();
        var start = Stopwatch.GetTimestamp();
        action();
        samples[index] = (Stopwatch.GetElapsedTime(start).TotalMilliseconds, GC.GetAllocatedBytesForCurrentThread() - before);
        reset?.Invoke();
    }
    var cpuMs = (process.TotalProcessorTime - cpuBefore).TotalMilliseconds;
    var gc = Collections().Zip(genBefore, (after, before) => after - before).ToArray();
    var pauseMs = (GC.GetTotalPauseDuration() - pauseBefore).TotalMilliseconds;
    process.Refresh();
    profiles.Add(new { label, input, cpuMs, gc, pauseMs, workingBefore, workingAfter = process.WorkingSet64,
        heap = GC.GetGCMemoryInfo().HeapSizeBytes, lohAfterLastGc = GC.GetGCMemoryInfo().GenerationInfo[3].SizeAfterBytes,
        samples = samples.Select(sample => new { ms = sample.Ms, bytes = sample.Bytes }) });
}

int[] Collections() => [GC.CollectionCount(0), GC.CollectionCount(1), GC.CollectionCount(2)];

void MeasurePlanRules(PlanAnalysis analysis)
{
    T Rule<T>(string type, string method) where T : Delegate =>
        core.GetType("SqlTuningLab.Core.ExecutionPlans." + type, throwOnError: true)!.GetMethod(method)!.CreateDelegate<T>();
    const string standard = "PlanDiagnostics";
    const string advanced = "AdvancedPlanDiagnostics";
    var warn = Rule<Func<XElement, PlanStatement, PlanQuery?, PlanOperator?, PlanSpillRecord?>>(standard, "ReadWarning");
    var spill = Rule<Action<List<PlanSpillRecord>, PlanStatement, PlanQuery?, PlanOperator?>>(standard, "RecordSpill");
    var scalar = Rule<Action<XElement, PlanStatement, PlanQuery, PlanOperator>>(standard, "ReadScalar");
    var cardinality = Rule<Action<PlanStatement, PlanQuery, PlanOperator>>(standard, "ReadCardinality");
    var records = Rule<Action<XElement, PlanStatement, PlanQuery>>(advanced, "ReadQueryRecords");
    var lookup = Rule<Action<PlanStatement, PlanQuery, PlanOperator, PlanOperator?, bool>>(advanced, "ReadLookup");
    var statement = new PlanStatement(1, 1, 1, "StmtSimple", "SELECT", false, null);
    var query = analysis.Statements.Single().QueryPlans.Single();
    var operators = analysis.Statements.Single().Operators;
    XNamespace ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    var scalarValue = new XElement(ns + "ScalarOperator", new XElement(ns + "Convert", new XAttribute("Implicit", true)));
    var warning = new XElement(ns + "SpillToTempDb", new XAttribute("SpillLevel", 1));
    var grant = new XElement(ns + "QueryPlan", new XElement(ns + "MemoryGrantInfo",
        new XAttribute("RequestedMemory", 1024), new XAttribute("GrantedMemory", 1024), new XAttribute("MaxUsedMemory", 128)));
    var statistics = new XElement(ns + "QueryPlan", new XElement(ns + "OptimizerStatsUsage",
        new XElement(ns + "StatisticsInfo", new XAttribute("ModificationCount", "9007199254740993"))));
    var lookupOperator = operators[0] with { Category = "Key Lookup" };

    Measure("PLAN001/scalar", () => { foreach (var op in operators) scalar(scalarValue, statement, query, op); }, operators.Count, Reset);
    Measure("PLAN002/spill", () =>
    {
        foreach (var op in operators) spill([warn(warning, statement, query, op)!], statement, query, op);
    }, operators.Count, Reset);
    Measure("PLAN003/cardinality", () => { foreach (var op in operators) cardinality(statement, query, op); }, operators.Count, Reset);
    Measure("PLAN004/memory", () => { foreach (var _ in operators) records(grant, statement, query); }, operators.Count, Reset);
    Measure("PLAN005/lookup", () => { foreach (var _ in operators) lookup(statement, query, lookupOperator, null, false); }, operators.Count, Reset);
    Measure("PLAN006/statistics", () => { foreach (var _ in operators) records(statistics, statement, query); }, operators.Count, Reset);
    void Reset()
    {
        if (statement.Diagnostics.Count != operators.Count) throw new InvalidOperationException("Expected one diagnostic per input.");
        statement.Diagnostics.Clear();
    }
}
