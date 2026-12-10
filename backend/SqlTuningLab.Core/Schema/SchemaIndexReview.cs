using System.Numerics;
using SqlTuningLab.Core.ExecutionPlans;

namespace SqlTuningLab.Core.Schema;

public sealed record SchemaIndexRelation(string? Name, string Relation, int CommonKeys, bool? Unique, bool? Filtered,
    bool? Disabled, bool? Hypothetical, string Kind, IReadOnlyList<string>? MissingIncludes = null);
public sealed record SchemaIndexAssessment(string State, string? HoldReason, int? KeyBytes, int? FixedBytes, int? KeyCount,
    int? KeyByteLimit, int? KeyCountLimit, string KeyStatus, bool? IndexesComplete,
    IReadOnlyList<SchemaIndexRelation> Relations, IReadOnlyList<string> ImplicitLocatorKeys,
    IndexDraftResult? Draft = null, int Unreviewed = 0);
public sealed record SchemaIndexSummary(int Reviewed, int Unreviewed, int KeyChecks, IReadOnlyDictionary<string, int> Relations);
public sealed record ExistingIndexPair(string? Left, string? Right, string Relation, int CommonKeys);
public sealed record ExistingIndexPairs(IReadOnlyList<ExistingIndexPair> Rows, long Unreviewed, long Possible, long Ineligible)
{
    public int Reviewed => Rows.Count;
}

