using SqlTuningLab.Core.ExecutionPlans;

namespace SqlTuningLab.Core.Schema;

public sealed record SchemaIndexRelation(string? Name, string Relation, int CommonKeys, bool? Unique, bool? Filtered,
    bool? Disabled, bool? Hypothetical, string Kind);
public sealed record SchemaIndexAssessment(string State, string? HoldReason, int? KeyBytes, int? FixedBytes, int? KeyCount,
    int? KeyByteLimit, int? KeyCountLimit, string KeyStatus, bool? IndexesComplete,
    IReadOnlyList<SchemaIndexRelation> Relations, IReadOnlyList<string> ImplicitLocatorKeys,
    IndexDraftResult? Draft = null, int Unreviewed = 0);
public sealed record SchemaIndexSummary(int Reviewed, int Unreviewed, int KeyChecks, IReadOnlyDictionary<string, int> Relations);
public sealed record ExistingIndexPair(string? Left, string? Right, string Relation, int CommonKeys);
public sealed record ExistingIndexPairs(IReadOnlyList<ExistingIndexPair> Rows, long Unreviewed);

public static class SchemaIndexReview
{
    private sealed record Layout(SchemaIndex Metadata, string[] Keys, bool?[] Directions, HashSet<string> Includes);

    public static SchemaIndexAssessment Review(SchemaUse use, IndexDraftInput input, bool generate = false)
    {
        SchemaInput.ValidateUse(use);
        return Review(use, new SchemaLookup(use), input, generate);
    }

