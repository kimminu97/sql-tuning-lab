using System.Globalization;
using System.Text.Json.Serialization;
using System.Xml.Linq;

namespace SqlTuningLab.Core.ExecutionPlans;

public sealed record MissingIndexGroupRecord(string GroupKey, int GroupIndex, double? Impact, string ImpactStatus, int SuggestionCount);
public sealed record MissingIndexDetails(string PlanKey, string GroupKey, string SuggestionKey, int SuggestionIndex,
    int? TargetToken, IReadOnlyList<IndexColumnGroup?> ColumnGroups, IndexDraftEligibility Draft);
public sealed record IndexAccessEvidence(int? TargetToken, bool ObjectRecorded, bool IndexRecorded, bool AliasRecorded,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IndexAccessColumns? Output,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IndexAccessColumns? Residual,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IndexAccessColumns? Seek,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] SchemaPlanObject? SchemaObject = null);
public sealed record SchemaPlanObject(string Database, string Schema, string Table, string? Index);
public sealed record IndexAccessColumns(int Local, int OtherObject, int Unresolved, int Computed, bool Complex,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<int>? ProposalColumnIds);

/// <summary>Relates numbers within one QueryPlan. Schema object names are available only in the local opt-in analysis.</summary>
internal sealed class IndexQueryEvidence(bool schemaObjects = false)
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    private static readonly HashSet<string> SeekContainers = ["SeekPredicate", "SeekPredicateNew", "SeekPredicatePart", "SeekKeys",
        "Prefix", "StartRange", "EndRange", "RangeColumns", "IsNotNull"];
    private readonly Dictionary<(string Database, string Schema, string Table), int> targets = new();
    private readonly Dictionary<(int Target, string Column), int> proposedColumns = new();
    private readonly Dictionary<(int Target, int ColumnId), string> proposedColumnNames = new();
    private readonly HashSet<(int Target, string Column)> conflictingColumns = [];
    private readonly HashSet<(int Target, int ColumnId)> conflictingIds = [];

    public void ReadSuggestions(XElement query, PlanStatement statement, PlanQuery plan, CancellationToken token)
    {
        var start = statement.MissingIndexes.Count;
        foreach (var group in query.Elements(Ns + "MissingIndexes").Elements(Ns + "MissingIndexGroup"))
        {
            token.ThrowIfCancellationRequested();
            var groups = plan.MissingIndexGroups ??= [];
            var groupIndex = groups.Count + 1;
            var groupKey = $"{plan.PlanKey}/m{groupIndex}";
            var rawImpact = (string?)group.Attribute("Impact");
            var validImpact = double.TryParse(rawImpact, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) &&
                double.IsFinite(parsed) && parsed is >= 0 and <= 100;
            double? impact = validImpact ? parsed : null;
            var suggestionIndex = 0;
            foreach (var missing in group.Elements(Ns + "MissingIndex"))
            {
                token.ThrowIfCancellationRequested();
                var database = (string?)missing.Attribute("Database");
                var schema = (string?)missing.Attribute("Schema");
                var table = (string?)missing.Attribute("Table");
                var invalidId = false;
                var columns = missing.Elements(Ns + "ColumnGroup").Select(group => ReadGroup(group, ref invalidId)).ToArray();
                // The MissingIndex schema has no server field. Keep unexpected remote evidence unbound.
                var remote = missing.Attributes().Any(attribute => attribute.Name.LocalName == "Server");
                var target = remote ? null : IndexDraftService.Target(database, schema, table);
                int? targetToken = null;
                if (target is { } identity)
                {
                    if (!targets.TryGetValue(identity, out var id)) targets.Add(identity, id = targets.Count + 1);
                    targetToken = id;
                    foreach (var column in columns.SelectMany(set => set.Columns!).OfType<IndexColumn>())
                    {
                        if (IndexDraftService.ReadIdentifier(column.Name) is not { } name || column.ColumnId is not int columnId || columnId <= 0) continue;
                        var key = (id, name);
                        var idKey = (id, columnId);
                        if (!proposedColumns.TryAdd(key, columnId) && proposedColumns[key] != columnId)
                        {
                            conflictingColumns.Add(key);
                            conflictingIds.Add((id, proposedColumns[key]));
                            conflictingIds.Add(idKey);
                        }
                        if (!proposedColumnNames.TryAdd(idKey, name) && proposedColumnNames[idKey] != name)
                            conflictingIds.Add(idKey);
                    }
                }

                var eligibility = IndexDraftService.Inspect(new(database, schema, table, null, columns));
                if (remote) eligibility = eligibility with { HoldReason = "unsupported-target" };
                else if (invalidId) eligibility = eligibility with { HoldReason = "column-identity" };
                var details = new MissingIndexDetails(plan.PlanKey, groupKey, $"{groupKey}/i{++suggestionIndex}",
                    suggestionIndex, targetToken, columns, eligibility);
                string[] Role(string usage) => columns.Where(set => set.Usage == usage)
                    .SelectMany(set => set.Columns!).OfType<IndexColumn>().Select(column => column.Name).OfType<string>().ToArray();
                statement.MissingIndexes.Add(new(database, schema, table, impact, Role("EQUALITY"), Role("INEQUALITY"),
                    Role("INCLUDE")) { Review = details });
            }
            groups.Add(new(groupKey, groupIndex, impact, validImpact ? "recorded" : rawImpact is null ? "missing" : "invalid",
                suggestionIndex));
        }
        if (conflictingColumns.Count == 0 && conflictingIds.Count == 0) return;
        for (var i = start; i < statement.MissingIndexes.Count; i++)
        {
            token.ThrowIfCancellationRequested();
            var suggestion = statement.MissingIndexes[i];
            if (suggestion.Review is not { TargetToken: int target, Draft.HoldReason: null } review) continue;
            if (review.ColumnGroups.SelectMany(group => group!.Columns!).Any(column =>
                IndexDraftService.ReadIdentifier(column?.Name) is { } name && conflictingColumns.Contains((target, name)) ||
                column?.ColumnId is int id && conflictingIds.Contains((target, id))))
                statement.MissingIndexes[i] = suggestion with
                {
                    Review = review with { Draft = review.Draft with { HoldReason = "column-identity" } }
                };
        }
    }

    private static IndexColumnGroup ReadGroup(XElement group, ref bool invalidId)
    {
        var usage = (string?)group.Attribute("Usage") switch
        {
            "EQUALITY" => "EQUALITY",
            "INEQUALITY" => "INEQUALITY",
            "INCLUDE" => "INCLUDE",
            _ => null
        };
        var columns = new List<IndexColumn>();
        foreach (var column in group.Elements(Ns + "Column"))
        {
            var value = (string?)column.Attribute("ColumnId");
            var parsed = int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var id);
            invalidId |= value is not null && !parsed;
            columns.Add(new((string?)column.Attribute("Name"), parsed ? id : null));
        }
        return new(usage, columns);
    }

    public IndexAccessEvidence? ReadAccess(XElement op, string category)
    {
        if (category is not ("Table Scan" or "Index Scan" or "Clustered Index Scan" or "Index Seek"
            or "Clustered Index Seek" or "Key Lookup" or "RID Lookup")) return null;
        var bodies = op.Elements().Where(element => element.Name == Ns + "IndexScan" || element.Name == Ns + "TableScan")
            .Take(2).ToArray();
        var body = bodies.Length == 1 ? bodies[0] : null;
        var objects = body?.Elements(Ns + "Object").Take(2).ToArray();
        var target = objects is { Length: 1 } ? objects[0] : null;
        var identity = ObjectIdentity(target);
        var alias = IndexDraftService.ReadIdentifier((string?)target?.Attribute("Alias"));
        var token = identity is { } key && targets.TryGetValue(key, out var id) ? id : (int?)null;
        var output = new ColumnSummary();
        var residual = new ColumnSummary();
        var seek = new ColumnSummary();

        void Record(XElement column, ColumnSummary summary, bool computed = false)
        {
            var name = IndexDraftService.ReadIdentifier((string?)column.Attribute("Column"));
            if (computed || column.HasElements || (string?)column.Attribute("ComputedColumn") is "true" or "1" ||
                column.Attribute("ParameterDataType") is not null ||
                (name is not null && name.StartsWith("Expr", StringComparison.Ordinal) && name.Length > 4 &&
                    name.AsSpan(4).ContainsOnlyAsciiDigits() && ObjectIdentity(column) is null))
            {
                summary.Computed++;
                return;
            }
            var columnObject = ObjectIdentity(column);
            var columnAlias = IndexDraftService.ReadIdentifier((string?)column.Attribute("Alias"));
            if (identity is null || columnObject is null || name is null)
                summary.Unresolved++;
            else if (columnObject != identity || (alias is not null && columnAlias is not null && alias != columnAlias))
                summary.Other++;
            else if ((alias is null) != (columnAlias is null))
                summary.Unresolved++;
            else
            {
                summary.Local++;
                if (token is int index && proposedColumns.TryGetValue((index, name), out var columnId) &&
                    !conflictingColumns.Contains((index, name)) && !conflictingIds.Contains((index, columnId)))
                    summary.ProposalColumnIds.Add(columnId);
            }
        }

        foreach (var column in op.Elements(Ns + "OutputList").Elements(Ns + "ColumnReference")) Record(column, output);
        foreach (var predicate in body?.Elements(Ns + "Predicate") ?? []) ReadPredicate(predicate);
        foreach (var keys in body?.Elements(Ns + "SeekPredicates") ?? []) ReadSeek(keys);
        var index = IndexDraftService.ReadIdentifier((string?)target?.Attribute("Index"));
        return new(token, identity.HasValue, index is not null, alias is not null, output.Build(), residual.Build(), seek.Build(),
            schemaObjects && identity is { } keyForSchema ? new(keyForSchema.Database, keyForSchema.Schema, keyForSchema.Table, index) : null);

        void ReadPredicate(XElement element, bool hasTransform = false)
        {
            if (element.Name.Namespace != Ns || element.Name.LocalName is "RelOp" or "QueryPlan" or "Subquery" or "InternalInfo")
            {
                residual.Complex = true;
                return;
            }
            var kind = element.Name.LocalName;
            hasTransform |= kind is "Convert" or "Intrinsic" or "Arithmetic" or "UserDefinedFunction" or "IF";
            residual.Complex |= hasTransform || kind == "Logical" || kind == "Compare" && (string?)element.Attribute("CompareOp") is null;
            if (element.Name == Ns + "ColumnReference") Record(element, residual, hasTransform);
            else foreach (var child in element.Elements()) ReadPredicate(child, hasTransform);
        }

        void ReadSeek(XElement element)
        {
            foreach (var child in element.Elements())
            {
                if (child.Name.Namespace != Ns) { seek.Complex = true; continue; }
                if (child.Name == Ns + "ColumnReference" && element.Name.LocalName is "RangeColumns" or "IsNotNull")
                    Record(child, seek);
                else if (child.Name == Ns + "RangeExpressions")
                {
                    // Range expressions may contain parameters, outer references and functions. They are never keys.
                    seek.Complex |= child.Descendants().Any(descendant => descendant.Name.Namespace != Ns ||
                        descendant.Name.LocalName is "ColumnReference" or "Convert" or "Intrinsic" or "Arithmetic" or "UserDefinedFunction");
                }
                else if (SeekContainers.Contains(child.Name.LocalName)) ReadSeek(child);
                else seek.Complex = true;
            }
        }
    }

    private static (string Database, string Schema, string Table)? ObjectIdentity(XElement? element) =>
        element is null || !string.IsNullOrEmpty((string?)element.Attribute("Server")) ? null :
            IndexDraftService.Target((string?)element.Attribute("Database"), (string?)element.Attribute("Schema"),
                (string?)element.Attribute("Table"));

    private sealed class ColumnSummary
    {
        public int Local;
        public int Other;
        public int Unresolved;
        public int Computed;
        public bool Complex;
        public HashSet<int> ProposalColumnIds { get; } = [];
        public IndexAccessColumns? Build() => Local == 0 && Other == 0 && Unresolved == 0 && Computed == 0 && !Complex
            ? null
            : new(Local, Other, Unresolved, Computed, Complex, ProposalColumnIds.Count == 0 ? null : ProposalColumnIds.ToArray());
    }
}

internal static class IndexEvidenceText
{
    public static bool ContainsOnlyAsciiDigits(this ReadOnlySpan<char> value)
    {
        foreach (var digit in value)
            if (!char.IsAsciiDigit(digit)) return false;
        return true;
    }
}
