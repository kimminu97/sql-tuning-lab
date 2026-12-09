using System.Globalization;
using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Schema;

internal sealed class SchemaLookup
{
    // Use these groups to detect possible collisions. Successful binding still requires an ordinal match.
    internal static readonly StringComparer IdentifierVariants = StringComparer.Create(CultureInfo.InvariantCulture,
        CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace | CompareOptions.IgnoreKanaType | CompareOptions.IgnoreWidth);
    private sealed class ObjectVariants : IEqualityComparer<(string? Db, string? Schema, string Name, string Kind)>
    {
        public bool Equals((string? Db, string? Schema, string Name, string Kind) a,
            (string? Db, string? Schema, string Name, string Kind) b) => a.Kind == b.Kind &&
            IdentifierVariants.Equals(a.Db, b.Db) && IdentifierVariants.Equals(a.Schema, b.Schema) &&
            IdentifierVariants.Equals(a.Name, b.Name);

        public int GetHashCode((string? Db, string? Schema, string Name, string Kind) value) =>
            HashCode.Combine(value.Db is null ? 0 : IdentifierVariants.GetHashCode(value.Db),
                value.Schema is null ? 0 : IdentifierVariants.GetHashCode(value.Schema),
                IdentifierVariants.GetHashCode(value.Name), value.Kind);
    }

    private readonly Dictionary<(string? Db, string? Schema, string Name, string Kind), SchemaObject> exact;
    private readonly ILookup<(string? Db, string? Schema, string Name, string Kind), SchemaObject> variants;
    private readonly Dictionary<SchemaObject, IReadOnlyDictionary<string, SchemaColumn>> columns = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<SchemaObject, IReadOnlyDictionary<string, int>> indexKeys = new(ReferenceEqualityComparer.Instance);
    public SchemaUse Use { get; }

    public SchemaLookup(SchemaUse use)
    {
        Use = use;
        exact = use.Snapshot.Objects.ToDictionary(item => (item.Database, item.Schema, item.Name, item.Kind));
        variants = use.Snapshot.Objects.ToLookup(item => (item.Database, item.Schema, item.Name, item.Kind), new ObjectVariants());
    }

    internal (SchemaObject? Object, string State) Find(SchemaObjectName name, string? db, string kind = "table")
    {
        if (SchemaDdl.Name(name, db) is not { } parts) return (null, "unsupported");
        var schema = parts.Schema ?? Use.DefaultSchema;
        if (schema is null || parts.Schema is null && name.DatabaseIdentifier is not null && parts.Database != Use.Database)
            return (null, "unknown-context");
        return Find(parts.Database, schema, parts.Name, kind, allowUnscoped: parts.Database == Use.Database,
            allowSchemaDefault: parts.Schema is null);
    }

    internal (SchemaObject? Object, string State) Find(string? db, string schema, string name, string kind = "table",
        bool allowUnscoped = false, bool allowSchemaDefault = false)
    {
        if (db is null && Use.Snapshot.Databases.Any(database => database.Name is not null))
            return (null, "unknown-context");
        var candidates = new List<SchemaObject>(2);
        var similar = false;
        Add(db, schema);
        if (allowSchemaDefault) Add(db, null);
        if (allowUnscoped && db is not null && Use.Snapshot.SourceKind == "ddl")
        {
            Add(null, schema);
            if (allowSchemaDefault) Add(null, null);
        }
        if (candidates.Count > 1) return (candidates[0], "conflict");
        if (similar) return (candidates.FirstOrDefault(), "ambiguous");
        if (candidates.Count == 1)
        {
            var item = candidates[0];
            return (item, item.State == "provided" ? "bound" : item.State == "conflict" ? "conflict" : "unsupported");
        }
        if (kind == "table" && (exact.ContainsKey((db, schema, name, "view")) || exact.ContainsKey((db, schema, name, "synonym"))))
            return (null, "unsupported");
        return (null, "not-recorded");

        void Add(string? database, string? owner)
        {
            var key = (database, owner, name, kind);
            if (exact.TryGetValue(key, out var item)) candidates.Add(item);
            similar |= variants[key].Any(other => !ReferenceEquals(other, item));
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
            known = item.Columns.Select(column => column.Name).ToLookup(value => value, IdentifierVariants);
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

    internal bool HasPartialColumns => Use.Snapshot.SourceKind == "catalog" && Use.Snapshot.Coverage.Columns != "provided";
}