    public static SchemaIndexSummary Summarize(SchemaUse use, IReadOnlyList<IndexDraftInput> proposals, CancellationToken token)
    {
        SchemaInput.ValidateUse(use);
        var lookup = new SchemaLookup(use);
        const int maximum = 512;
        var reviewed = 0;
        var keyChecks = 0;
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var input in proposals.Take(maximum))
        {
            token.ThrowIfCancellationRequested();
            var result = Review(use, lookup, input, false);
            if (result.State != "bound") continue;
            reviewed++;
            if (result.KeyCount.HasValue) keyChecks++;
            foreach (var relation in result.Relations)
                counts[relation.Relation] = counts.GetValueOrDefault(relation.Relation) + 1;
        }
        return new(reviewed, proposals.Count - reviewed, keyChecks, counts);
    }

    private static SchemaIndexAssessment Review(SchemaUse use, SchemaLookup catalog, IndexDraftInput input, bool generate)
    {
        var prepared = IndexDraftService.Prepare(input, 4096);
        if (prepared.Eligibility.HoldReason is { } legacyHold)
            return Empty("unsupported", legacyHold);
        if (prepared.Target is not { } target) return Empty("unsupported", "target");
        var (obj, state) = catalog.Find(target.Database, target.Schema, target.Table, allowUnscoped: true);
        if (!use.PlanConfirmed)
            return Empty(obj is null ? state : "name-only", generate ? "schema-environment" : null);
        if (state != "bound" || obj is null)
            return Empty(state, generate ? "schema-target" : null);
        if (obj.Database is null && use.Database != target.Database)
            return Empty("unknown-context", generate ? "schema-environment" : null);

        var recorded = catalog.Columns(obj);
        var keys = new List<SchemaColumn>();
        foreach (var name in prepared.Keys)
        {
            if (!recorded.TryGetValue(name, out var column) || catalog.AmbiguousColumn(obj, name))
                return Empty("bound", "schema-column") with { IndexesComplete = obj.IndexesComplete };
            keys.Add(column);
        }
        foreach (var name in prepared.Includes)
        {
            if (!recorded.TryGetValue(name, out var column) || catalog.AmbiguousColumn(obj, name))
                return Empty("bound", "schema-column") with { IndexesComplete = obj.IndexesComplete };
            if (column.Type.SystemName is "text" or "ntext" or "image")
                return Empty("bound", "schema-include-type") with { IndexesComplete = obj.IndexesComplete };
        }

        var planColumns = input.ColumnGroups?.SelectMany(group => group?.Columns ?? []) ?? [];
        if (planColumns.Any(col => IndexDraftService.ReadIdentifier(col?.Name) is { } name && col?.ColumnId is int planId &&
                recorded.GetValueOrDefault(name)?.ColumnId is int suppliedId && suppliedId != planId))
            return Empty("conflict", "schema-column-id") with { IndexesComplete = obj.IndexesComplete };

        var server = use.Snapshot.ServerEnvironment;
        var engineMajor = server?.EngineEdition is 2 or 3 or 4 ? server.ProductMajorVersion : null;
        if (engineMajor is int major && Version.TryParse(input.Build, out var planBuild) && planBuild.Major != major)
            return Empty("conflict", "schema-version") with { IndexesComplete = obj.IndexesComplete };
        var version = engineMajor is >= 10 and <= 17 ? engineMajor : null;
        int? byteLimit = version is null ? null : version >= 13 ? 1700 : 900;
        int? countLimit = version is null ? null : version >= 13 ? 32 : 16;
        var unsupported = keys.Any(column => column.Type.MaxLength == -1 ||
            column.Type.SystemName is "image" or "ntext" or "text" or "xml" or "geography" or "geometry" or "vector");
        var unknownType = keys.Any(column => column.Computed || column.Type.Alias != false ||
            column.Type.SystemName is null || !SchemaTypes.Supported.Contains(column.Type.SystemName) ||
            column.Type.MaxLength is null or <= 0);
        var bytes = unknownType ? (int?)null : keys.Sum(column => column.Type.MaxLength!.Value);
        var fixedBytes = unknownType ? (int?)null : keys.Where(column => !Variable(column.Type.SystemName))
            .Sum(column => column.Type.MaxLength!.Value);
        var hardLimit = countLimit < keys.Count || fixedBytes > byteLimit;
        var exceedsVariable = bytes > byteLimit && !hardLimit;
        var keyStatus = unsupported ? "unsupported-key" : hardLimit ? "hard-limit" : unknownType ? "type-unknown" :
            byteLimit is null ? "version-unknown" : exceedsVariable ? "declared-over-variable" : "within-declared-limit";
        var proposed = new Layout(new(null, null, "nonclustered", false, false, false, false, null, false, false, []),
            prepared.Keys.ToArray(), Enumerable.Repeat<bool?>(false, keys.Count).ToArray(),
            prepared.Includes.ToHashSet(StringComparer.Ordinal));
        const int maxIndexReview = 1024;
        var known = obj.Indexes.Take(maxIndexReview).Select(LayoutOf).ToArray();
        var relations = known.Select(existing => (Existing: existing, Relation: Relate(proposed, existing)))
            .Where(row => row.Relation.Relation != "none").Select(row =>
                new SchemaIndexRelation(row.Existing.Metadata.Name, row.Relation.Relation, row.Relation.Common,
                    row.Existing.Metadata.Unique, row.Existing.Metadata.Filtered, row.Existing.Metadata.Disabled,
                    row.Existing.Metadata.Hypothetical, row.Existing.Metadata.Kind)).ToArray();
        var implicitKeys = known.Where(existing => existing.Metadata.Kind == "clustered" && existing.Metadata.Disabled == false)
            .SelectMany(existing => existing.Keys).Distinct(StringComparer.Ordinal).Except(proposed.Keys)
            .Except(proposed.Includes).ToArray();
        var build = version is { } knownVersion ? $"{knownVersion}.0" : input.Build;
        var suggestedName = IndexDraftService.DraftName(prepared);
        var collision = obj.Indexes.Any(index => string.Equals(index.Name, suggestedName, StringComparison.OrdinalIgnoreCase));
        var duplicate = relations.Any(row => row.Relation is "exact" or "includes-covered");
        var hold = collision ? "schema-index-name" : duplicate ? "schema-existing-index" :
            unsupported ? "schema-key-type" : hardLimit ? "schema-key-limit" : unknownType ? "schema-key-unknown" : null;
        var draft = generate && hold is null ? IndexDraftService.Generate(input with { Build = build }) : null;
        hold ??= draft?.HoldReason;
        return new("bound", hold, bytes, fixedBytes, keys.Count, byteLimit, countLimit, keyStatus, obj.IndexesComplete, relations,
            implicitKeys, hold is null ? draft : null, Math.Max(0, obj.Indexes.Count - maxIndexReview));
    }

    public static ExistingIndexPairs Existing(SchemaUse use, int objectIndex)
    {
        SchemaInput.ValidateUse(use);
        if (objectIndex < 0 || objectIndex >= use.Snapshot.Objects.Count) throw new SchemaInputException("object");
        var indexes = use.Snapshot.Objects[objectIndex].Indexes.Select(LayoutOf).ToArray();
        var candidates = indexes.Where(item => Rowstore(item.Metadata) && item.Keys.Length > 0)
            .SelectMany((item, i) => item.Keys.Distinct(StringComparer.Ordinal).Select(key => (key, i, item)))
            .ToLookup(row => row.key, StringComparer.Ordinal);
        const int maxPairs = 2048;
        var seen = new HashSet<(int, int)>();
        var rows = new List<ExistingIndexPair>();
        foreach (var group in candidates)
        {
            foreach (var left in group)
            {
                foreach (var right in group)
                {
                    if (left.i >= right.i || !seen.Add((left.i, right.i))) continue;
                    var relation = Relate(left.item, right.item);
                    rows.Add(new(left.item.Metadata.Name, right.item.Metadata.Name, relation.Relation, relation.Common));
                    if (seen.Count >= maxPairs)
                        return new(rows, Math.Max(0, (long)indexes.Length * (indexes.Length - 1) / 2 - seen.Count));
                }
            }
        }
        return new(rows, 0);
    }

    private static bool Rowstore(SchemaIndex index) => index.Kind is "clustered" or "nonclustered";
    private static bool Variable(string? type) => type is "varchar" or "nvarchar" or "varbinary";
    private static SchemaIndexAssessment Empty(string state, string? hold) =>
        new(state, hold, null, null, null, null, null, "type-unknown", null, [], []);

    private static Layout LayoutOf(SchemaIndex index)
    {
        var keys = index.Columns.Where(column => column.KeyOrdinal > 0).OrderBy(column => column.KeyOrdinal).ToArray();
        return new(index, keys.Select(key => key.Name).ToArray(), keys.Select(key => key.Descending).ToArray(),
            index.Columns.Where(column => column.Included).Select(column => column.Name).ToHashSet(StringComparer.Ordinal));
    }

    private static (string Relation, int Common) Relate(Layout left, Layout right)
    {
        var common = left.Keys.Count(right.Keys.ToHashSet(StringComparer.Ordinal).Contains);
        if (!Rowstore(left.Metadata) || !Rowstore(right.Metadata)) return ("special-index", common);
        if (common == 0) return ("none", 0);
        if (left.Metadata.Filtered != false || right.Metadata.Filtered != false) return ("filtered-or-unknown", common);
        if (left.Metadata.Disabled == true || right.Metadata.Disabled == true ||
            left.Metadata.Hypothetical == true || right.Metadata.Hypothetical == true) return ("inactive", common);
        if (left.Metadata.Unique != right.Metadata.Unique || left.Metadata.PrimaryKey == true || right.Metadata.PrimaryKey == true ||
            left.Metadata.UniqueConstraint == true || right.Metadata.UniqueConstraint == true)
            return ("uniqueness-or-constraint", common);
        var prefix = 0;
        while (prefix < Math.Min(left.Keys.Length, right.Keys.Length) && left.Keys[prefix] == right.Keys[prefix]) prefix++;
        if (prefix == Math.Min(left.Keys.Length, right.Keys.Length) &&
            Enumerable.Range(0, prefix).Any(i => left.Directions[i] is null || left.Directions[i] != right.Directions[i]))
            return ("direction-or-unknown", common);
        if (prefix == left.Keys.Length && prefix == right.Keys.Length)
        {
            if (left.Includes.SetEquals(right.Includes)) return ("exact", common);
            if (right.Includes.IsSupersetOf(left.Includes)) return ("includes-covered", common);
            if (left.Includes.IsSupersetOf(right.Includes)) return ("includes-extension", common);
            return ("includes-different", common);
        }
        if (prefix == Math.Min(left.Keys.Length, right.Keys.Length)) return ("key-prefix", common);
        return common == left.Keys.Length && common == right.Keys.Length ? ("key-order", common) : ("shared-key", common);
    }
}
