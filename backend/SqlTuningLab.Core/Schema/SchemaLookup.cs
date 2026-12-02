using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Schema;

internal sealed class SchemaLookup
{
    private readonly Dictionary<(string? Db, string? Schema, string Name, string Kind), SchemaObject> exact;
    private readonly ILookup<(string? Db, string? Schema, string Name, string Kind), SchemaObject> variants;
    private readonly Dictionary<SchemaObject, IReadOnlyDictionary<string, SchemaColumn>> columns = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<SchemaObject, IReadOnlyDictionary<string, int>> indexKeys = new(ReferenceEqualityComparer.Instance);
    public SchemaUse Use { get; }

    public SchemaLookup(SchemaUse use)
    {
        Use = use;
        exact = use.Snapshot.Objects.ToDictionary(item => (item.Database, item.Schema, item.Name, item.Kind));
        variants = use.Snapshot.Objects.ToLookup(item => Fold(item.Database, item.Schema, item.Name, item.Kind));
    }

    internal (SchemaObject? Object, string State) Find(SchemaObjectName name, string? db, string kind = "table")
    {
        if (SchemaDdl.Name(name, db) is not { } parts) return (null, "unsupported");
        var schema = parts.Schema ?? Use.DefaultSchema;
        if (schema is null) return (null, "unknown-context");
        return Find(parts.Database, schema, parts.Name, kind, allowUnscoped: true,
            allowSchemaDefault: parts.Schema is null);
    }

    internal (SchemaObject? Object, string State) Find(string? db, string schema, string name, string kind = "table",
        bool allowUnscoped = false, bool allowSchemaDefault = false)
    {
        if (db is null && Use.Snapshot.Databases.Any(database => database.Name is not null))
            return (null, "unknown-context");
        var candidates = new List<SchemaObject>(2);
        Add(db, schema);
        if (allowSchemaDefault) Add(db, null);
        if (allowUnscoped && db is not null && Use.Snapshot.SourceKind == "ddl")
        {
            Add(null, schema);
            if (allowSchemaDefault) Add(null, null);
        }
        if (candidates.Count > 1) return (candidates[0], "conflict");
        if (candidates.Count == 1)
        {
            var item = candidates[0];
            if (variants[Fold(item.Database, item.Schema, name, kind)].Skip(1).Any()) return (item, "ambiguous");
            return (item, item.State == "provided" ? "bound" : item.State == "conflict" ? "conflict" : "unsupported");
        }
        if (variants[Fold(db, schema, name, kind)].Any() ||
            allowUnscoped && variants[Fold(null, schema, name, kind)].Any()) return (null, "ambiguous");
        if (kind == "table" && (exact.ContainsKey((db, schema, name, "view")) || exact.ContainsKey((db, schema, name, "synonym"))))
            return (null, "unsupported");
        return (null, "not-recorded");

        void Add(string? database, string? owner)
        {
            if (exact.TryGetValue((database, owner, name, kind), out var item)) candidates.Add(item);
        }
    }

    internal IReadOnlyDictionary<string, SchemaColumn> Columns(SchemaObject item)
    {
        if (!columns.TryGetValue(item, out var known))
        {
            known = item.Columns.ToDictionary(col => col.Name, StringComparer.Ordinal);
            columns.Add(item, known);
        }
        return known;
    }

    private readonly Dictionary<SchemaObject, ILookup<string, string>> columnVariants = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<SchemaObject, int> checkCounts = new(ReferenceEqualityComparer.Instance);

    internal bool AmbiguousColumn(SchemaObject item, string name)
    {
        if (!columnVariants.TryGetValue(item, out var known))
        {
            known = item.Columns.Select(column => column.Name).ToLookup(value => value, StringComparer.OrdinalIgnoreCase);
            columnVariants.Add(item, known);
        }
        return known[name].Any(value => value != name);
    }

    internal int CheckCount(SchemaObject item)
    {
        if (!checkCounts.TryGetValue(item, out var count))
        {
            count = item.Constraints.Count(row => row.Kind == "check");
            checkCounts.Add(item, count);
        }
        return count;
    }

    internal int KeyCount(SchemaObject item, string column)
    {
        if (!indexKeys.TryGetValue(item, out var known))
        {
            known = item.Indexes.Where(index => index.Kind is "clustered" or "nonclustered")
                .SelectMany(index => index.Columns.Where(key => key.KeyOrdinal > 0))
                .GroupBy(key => key.Name, StringComparer.Ordinal).ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
            indexKeys.Add(item, known);
        }
        return known.GetValueOrDefault(column);
    }

    private static (string?, string?, string, string) Fold(string? db, string? schema, string name, string kind) =>
        (db?.ToUpperInvariant(), schema?.ToUpperInvariant(), name.ToUpperInvariant(), kind);
}
