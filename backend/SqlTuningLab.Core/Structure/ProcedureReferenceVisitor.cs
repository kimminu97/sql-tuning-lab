using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.Schema;

namespace SqlTuningLab.Core.Structure;

internal sealed partial class ProcedureStructureAnalyzer
{
    private sealed class ReferenceVisitor(ProcedureStructureAnalyzer owner, StructureStatement statement) : TSqlFragmentVisitor
    {
        private readonly HashSet<TableReference> targets = new(ReferenceEqualityComparer.Instance);
        private readonly Dictionary<string, StructureObject> ctes = new(StringComparer.Ordinal);
        private readonly HashSet<string> pendingCtes = new(SchemaLookup.IdentifierVariants);
        private readonly HashSet<string> knownCtes = new(SchemaLookup.IdentifierVariants);
        private readonly HashSet<string> ambiguousCtes = new(SchemaLookup.IdentifierVariants);
        private readonly HashSet<WithCtesAndXmlNamespaces> visitedCtes = new(ReferenceEqualityComparer.Instance);
        private StructureQuery? query;
        private StructureQuery? cteActor;
        private StructureObject? activeCte;

        private void Add(StructureObject item, string role, TSqlFragment location, string? alias = null) =>
            owner.Reference(statement, query, item, role, location, alias, cteActor?.Key);

        private StructureQuery NewQuery(TSqlFragment fragment, string kind)
        {
            var item = new StructureQuery($"query-{owner.queries.Count + 1}", statement.Key, query?.Key, kind, owner.Range(fragment));
            owner.queries.Add(item);
            return item;
        }

        public override void ExplicitVisit(QuerySpecification node)
        {
            var previous = query;
            query = NewQuery(node, "select");
            base.ExplicitVisit(node);
            query = previous;
        }

        public override void ExplicitVisit(WithCtesAndXmlNamespaces node)
        {
            if (!visitedCtes.Add(node)) return;
            foreach (var cte in node.CommonTableExpressions)
                if (!pendingCtes.Add(cte.ExpressionName.Value)) ambiguousCtes.Add(cte.ExpressionName.Value);
            foreach (var cte in node.CommonTableExpressions)
            {
                var previous = query;
                var outerActor = cteActor;
                var outerCte = activeCte;
                var name = cte.ExpressionName.Value;
                pendingCtes.Remove(name);
                knownCtes.Add(name);
                var definition = owner.Object("cte", statement.Key,
                    cte.StartOffset + "/" + name, name);
                if (ambiguousCtes.Contains(name)) definition.Flags.Add("duplicate-definition");
                ctes.TryAdd(name, definition);
                query = cteActor = NewQuery(cte, "cte-definition");
                activeCte = definition;
                Add(definition, "define-cte", cte.ExpressionName);
                if (cte.WithCtesAndXmlNamespaces is not null) statement.Flags.Add("nested-cte-unconfirmed");
                else cte.QueryExpression.Accept(this);
                activeCte = outerCte;
                query = previous;
                cteActor = outerActor;
            }
        }

        private StructureObject NamedObject(SchemaObjectName name)
        {
            if (name.Identifiers.Count != 1) return owner.Named(name);
            var single = name.BaseIdentifier.Value;
            if (ctes.TryGetValue(single, out var cte))
            {
                if (cte.Flags.Contains("duplicate-definition")) return Unknown("cte-binding", single, name);
                if (ReferenceEquals(activeCte, cte) && !cte.Flags.Contains("recursive-reference"))
                    cte.Flags.Add("recursive-reference");
                return cte;
            }
            if (pendingCtes.Contains(single) || knownCtes.Contains(single))
                return Unknown("cte-binding", single, name);
            return owner.Named(name);
        }

        private StructureObject Unknown(string flag, string? name, TSqlFragment location)
        {
            var item = owner.Object("unresolved", statement.Key, flag + "/" + location.StartOffset, name);
            if (!item.Flags.Contains(flag)) item.Flags.Add(flag);
            return item;
        }

        private StructureObject TableVariable(string name) =>
            owner.Bindings.TableParameters.TryGetValue(name, out var parameter)
                ? parameter : owner.Object("table-variable", owner.ScopeKey, name, name);

