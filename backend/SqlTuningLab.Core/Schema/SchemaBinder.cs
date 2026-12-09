using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Schema;

internal sealed class SchemaBinder : TSqlFragmentVisitor
{
    private sealed record Value(SchemaObject Object, SchemaColumn Column, bool Extended, string Scope, string? ProjectionName = null);
    private sealed record Relation(string? Label, bool ExplicitAlias, string? Database, string? Owner, string State,
        SchemaObject? Object, IReadOnlyDictionary<string, Value>? Projection, bool Extended, string Kind);
    private sealed class QueryScope(QueryScope? parent, IReadOnlyList<Relation> sources, int start, TableReference? target = null)
    {
        public QueryScope? Parent { get; } = parent;
        public IReadOnlyList<Relation> Sources { get; } = sources;
        public ILookup<string, Relation> ByLabel { get; } = sources.Where(src => src.Label is not null)
            .ToLookup(src => src.Label!, SchemaLookup.IdentifierVariants);
        public int Start { get; } = start;
        public TableReference? Target { get; } = target;
    }

    private readonly SchemaLookup catalog;
    private readonly SchemaLocals locals;
    private readonly HashSet<TSqlStatement> top;
    private readonly Dictionary<int, SchemaBinding> columns = [];
    private readonly List<SchemaBinding> objectReferences = [];
    private readonly List<(BooleanComparisonExpression Comparison, int QueryStart)> comparisons = [];
    private readonly List<BinaryExpression> arithmetic = [];
    private readonly Dictionary<int, InPredicate> antiPredicates = [];
    private readonly Dictionary<string, IReadOnlyDictionary<string, Value>?> ctes = new(StringComparer.Ordinal);
    private readonly HashSet<string> cteNames = new(SchemaLookup.IdentifierVariants);
    private readonly Dictionary<QueryDerivedTable, (QueryScope? Visible, IReadOnlyDictionary<string, Value>? Projection)> derivedProjections =
        new(ReferenceEqualityComparer.Instance);
    private QueryScope? query;
    private string? database;
    private bool quotedSettings;

    private SchemaBinder(string sql, TSqlFragment root, SchemaLookup lookup)
    {
        catalog = lookup;
        locals = new(sql, root);
        database = lookup.Use.Database;
        top = root is TSqlScript script ? script.Batches.SelectMany(batch => batch.Statements)
            .ToHashSet<TSqlStatement>(ReferenceEqualityComparer.Instance) : [];
    }

    internal static SchemaBinder Bind(string sql, TSqlFragment root, SchemaUse use) => Bind(sql, root, new SchemaLookup(use));

    internal static SchemaBinder Bind(string sql, TSqlFragment root, SchemaLookup lookup)
    {
        var binder = new SchemaBinder(sql, root, lookup);
        root.Accept(binder);
        return binder;
    }

    internal IReadOnlyDictionary<int, SchemaBinding> Columns => columns;
    internal IReadOnlyList<SchemaBinding> Objects => objectReferences;
    internal IReadOnlyList<(BooleanComparisonExpression Comparison, int QueryStart)> Comparisons => comparisons;
    internal IReadOnlyList<BinaryExpression> Arithmetic => arithmetic;
    internal IReadOnlyDictionary<int, InPredicate> AntiPredicates => antiPredicates;

    public override void ExplicitVisit(UseStatement node)
    {
        database = top.Contains(node) ? node.DatabaseName.Value : null;
    }

    public override void ExplicitVisit(PredicateSetStatement node)
    {
        if ((node.Options & SetOptions.QuotedIdentifier) != 0) quotedSettings = true;
    }

    // WITH is read explicitly in declaration order. The regular statement visitor must not read it a second time.
    public override void ExplicitVisit(WithCtesAndXmlNamespaces node) { }

