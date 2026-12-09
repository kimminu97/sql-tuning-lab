using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.Structure;

namespace SqlTuningLab.Core.Schema;

internal sealed class SchemaLocals
{
    private readonly record struct Declaration(string Name, TableDefinition? Definition, SchemaObjectName? Type);
    private sealed class Declarations : TSqlFragmentVisitor
    {
        internal Dictionary<int, Declaration> Items { get; } = [];
        public override void ExplicitVisit(CreateTableStatement node)
        {
            if (node.SchemaObjectName.BaseIdentifier.Value.StartsWith('#') && node.Definition is not null)
                Items.TryAdd(node.SchemaObjectName.StartOffset, new(node.SchemaObjectName.BaseIdentifier.Value, node.Definition, null));
        }
        public override void ExplicitVisit(DeclareTableVariableStatement node) =>
            Items.TryAdd(node.Body.VariableName.StartOffset, new(node.Body.VariableName.Value, node.Body.Definition, null));
        public override void ExplicitVisit(ProcedureParameter node)
        {
            if (node.Modifier == ParameterModifier.ReadOnly && node.DataType is UserDataTypeReference type)
                Items.TryAdd(node.VariableName.StartOffset, new(node.VariableName.Value, null, type.Name));
        }
    }

    private readonly Dictionary<int, (StructureObject Item, int Declaration, string State)> byReference = [];
    private readonly Dictionary<int, SchemaObject> definitions = [];
    private readonly Dictionary<int, SchemaObjectName> tvps = [];
    private static readonly HashSet<string> Uncertain = ["reference-before-definition", "conditional-definition", "lifetime-uncertain",
        "dynamic-scope-uncertain", "external-possible", "declaration-unconfirmed"];

    public SchemaLocals(string sql, TSqlFragment script)
    {
        var declarations = new Declarations();
        script.Accept(declarations);
        if (declarations.Items.Count == 0) return;
        var source = new SqlStatementSpans(sql);
        if (ProcedureStructureAnalyzer.Analyze(script, source, source.Read(script), []) is not { } structure) return;
        var statements = structure.Statements.ToDictionary(item => item.Key);
        var refs = structure.References.ToLookup(item => item.ObjectKey);
        var calls = structure.Statements.Where(item => item.CallKind is not null)
            .ToLookup(item => item.ProcedureKey ?? "script");
        var localObjects = structure.Objects.Where(o => o.Kind is "local-temp" or "global-temp" or "table-variable" or "table-parameter").ToArray();
        var names = localObjects.GroupBy(item => (item.ScopeKey, item.Kind))
            .ToDictionary(group => group.Key, group => group.ToLookup(item => item.Name, SchemaLookup.IdentifierVariants));
        foreach (var item in localObjects)
        {
            var references = refs[item.Key].ToArray();
            var origins = references.Where(refs => refs.Role is "create" or "declare" &&
                declarations.Items.ContainsKey(refs.Range.SourceStart)).ToArray();
            if (origins.Length != 1) continue;
            var origin = origins[0];
            var index = origin.Range.SourceStart;
            var definition = declarations.Items[index];
            if (definition.Definition is not null)
                definitions.TryAdd(index, SchemaDdl.FromDefinition(null, null, definition.Name, item.Kind, definition.Definition, sql));
            if (definition.Type is not null) tvps.TryAdd(index, definition.Type);
            var uncertain = item.Kind == "global-temp" || item.Flags.Any(Uncertain.Contains) ||
                names[(item.ScopeKey, item.Kind)][item.Name].Any(other => other.Name != item.Name) ||
                references.Any(row => row.Role is "alter" or "drop") ||
                item.Kind == "local-temp" && calls[item.ScopeKey].Any() ||
                statements[origin.StatementKey].Context.Count != 0;
            foreach (var reference in references.Where(row => row.Role == "read"))
                byReference.TryAdd(reference.Range.SourceStart, (item, index,
                    uncertain || reference.Range.SourceStart < index ? "unknown-context" : "bound"));
        }
    }

    internal (SchemaObject? Object, string State, string Scope) Find(int offset, SchemaLookup catalog, string? database)
    {
        if (!byReference.TryGetValue(offset, out var record)) return (null, "unknown-context", "local");
        if (record.State != "bound") return (null, record.State, record.Item.Kind);
        if (definitions.TryGetValue(record.Declaration, out var definition))
            return (definition, definition.State == "provided" ? "bound" : "conflict", record.Item.Kind);
        if (tvps.TryGetValue(record.Declaration, out var type))
        {
            var found = catalog.Find(type, database, "table-type");
            return (found.Object, found.State, "table-parameter");
        }
        return (null, "unknown-context", record.Item.Kind);
    }
}