public static class SchemaIndexReview
{
    private const int MaxIndexReview = 1024;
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
        var layouts = new Dictionary<SchemaObject, Layout[]>(ReferenceEqualityComparer.Instance);
        foreach (var input in proposals.Take(maximum))
        {
            token.ThrowIfCancellationRequested();
            var result = Review(use, lookup, input, false, layouts);
            if (result.State != "bound") continue;
            reviewed++;
            if (result.KeyCount.HasValue) keyChecks++;
            foreach (var relation in result.Relations)
                counts[relation.Relation] = counts.GetValueOrDefault(relation.Relation) + 1;
        }
        return new(reviewed, proposals.Count - reviewed, keyChecks, counts);
    }

    private static SchemaIndexAssessment Review(SchemaUse use, SchemaLookup catalog, IndexDraftInput input, bool generate,
        Dictionary<SchemaObject, Layout[]>? layouts = null)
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
        var sized = keys.Where(column => !column.Computed && column.Type.Alias == false &&
            column.Type.SystemName is { } name && SchemaTypes.Supported.Contains(name) &&
            column.Type.MaxLength is > 0).ToArray();
        var unknownType = sized.Length != keys.Count;
        var bytes = unknownType ? (int?)null : sized.Sum(column => column.Type.MaxLength!.Value);
        var knownFixedBytes = sized.Where(column => !Variable(column.Type.SystemName)).Sum(column => column.Type.MaxLength!.Value);
        var fixedBytes = unknownType ? (int?)null : knownFixedBytes;
        var hardLimit = countLimit < keys.Count || knownFixedBytes > byteLimit;
        var exceedsVariable = bytes > byteLimit && !hardLimit;
        var keyStatus = unsupported ? "unsupported-key" : hardLimit ? "hard-limit" : unknownType ? "type-unknown" :
            byteLimit is null ? "version-unknown" : exceedsVariable ? "declared-over-variable" : "within-declared-limit";
        var proposed = new Layout(new(null, null, "nonclustered", false, false, false, false, null, false, false, []),
            prepared.Keys.ToArray(), Enumerable.Repeat<bool?>(false, keys.Count).ToArray(),
            prepared.Includes.ToHashSet(StringComparer.Ordinal));
        var existingLayouts = layouts is null ? obj.Indexes.Take(MaxIndexReview).Select(LayoutOf) : GetLayouts(layouts, obj);
        var catalogState = use.Snapshot.SourceKind == "catalog";
        var relations = existingLayouts
            .Select(existing => (Existing: existing, Relation: Relate(proposed, existing, catalogState)))
            .Where(row => row.Relation.Relation != "none").Select(row =>
                new SchemaIndexRelation(row.Existing.Metadata.Name, row.Relation.Relation, row.Relation.Common,
                    row.Existing.Metadata.Unique, row.Existing.Metadata.Filtered, row.Existing.Metadata.Disabled,
                    row.Existing.Metadata.Hypothetical, row.Existing.Metadata.Kind,
                    row.Relation.Relation is "key-prefix" or "exact" or "includes-covered" or "includes-extension" or "includes-different"
                        ? prepared.Includes.Where(column => !row.Existing.Includes.Contains(column) &&
                            !row.Existing.Keys.Contains(column, StringComparer.Ordinal)).ToArray()
                        : null)).ToArray();
        var clustered = obj.Indexes.Where(index => index.Kind == "clustered").Take(2).ToArray();
        var implicitKeys = clustered is [{ Disabled: false, Hypothetical: false, Filtered: false } locator]
            ? LayoutOf(locator).Keys.Except(proposed.Keys, StringComparer.Ordinal).Except(proposed.Includes, StringComparer.Ordinal).ToArray()
            : [];
        var build = version is { } knownVersion ? $"{knownVersion}.0" : input.Build;
        var suggestedName = IndexDraftService.DraftName(prepared);
        var collision = obj.Indexes.Any(index => string.Equals(index.Name, suggestedName, StringComparison.OrdinalIgnoreCase));
        var duplicate = relations.Any(row => row.Relation is "exact" or "includes-covered");
        var hold = collision ? "schema-index-name" : duplicate ? "schema-existing-index" :
            unsupported ? "schema-key-type" : hardLimit ? "schema-key-limit" : unknownType ? "schema-key-unknown" : null;
        var draft = generate && hold is null ? IndexDraftService.Generate(input with { Build = build }) : null;
        hold ??= draft?.HoldReason;
        return new("bound", hold, bytes, fixedBytes, keys.Count, byteLimit, countLimit, keyStatus, obj.IndexesComplete, relations,
            implicitKeys, hold is null ? draft : null, Math.Max(0, obj.Indexes.Count - MaxIndexReview));
    }

    private static Layout[] GetLayouts(Dictionary<SchemaObject, Layout[]> layouts, SchemaObject obj)
    {
        if (layouts.TryGetValue(obj, out var existing)) return existing;
        var normalized = obj.Indexes.Take(MaxIndexReview).Select(LayoutOf).ToArray();
        layouts.Add(obj, normalized);
        return normalized;
    }

    public static ExistingIndexPairs Existing(SchemaUse use, int objectIndex)
    {
        SchemaInput.ValidateUse(use);
        if (objectIndex < 0 || objectIndex >= use.Snapshot.Objects.Count) throw new SchemaInputException("object");
        var indexes = use.Snapshot.Objects[objectIndex].Indexes.Select(LayoutOf).ToArray();
        var candidates = indexes.Where(item => Rowstore(item.Metadata)).ToArray();
        var wordCount = (candidates.Length + 63) / 64;
        var byKey = candidates.SelectMany((item, i) => item.Keys.Select(key => (key, i)))
            .GroupBy(row => row.key, StringComparer.Ordinal).ToDictionary(group => group.Key, group =>
            {
                var positions = group.Select(row => row.i).ToArray();
                if (positions.Length < 64) return (Positions: positions, Mask: (ulong[]?)null);
                var mask = new ulong[wordCount];
                foreach (var i in positions) mask[i / 64] |= 1UL << (i % 64);
                return (Positions: positions, Mask: (ulong[]?)mask);
            }, StringComparer.Ordinal);
        const int maxPairs = 2048;
        var rows = new List<ExistingIndexPair>();
        var pool = new ulong[wordCount];
        long comparable = 0;
        for (var i = 0; i < candidates.Length; i++)
        {
            var left = candidates[i];
            Array.Clear(pool);
            foreach (var key in left.Keys)
            {
                var (positions, mask) = byKey[key];
                if (mask is null)
                    foreach (var j in positions) pool[j / 64] |= 1UL << (j % 64);
                else
                    for (var word = i / 64; word < wordCount; word++) pool[word] |= mask[word];
            }
            // Count each comparable pair once, even if it shares several keys. Only evaluate rows within the budget.
            pool[i / 64] &= (ulong.MaxValue << (i % 64)) & ~(1UL << (i % 64));
            for (var word = i / 64; word < wordCount; word++)
            {
                var current = pool[word];
                comparable += BitOperations.PopCount(current);
                while (current != 0 && rows.Count < maxPairs)
                {
                    var right = candidates[word * 64 + BitOperations.TrailingZeroCount(current)];
                    current &= current - 1;
                    var relation = Relate(left, right, use.Snapshot.SourceKind == "catalog");
                    rows.Add(new(left.Metadata.Name, right.Metadata.Name, relation.Relation, relation.Common));
                }
            }
        }
        var possible = (long)indexes.Length * (indexes.Length - 1) / 2;
        return new(rows, comparable - rows.Count, possible, possible - comparable);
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

    private static (string Relation, int Common) Relate(Layout left, Layout right, bool catalogState)
    {
        var common = left.Keys.Count(right.Keys.ToHashSet(StringComparer.Ordinal).Contains);
        if (!Rowstore(left.Metadata) || !Rowstore(right.Metadata)) return ("special-index", common);
        if (common == 0) return ("none", 0);
        if (left.Metadata.Filtered != false || right.Metadata.Filtered != false) return ("filtered-or-unknown", common);
        if (left.Metadata.Disabled == true || right.Metadata.Disabled == true ||
            left.Metadata.Hypothetical == true || right.Metadata.Hypothetical == true) return ("inactive", common);
        if (catalogState && (left.Metadata.Disabled is null || right.Metadata.Disabled is null ||
            left.Metadata.Hypothetical is null || right.Metadata.Hypothetical is null)) return ("availability-unknown", common);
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
