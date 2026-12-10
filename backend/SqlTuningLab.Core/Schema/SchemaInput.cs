using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SqlTuningLab.Core.Schema;

public static class SchemaInput
{
    public const string Format = "sql-tuning-lab-schema";
    public const int MaxBytes = 10 * 1024 * 1024;
    public const int MaxDdlChars = 1_000_000;
    public const int MaxObjects = 2000;
    public const int MaxDatabases = 64;
    public const int MaxColumns = 60000;
    public const int MaxIndexes = 16000;
    public const int MaxRelations = 180000;
    public const int MaxIssues = 3000;
    public const int MaxWireBytes = 16 * 1024 * 1024;
    public const int MaxJsonDepth = 16;
    private static readonly string[] Coverage = ["provided", "partial", "missing", "unsupported", "conflict", "invalid"];
    internal static readonly JsonSerializerOptions InputOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false, MaxDepth = MaxJsonDepth,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true, RespectNullableAnnotations = true,
        NumberHandling = JsonNumberHandling.Strict
    };

    public static SchemaSnapshot Import(string kind, string text, Action<string, double>? timing = null)
    {
        text = text.TrimStart('\uFEFF');
        if (text.Length > MaxBytes || Encoding.UTF8.GetByteCount(text) > MaxBytes) throw new SchemaInputException("size");
        if (!ValidText(text) || string.IsNullOrWhiteSpace(text)) throw new SchemaInputException("empty-or-unicode");
        var started = Stopwatch.GetTimestamp();
        if (kind == "ddl") return Normalize(SchemaDdl.Read(text));
        if (kind != "json") throw new SchemaInputException("format");
        try
        {
            using var document = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = MaxJsonDepth, AllowDuplicateProperties = false });
            CheckProperties(document.RootElement);
            var snapshot = document.RootElement.Deserialize<SchemaSnapshot>(InputOptions);
            if (snapshot?.SourceKind != "catalog") throw new SchemaInputException("format");
            return Normalize(snapshot);
        }
        catch (JsonException error)
        {
            throw new SchemaInputException("invalid-json", error.LineNumber is { } line ? checked((int)line + 1) : null,
                error.BytePositionInLine is { } col ? checked((int)col + 1) : null);
        }

        SchemaSnapshot Normalize(SchemaSnapshot snapshot)
        {
            timing?.Invoke("parse", Stopwatch.GetElapsedTime(started).TotalMilliseconds);
            var normalizeAt = Stopwatch.GetTimestamp();
            var result = Validate(snapshot);
            timing?.Invoke("normalize", Stopwatch.GetElapsedTime(normalizeAt).TotalMilliseconds);
            return result;
        }
    }

    public static void CheckProperties(JsonElement item)
    {
        if (item.ValueKind == JsonValueKind.Object)
            foreach (var property in item.EnumerateObject())
            {
                if (property.Name is "__proto__" or "constructor" or "prototype")
                    throw new SchemaInputException("reserved-property");
                CheckProperties(property.Value);
            }
        else if (item.ValueKind == JsonValueKind.Array)
            foreach (var child in item.EnumerateArray()) CheckProperties(child);
    }

    public static SchemaUse ReadUse(JsonElement input) => input.Deserialize<SchemaUse>(InputOptions) ??
        throw new SchemaInputException("context");

    public static SchemaUse ValidateUse(SchemaUse input)
    {
        Require(input.Snapshot is not null && (input.Database is null || SafeName(input.Database)) &&
            (input.DefaultSchema is null || SafeName(input.DefaultSchema)), "context");
        Validate(input.Snapshot);
        return input;
    }

    private static SchemaSnapshot Validate(SchemaSnapshot snapshot)
    {
        Require(snapshot.Format == Format && snapshot.SchemaVersion == 1 && snapshot.SourceKind is "ddl" or "catalog", "format");
        Require(snapshot.CapturedAt is null || snapshot.CapturedAt.Length <= 40 && snapshot.CapturedAt.Contains('T') &&
            DateTimeOffset.TryParse(snapshot.CapturedAt, CultureInfo.InvariantCulture, DateTimeStyles.None, out _), "captured-at");
        Require(snapshot.ServerEnvironment is not { } server || (server.ProductVersion is null || SafeName(server.ProductVersion)) &&
            server.ProductMajorVersion is null or (>= 1 and <= 999) && server.EngineEdition is null or (>= 1 and <= 999), "server");
        Require(snapshot.Databases is not null && snapshot.Databases.Count <= MaxDatabases, "database-limit");
        Require(snapshot.Objects is not null && snapshot.Objects.Count <= MaxObjects, "object-limit");
        Require(snapshot.Issues is null || snapshot.Issues.Count <= MaxIssues, "issue-limit");
        Require(snapshot.Coverage is { } c && new[] { c.Objects, c.Columns, c.Indexes, c.Constraints }
            .All(state => Coverage.Contains(state, StringComparer.Ordinal)), "coverage");
        var strict = snapshot.SourceKind == "catalog";
        var dbs = new HashSet<string?>(StringComparer.Ordinal);
        foreach (var database in snapshot.Databases!)
            Require(database is not null && (database.Name is null ? !strict : SafeName(database.Name)) &&
                SafeOptionalName(database.Collation) && database.CompatibilityLevel is null or (>= 60 and <= 999) &&
                dbs.Add(database.Name), "database");
        var names = new HashSet<(string?, string?, string, string)>();
        var ids = new HashSet<(string?, int)>();
        var totalCols = 0;
        var totalIndexes = 0;
        var relations = 0;
        foreach (var item in snapshot.Objects!)
        {
            Require(item is not null && SafeName(item.Name) && SafeOptionalName(item.Schema) &&
                (!strict || item.Schema is not null) && dbs.Contains(item.Database) &&
                item.Kind is "table" or "table-type" or "view" or "synonym" &&
                item.State is "provided" or "partial" or "conflict" or "unsupported" &&
                item.ObjectId is null or > 0 && names.Add((item.Database, item.Schema, item.Name, item.Kind)) &&
                (item.ObjectId is not int id || ids.Add((item.Database, id))), "object");
            Require(item!.Columns is not null && item.Indexes is not null && item.Constraints is not null, "object-fields");
            totalCols += item.Columns.Count;
            totalIndexes += item.Indexes.Count;
            Require(totalCols <= MaxColumns && totalIndexes <= MaxIndexes && item.Columns.Count <= 4096, "metadata-limit");
            var columns = new HashSet<string>(StringComparer.Ordinal);
            var colIds = new HashSet<int>();
            var nullableColumns = strict && item.Constraints.Any(constraint => constraint?.Kind == "primary-key")
                ? new HashSet<string>(StringComparer.Ordinal) : null;
            foreach (var column in item.Columns)
            {
                Require(column is not null && SafeName(column.Name) && columns.Add(column.Name) &&
                    (column.ColumnId is null || column.ColumnId > 0 && colIds.Add(column.ColumnId.Value)) &&
                    SafeOptionalName(column.Collation) && Expression(column.Expression) && Expression(column.Default) &&
                    column.NullEvidence is null or "declaration" or "primary-key" or "catalog" &&
                    ValidType(column.Type), "column");
                if (column!.Nullable == true) nullableColumns?.Add(column.Name);
            }
            var indexes = new HashSet<string>(StringComparer.Ordinal);
            var indexIds = new HashSet<int>();
            foreach (var index in item.Indexes)
            {
                Require(index is not null && SafeOptionalName(index.Name) &&
                    (index.Name is null || indexes.Add(index.Name)) &&
                    (index.IndexId is null || index.IndexId >= 0 && indexIds.Add(index.IndexId.Value)) &&
                    index.Kind is "heap" or "clustered" or "nonclustered" or "columnstore" or "xml" or "spatial" or "hash" or "other" &&
                    Expression(index.Filter) && Expression(index.Partition) && index.Columns is not null, "index");
                Require(index!.Filtered != false || index.Filter is null, "index-filter");
                relations += 1 + index.Columns.Count;
                Require(relations <= MaxRelations, "relation-limit");
                var indexColumns = new HashSet<string>(StringComparer.Ordinal);
                var ordinals = new HashSet<int>();
                foreach (var col in index.Columns)
                    Require(col is not null && columns.Contains(col.Name) && indexColumns.Add(col.Name) &&
                        col.KeyOrdinal is >= 0 and <= 4096 && col.PartitionOrdinal is null or (>= 0 and <= 4096) &&
                        (col.KeyOrdinal == 0 || !col.Included && ordinals.Add(col.KeyOrdinal)) &&
                        (!col.Included || col.KeyOrdinal == 0), "index-column");
                if (index.Kind is "clustered" or "nonclustered")
                    Require(ordinals.Count != 0 && Enumerable.Range(1, ordinals.Count).All(ordinals.Contains), "key-order");
            }
            var constraints = new HashSet<string>(StringComparer.Ordinal);
            foreach (var constraint in item.Constraints)
            {
                Require(constraint is not null && SafeOptionalName(constraint.Name) && Expression(constraint.Definition) &&
                    (constraint.Name is null || constraints.Add(constraint.Name) || !strict && item.State == "conflict") &&
                    constraint.Kind is "primary-key" or "unique" or "check" or "default" or "foreign-key" or "other" &&
                    constraint.Columns is not null && constraint.Columns.All(name => columns.Contains(name) || !strict && item.State == "conflict") &&
                    (nullableColumns is null || constraint.Kind != "primary-key" || !constraint.Columns.Any(nullableColumns.Contains)) &&
                    (constraint.IndexId is null || indexIds.Contains(constraint.IndexId.Value)), "constraint");
                relations += 1 + constraint!.Columns.Count;
                Require(relations <= MaxRelations, "relation-limit");
            }
        }
        Require(snapshot.Issues is null || snapshot.Issues.All(issue => issue is not null && issue.Code is
            "unsupported-name" or "duplicate-object" or "conflicting-definition" or "unresolved-target" or "unsupported-ddl" or "opaque-ddl" &&
            issue.Line is null or > 0 && issue.Column is null or > 0), "issues");
        return snapshot;
    }

    internal static bool SafeName(string? text)
    {
        if (text is not { Length: > 0 and <= 128 } || string.IsNullOrWhiteSpace(text) || !ValidText(text)) return false;
        foreach (var character in text)
            if (char.IsControl(character)) return false;
        return true;
    }

    private static bool SafeOptionalName(string? text) => text is null || SafeName(text);
    private static bool Expression(string? text) => text is null || text.Length <= 16384 && ValidText(text);

    internal static bool ValidText(string text)
    {
        foreach (var rune in text.EnumerateRunes())
            if (rune.Value == 0 || rune == Rune.ReplacementChar) return false;
        return true;
    }

    private static bool ValidType(SchemaType? type)
    {
        if (type is null || !SafeName(type.Name) || !SafeOptionalName(type.SystemName) ||
            type.MaxLength is < -1 or > 32767 || type.Precision is < 0 or > 255 || type.Scale is < 0 or > 255) return false;
        if (type.Alias == false && type.SystemName is { } baseName &&
            !type.Name.Equals(baseName, StringComparison.OrdinalIgnoreCase)) return false;
        if (type.SystemName is not { } name || !SchemaTypes.Supported.Contains(name)) return true;
        return name switch
        {
            "nchar" or "nvarchar" => type.MaxLength is null || (name == "nvarchar" && type.MaxLength == -1) ||
                type.MaxLength is > 0 and <= 8000 && type.MaxLength.Value % 2 == 0,
            "char" or "varchar" or "binary" or "varbinary" => type.MaxLength is null or (> 0 and <= 8000) ||
                type.MaxLength == -1 && name is "varchar" or "varbinary",
            "decimal" or "numeric" => (type.Precision is null or (>= 1 and <= 38)) &&
                (type.Scale is null || type.Scale <= (type.Precision ?? 38)) &&
                (type.MaxLength is null || type.Precision is null || type.MaxLength == SchemaTypes.DecimalBytes(type.Precision.Value)),
            "time" or "datetime2" or "datetimeoffset" => type.Scale is null or (>= 0 and <= 7) &&
                (type.MaxLength is null || type.Scale is null || type.MaxLength == SchemaTypes.TemporalBytes(name, type.Scale.Value)),
            "float" => type.MaxLength is null or 4 or 8 && type.Precision is null or (>= 1 and <= 53) &&
                (type.MaxLength is null || type.Precision is null || type.MaxLength == (type.Precision <= 24 ? 4 : 8)),
            _ => type.MaxLength is null || type.MaxLength == SchemaTypes.FixedBytes(name)
        };
    }

    private static void Require([System.Diagnostics.CodeAnalysis.DoesNotReturnIf(false)] bool valid, string code)
    {
        if (!valid) throw new SchemaInputException(code);
    }
}