        private StructureObject VariableWriteTarget(string name, TSqlFragment location) =>
            owner.Bindings.TableParameters.Keys.Any(parameter => SchemaLookup.IdentifierVariants.Equals(parameter, name))
                ? Unknown("read-only-target", name, location) : TableVariable(name);

        public override void ExplicitVisit(NamedTableReference node)
        {
            if (!targets.Contains(node))
                Add(NamedObject(node.SchemaObject), "read", node.SchemaObject, node.Alias?.Value);
            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(VariableTableReference node)
        {
            if (!targets.Contains(node))
                Add(TableVariable(node.Variable.Name), "read", node.Variable, node.Alias?.Value);
        }

        public override void ExplicitVisit(SchemaObjectFunctionTableReference node)
        {
            if (!targets.Contains(node))
                Add(owner.Named(node.SchemaObject, function: true), "read", node.SchemaObject, node.Alias?.Value);
            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(QueryDerivedTable node)
        {
            if (!targets.Contains(node))
            {
                var item = owner.Object("derived", statement.Key, node.StartOffset.ToString(), node.Alias?.Value);
                Add(item, "read", node.Alias ?? (TSqlFragment)node, node.Alias?.Value);
            }
            node.QueryExpression.Accept(this);
        }

        public override void ExplicitVisit(InlineDerivedTable node)
        {
            var item = owner.Object("derived", statement.Key, node.StartOffset.ToString(), node.Alias?.Value);
            if (!targets.Contains(node)) Add(item, "read", node.Alias ?? (TSqlFragment)node, node.Alias?.Value);
            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(OpenQueryTableReference node) => Remote(node, node.Alias?.Value);
        public override void ExplicitVisit(OpenRowsetTableReference node) => Remote(node, node.Alias?.Value);
        public override void ExplicitVisit(BulkOpenRowset node) => Remote(node, node.Alias?.Value);
        public override void ExplicitVisit(AdHocTableReference node) => Remote(node, node.Alias?.Value);
        public override void ExplicitVisit(OpenJsonTableReference node)
        {
            Add(Unknown("generated-rowset", node.Alias?.Value, node), "read", node, node.Alias?.Value);
            base.ExplicitVisit(node);
        }

        private void Remote(TableReference node, string? alias)
        {
            if (targets.Contains(node)) return;
            var item = owner.Object("remote", statement.Key, "remote/" + node.StartOffset, alias);
            item.Flags.Add("remote-definition-unconfirmed");
            Add(item, "read", node, alias);
        }

        public override void ExplicitVisit(SelectStatement node)
        {
            // ORDER BY can contain queries, and the inherited visitor keeps them in this same statement.
            if (node.Into is not null)
            {
                var item = owner.Named(node.Into);
                Add(item, "create", node.Into);
                Add(item, "select-into", node.Into);
            }
            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(InsertSpecification node)
        {
            var previous = query;
            query = NewQuery(node, "insert");
            Target(node.Target, "insert");
            base.ExplicitVisit(node);
            query = previous;
        }

        public override void ExplicitVisit(UpdateSpecification node)
        {
            var previous = query;
            query = NewQuery(node, "update");
            Target(node.Target, "update", node.FromClause);
            var columns = node.SetClauses.OfType<AssignmentSetClause>()
                .Select(clause => clause.Column?.MultiPartIdentifier)
                .OfType<MultiPartIdentifier>().Select(DisplayParts).Distinct(StringComparer.Ordinal).ToArray();
            if (columns.Length > 0) statement.ModifiedColumns = columns;
            base.ExplicitVisit(node);
            query = previous;
        }

        public override void ExplicitVisit(DeleteSpecification node)
        {
            var previous = query;
            query = NewQuery(node, "delete");
            Target(node.Target, "delete", node.FromClause);
            base.ExplicitVisit(node);
            query = previous;
        }

        public override void ExplicitVisit(MergeSpecification node)
        {
            var previous = query;
            query = NewQuery(node, "merge");
            Target(node.Target, "merge");
            base.ExplicitVisit(node);
            query = previous;
        }

        public override void ExplicitVisit(OutputIntoClause node)
        {
            Target(node.IntoTable, "output");
            base.ExplicitVisit(node);
        }

        private static IEnumerable<TableReferenceWithAlias> DirectAliases(TableReference input)
        {
            switch (input)
            {
                case JoinTableReference join:
                    foreach (var table in DirectAliases(join.FirstTableReference)) yield return table;
                    foreach (var table in DirectAliases(join.SecondTableReference)) yield return table;
                    break;
                case JoinParenthesisTableReference wrapped:
                    foreach (var table in DirectAliases(wrapped.Join)) yield return table;
                    break;
                case TableReferenceWithAlias { Alias: not null } alias:
                    yield return alias;
                    break;
            }
        }

        private void Target(TableReference? target, string role, FromClause? from = null)
        {
            if (target is null) return;
            targets.Add(target);
            switch (target)
            {
                case VariableTableReference variable:
                    Add(VariableWriteTarget(variable.Variable.Name, variable.Variable), role, variable.Variable);
                    break;
                case NamedTableReference named:
                    var name = named.SchemaObject;
                    if (from is not null && name.Identifiers.Count == 1 && name.BaseIdentifier.Value is { } single)
                    {
                        var matches = from.TableReferences.SelectMany(DirectAliases)
                            .Where(source => SchemaLookup.IdentifierVariants.Equals(source.Alias.Value, single)).Take(2).ToArray();
                        if (matches.Length > 0)
                        {
                            var mapped = matches.Length == 1 && matches[0].Alias.Value == single ? matches[0] switch
                            {
                                NamedTableReference table => NamedObject(table.SchemaObject),
                                VariableTableReference local => VariableWriteTarget(local.Variable.Name, target),
                                _ => null
                            } : null;
                            Add(mapped ?? Unknown("target-alias-unconfirmed", single, target), role, name, single);
                            break;
                        }
                    }
                    Add(NamedObject(name), role, name, named.Alias?.Value);
                    break;
                default:
                    Add(Unknown("target-unconfirmed", (target as TableReferenceWithAlias)?.Alias?.Value, target),
                        role, target);
                    break;
            }
        }

        public override void ExplicitVisit(CreateTableStatement node)
        {
            var item = owner.Named(node.SchemaObjectName);
            Add(item, "create", node.SchemaObjectName);
            if (item.Kind is "local-temp" or "global-temp") Definition(item, node.Definition);
            node.SelectStatement?.Accept(this);
        }

        public void ReadAlter(AlterTableStatement node) => Add(owner.Named(node.SchemaObjectName), "alter", node.SchemaObjectName);
        public override void ExplicitVisit(DropTableStatement node)
        {
            foreach (var name in node.Objects) Add(owner.Named(name), "drop", name);
            if (node.IsIfExists) statement.Flags.Add("if-exists");
        }

        public override void ExplicitVisit(TruncateTableStatement node) => Add(owner.Named(node.TableName), "truncate", node.TableName);
        public override void ExplicitVisit(CreateIndexStatement node) => Add(owner.Named(node.OnName), "index", node.OnName);

        public override void ExplicitVisit(DeclareTableVariableStatement node)
        {
            var item = TableVariable(node.Body.VariableName.Value);
            Definition(item, node.Body.Definition);
            Add(item, "declare", node.Body.VariableName);
        }

        private static void Definition(StructureObject item, TableDefinition? definition)
        {
            if (definition is null || item.Columns is not null) return;
            item.Columns = definition.ColumnDefinitions.Select(column =>
                new DeclaredColumn(column.ColumnIdentifier.Value, Display(column.DataType?.Name))).ToList();
            item.DeclaredIndexes = definition.Indexes.Count + definition.ColumnDefinitions.Count(column => column.Index is not null);
            item.Constraints = definition.TableConstraints.Count + definition.ColumnDefinitions.Sum(column =>
                column.Constraints.Count + (column.DefaultConstraint is null ? 0 : 1));
        }

        public override void ExplicitVisit(DeclareCursorStatement node)
        {
            var name = node.Name.Value;
            var options = node.CursorDefinition.Options.Select(option => option.OptionKind.ToString()).ToArray();
            var global = options.Contains("Global", StringComparer.Ordinal);
            var state = global ? owner.globalCursorBindings : owner.Bindings;
            var cursor = owner.Object("cursor", global ? "script" : owner.ScopeKey, node.StartOffset + "/" + name, name);
            cursor.CursorOptions = options;
            if (!global && !options.Contains("Local", StringComparer.Ordinal)) cursor.Flags.Add("cursor-default-scope");
            if (!state.CursorNames.Add(name)) state.AmbiguousCursors.Add(name);
            state.Cursors.TryAdd(name, cursor);
            Add(cursor, "declare", node.Name);
            ReadCursorQuery(node.CursorDefinition);
        }

        public override void ExplicitVisit(SetVariableStatement node)
        {
            if (node.CursorDefinition is null)
            {
                base.ExplicitVisit(node);
                return;
            }
            Add(Unknown("cursor-binding-unconfirmed", node.Variable.Name, node.Variable), "declare", node.Variable);
            statement.Flags.Add("cursor-binding-unconfirmed");
            ReadCursorQuery(node.CursorDefinition);
        }

        private void ReadCursorQuery(CursorDefinition cursor)
        {
            cursor.Select.WithCtesAndXmlNamespaces?.Accept(this);
            cursor.Select.Accept(this);
        }

        public override void ExplicitVisit(OpenCursorStatement node) => Cursor(node, "open");
        public override void ExplicitVisit(FetchCursorStatement node) => Cursor(node, "fetch");
        public override void ExplicitVisit(CloseCursorStatement node) => Cursor(node, "close");
        public override void ExplicitVisit(DeallocateCursorStatement node) => Cursor(node, "deallocate");

        private void Cursor(CursorStatement node, string role)
        {
            var state = node.Cursor.IsGlobal ? owner.globalCursorBindings : owner.Bindings;
            var name = node.Cursor.Name.Identifier?.Value;
            if (!node.Cursor.IsGlobal && name is not null && !state.CursorNames.Contains(name))
                state = owner.globalCursorBindings;
            var item = name is not null && state.Cursors.TryGetValue(name, out var cursor) &&
                !state.AmbiguousCursors.Contains(name)
                ? cursor : Unknown("cursor-binding-unconfirmed", name ?? (node.Cursor.Name.ValueExpression as VariableReference)?.Name, node.Cursor);
            Add(item, role, node.Cursor);
        }

        public override void ExplicitVisit(ExecuteSpecification node)
        {
            if (node.LinkedServer is not null) statement.Flags.Add("remote-context");
            switch (node.ExecutableEntity)
            {
                case ExecutableStringList strings:
                    statement.CallKind = strings.Strings.Count == 1 && strings.Strings[0] is StringLiteral
                        ? "dynamic-literal" : "dynamic-expression";
                    Add(Unknown("dynamic-body", null, node), "call", node);
                    break;
                case ExecutableProcedureReference { ProcedureReference.ProcedureReference.Name: { } name } procedure:
                    var display = Display(name);
                    var parts = name.Identifiers;
                    var systemForm = name.BaseIdentifier.Value.Equals("sp_executesql", StringComparison.OrdinalIgnoreCase) &&
                        (parts.Count == 1 || parts.Count == 2 && name.SchemaIdentifier?.Value.Equals("sys", StringComparison.OrdinalIgnoreCase) == true
                        || parts.Count == 3 && name.SchemaIdentifier?.Value.Equals("sys", StringComparison.OrdinalIgnoreCase) == true &&
                            name.DatabaseIdentifier?.Value.Equals("master", StringComparison.OrdinalIgnoreCase) == true);
                    statement.CallKind = systemForm ? "sp-executesql" :
                        parts.Count == 4 || node.LinkedServer is not null || procedure.AdHocDataSource is not null ? "remote" : "static";
                    Add(owner.Object("procedure-call", owner.ScopeKey, display!, display), "call", name);
                    break;
                default:
                    statement.CallKind = "unresolved";
                    Add(Unknown("call-binding-unconfirmed", null, node), "call", node);
                    break;
            }
            statement.Flags.Add("body-not-analyzed");
            // Executable strings and arguments remain opaque to this analyzer.
        }
    }
}