    public override void ExplicitVisit(SelectStatement node) =>
        With(node.WithCtesAndXmlNamespaces, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(InsertStatement node) =>
        With(node.WithCtesAndXmlNamespaces, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(UpdateStatement node) =>
        With(node.WithCtesAndXmlNamespaces, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(DeleteStatement node) =>
        With(node.WithCtesAndXmlNamespaces, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(MergeStatement node) =>
        With(node.WithCtesAndXmlNamespaces, () => base.ExplicitVisit(node));

    private void With(WithCtesAndXmlNamespaces? with, Action read)
    {
        if (with?.CommonTableExpressions is not { Count: > 0 } definitions) { read(); return; }
        var former = ctes.ToArray();
        var formerNames = cteNames.ToArray();
        var duplicates = definitions.GroupBy(node => node.ExpressionName.Value, SchemaLookup.IdentifierVariants)
            .Where(group => group.Skip(1).Any()).Select(group => group.Key).ToHashSet(SchemaLookup.IdentifierVariants);
        foreach (var cte in definitions)
        {
            cteNames.Add(cte.ExpressionName.Value);
            ctes[cte.ExpressionName.Value] = null;
        }
        foreach (var cte in definitions)
        {
            cte.QueryExpression.Accept(this);
            if (!duplicates.Contains(cte.ExpressionName.Value) && cte.WithCtesAndXmlNamespaces is null)
                ctes[cte.ExpressionName.Value] = Project(cte.QueryExpression, cte.Columns, null);
        }
        read();
        ctes.Clear();
        cteNames.Clear();
        foreach (var (key, projection) in former) ctes.Add(key, projection);
        foreach (var name in formerNames) cteNames.Add(name);
    }

    public override void ExplicitVisit(QuerySpecification node) =>
        Within(node.FromClause, null, node, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(UpdateSpecification node) =>
        Within(node.FromClause, node.Target, node, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(DeleteSpecification node) =>
        Within(node.FromClause, node.Target, node, () => base.ExplicitVisit(node));

    public override void ExplicitVisit(QueryDerivedTable node)
    {
        var former = query;
        query = derivedProjections.GetValueOrDefault(node).Visible;
        base.ExplicitVisit(node);
        query = former;
    }

    private void Within(FromClause? from, TableReference? target, TSqlFragment node, Action visit)
    {
        var previous = query;
        var sources = Sources(from, target);
        query = new(previous, sources, node.StartOffset, target);
        visit();
        query = previous;
    }

    public override void ExplicitVisit(NamedTableReference node) => RecordObject(node, node.SchemaObject.StartOffset);
    public override void ExplicitVisit(VariableTableReference node) => RecordObject(node, node.Variable.StartOffset);
    private void RecordObject(TableReference node, int offset)
    {
        // DML targets can be alias-only references to an already registered FROM source.
        var relation = query is not null && ReferenceEquals(query.Target, node) && node is NamedTableReference
            { Alias: null, SchemaObject.Identifiers: [var alias] } && query.ByLabel[alias.Value].ToArray() is [var match] &&
            match.Label == alias.Value ? match : ReadRelation(node, false);
        objectReferences.Add(new(relation.State, relation.Extended ? "possible" : "unknown",
            relation.Database, relation.Owner, relation.Object?.Name ?? relation.Label, Scope: relation.Kind,
            SourceStart: offset, QueryStart: query?.Start));
    }

    public override void ExplicitVisit(ColumnReferenceExpression node)
    {
        if (node.ColumnType != ColumnType.Regular || node.MultiPartIdentifier is null) return;
        if (columns.Count >= 24000) throw new SchemaInputException("evidence-limit");
        var (value, state, extended) = Resolve(query, node);
        columns.TryAdd(node.StartOffset, Evidence(value, state, extended, node, query?.Start));
    }

    // A SELECT output alias has separate precedence in ORDER BY. It is outside this binder's scope.
    public override void ExplicitVisit(OrderByClause node) { }

    public override void ExplicitVisit(BooleanComparisonExpression node)
    {
        if (query is not null) comparisons.Add((node, query.Start));
        base.ExplicitVisit(node);
    }

    public override void ExplicitVisit(InPredicate node)
    {
        if (node.NotDefined && node.Subquery is not null) antiPredicates.TryAdd(node.StartOffset, node);
        base.ExplicitVisit(node);
    }

    public override void ExplicitVisit(BinaryExpression node)
    {
        if (query is not null) arithmetic.Add(node);
        base.ExplicitVisit(node);
    }

    private List<Relation> Sources(FromClause? from, TableReference? target = null)
    {
        var rows = new List<Relation>();
        if (from is not null) foreach (var table in from.TableReferences) Read(table, false, null);
        else if (target is not null) Read(target, false, null);
        return rows;

        void Read(TableReference table, bool extended, QueryScope? lateral)
        {
            switch (table)
            {
                case QualifiedJoin join:
                    Read(join.FirstTableReference, extended || join.QualifiedJoinType is QualifiedJoinType.RightOuter or QualifiedJoinType.FullOuter, lateral);
                    Read(join.SecondTableReference, extended || join.QualifiedJoinType is QualifiedJoinType.LeftOuter or QualifiedJoinType.FullOuter, lateral);
                    break;
                case UnqualifiedJoin join:
                    var start = rows.Count;
                    Read(join.FirstTableReference, extended, lateral);
                    var visible = join.UnqualifiedJoinType is UnqualifiedJoinType.CrossApply or UnqualifiedJoinType.OuterApply
                        ? new QueryScope(lateral, rows.Skip(start).ToArray(), join.StartOffset) : lateral;
                    Read(join.SecondTableReference, extended || join.UnqualifiedJoinType == UnqualifiedJoinType.OuterApply, visible);
                    break;
                case JoinParenthesisTableReference group:
                    Read(group.Join, extended, lateral);
                    break;
                default:
                    rows.Add(ReadRelation(table, extended, lateral));
                    break;
            }
        }
    }

    private Relation ReadRelation(TableReference node, bool extended, QueryScope? lateral = null)
    {
        var label = (node as TableReferenceWithAlias)?.Alias?.Value;
        var explicitAlias = label is not null;
        if (quotedSettings) return new(label, explicitAlias, null, null, "unknown-context", null, null, extended, "quoted-setting");
        switch (node)
        {
            case NamedTableReference named:
                var name = named.SchemaObject;
                if (name.BaseIdentifier?.Value is not { } baseName) break;
                label ??= baseName;
                if (name.Identifiers.Count == 1 && cteNames.Contains(baseName))
                {
                    var projection = ctes.GetValueOrDefault(baseName);
                    return new(label, explicitAlias, null, null, projection is null ? "unsupported" : "bound",
                        null, projection, extended, "cte");
                }
                if (baseName.StartsWith('#'))
                {
                    if (name.Identifiers.Count > 1)
                        return new(label, explicitAlias, null, null, "unsupported", null, null, extended, "local");
                    var local = locals.Find(name.StartOffset, catalog, database);
                    return new(label, explicitAlias, null, null, local.State, local.Object, null, extended, local.Scope);
                }
                var (item, state) = catalog.Find(name, database);
                return new(label, explicitAlias, name.DatabaseIdentifier?.Value ?? database ?? item?.Database,
                    name.SchemaIdentifier?.Value ?? catalog.Use.DefaultSchema, state, item, null, extended, "table");
            case VariableTableReference variable:
                var result = locals.Find(variable.Variable.StartOffset, catalog, database);
                return new(label ?? variable.Variable.Name, explicitAlias, null, null,
                    result.State, result.Object, null, extended, result.Scope);
            case QueryDerivedTable derived:
                if (!derivedProjections.TryGetValue(derived, out var context))
                {
                    context = (lateral, Project(derived.QueryExpression, derived.Columns, lateral));
                    derivedProjections.Add(derived, context);
                }
                var projected = context.Projection;
                return new(label, explicitAlias, null, null, projected is null ? "unsupported" : "bound",
                    null, projected, extended, "derived");
        }
        return new(label, explicitAlias, null, null, "unsupported", null, null, extended, "unknown-source");
    }

    private IReadOnlyDictionary<string, Value>? Project(QueryExpression expression, IList<Identifier> names, QueryScope? parent)
    {
        if (expression is not QuerySpecification select || names.Count != 0 && names.Count != select.SelectElements.Count) return null;
        var scope = new QueryScope(parent, Sources(select.FromClause), select.StartOffset);
        var result = new Dictionary<string, Value>(SchemaLookup.IdentifierVariants);
        for (var i = 0; i < select.SelectElements.Count; i++)
        {
            if (select.SelectElements[i] is not SelectScalarExpression { Expression: ColumnReferenceExpression refColumn } item ||
                Resolve(scope, refColumn) is not ({ } value, "bound", _)) return null;
            var name = names.Count > 0 ? names[i].Value :
                item.ColumnName?.Identifier?.Value ?? refColumn.MultiPartIdentifier.Identifiers[^1].Value;
            if (!result.TryAdd(name, value with { ProjectionName = name })) return null;
        }
        return result;
    }

    private (Value? Value, string State, bool Extended) Resolve(QueryScope? scope, ColumnReferenceExpression node)
    {
        if (scope is null || node.MultiPartIdentifier?.Identifiers is not { Count: >= 1 and <= 4 } ids)
            return (null, "unknown-context", false);
        var name = ids[^1].Value;
        if (ids.Count == 1)
        {
            var sawSources = false;
            for (var current = scope; current is not null; current = current.Parent)
            {
                var sources = current.Sources;
                if (sources.Count == 0) continue;
                sawSources = true;
                var values = sources.Select(source => FindColumn(source, name)).ToArray();
                var binds = values.Where(value => value.State == "bound").ToArray();
                if (values.Any(value => value.State == "conflict")) return (null, "conflict", false);
                if (binds.Length > 1 || values.Any(value => value.State == "ambiguous")) return (null, "ambiguous", false);
                if (sources.Count == 1 && sources[0].State != "bound") return values[0];
                if (sources.Any(source => source.State != "bound") ||
                    catalog.HasPartialColumns && sources.Where((source, index) =>
                        source.Kind == "table" && values[index].State == "not-recorded").Any())
                    return (null, "unknown-context", false);
                if (binds.Length == 1) return binds[0];
            }
            return (null, sawSources ? "not-recorded" : "unknown-context", false);
        }
        var qualifier = ids[^2].Value;
        for (var current = scope; current is not null; current = current.Parent)
        {
            var candidates = current.ByLabel[qualifier].Where(relation => ids.Count == 2 ||
                !relation.ExplicitAlias && SchemaLookup.IdentifierVariants.Equals(relation.Owner, ids[^3].Value) &&
                (ids.Count != 4 || SchemaLookup.IdentifierVariants.Equals(relation.Database, ids[0].Value))).ToArray();
            if (candidates.Length == 0) continue;
            if (candidates.Length != 1 || candidates[0].Label != qualifier || ids.Count >= 3 &&
                (candidates[0].Owner != ids[^3].Value || ids.Count == 4 && candidates[0].Database != ids[0].Value))
                return (null, "ambiguous", false);
            return FindColumn(candidates[0], name);
        }
        return (null, "unknown-context", false);
    }

    private (Value? Value, string State, bool Extended) FindColumn(Relation source, string name)
    {
        if (source.State != "bound") return (null, source.State, source.Extended);
        if (source.Projection is { } projected)
            return !projected.TryGetValue(name, out var v) ? (null, "not-recorded", source.Extended)
                : v.ProjectionName != name ? (null, "ambiguous", source.Extended)
                : (v with { Extended = v.Extended || source.Extended, Scope = source.Kind }, "bound", v.Extended || source.Extended);
        if (source.Object is not { } obj) return (null, "unsupported", source.Extended);
        var recorded = catalog.Columns(obj);
        if (catalog.AmbiguousColumn(obj, name)) return (null, "ambiguous", source.Extended);
        if (!recorded.TryGetValue(name, out var column)) return (null, "not-recorded", source.Extended);
        return (new(obj, column, source.Extended, source.Kind), "bound", source.Extended);
    }

    private SchemaBinding Evidence(Value? value, string state, bool extended, ColumnReferenceExpression node, int? scope)
    {
        if (value is null) return new(state, extended ? "possible" : "unknown", Column: node.MultiPartIdentifier.Identifiers[^1].Value,
            Reason: extended ? "null-extension" : null, SourceStart: node.StartOffset, QueryStart: scope);
        var (obj, column, _, kind, _) = value;
        return new(state, extended || column.Nullable == true ? "possible" : column.Nullable == false ? "not-null" : "unknown",
            obj.Database, obj.Schema, obj.Name, column.Name, column.Type, column.Nullable, column.Collation, column.Computed, kind,
            extended ? "null-extension" : column.NullEvidence, node.StartOffset, scope, catalog.KeyCount(obj, column.Name),
            catalog.CheckCount(obj));
    }
}
