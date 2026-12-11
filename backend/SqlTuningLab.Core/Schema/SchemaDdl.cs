using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Schema;

internal static class SchemaDdl
{
    internal static SchemaSnapshot Read(string text)
    {
        if (text.Length > SchemaInput.MaxDdlChars) throw new SchemaInputException("size");
        var parser = new TSql160Parser(initialQuotedIdentifiers: true);
        // ScriptDom can spend substantial time consuming one large trailing whitespace token.
        // Retain newlines and use the original text for all extracted fragments.
        var parseLength = text.AsSpan().TrimEnd(" \t").Length;
        using var reader = new StringReader(text[..parseLength]);
        var tokens = parser.GetTokenStream(reader, out var errors);
        if (errors.Count != 0) throw new SchemaInputException("ddl-syntax", errors[0].Line, errors[0].Column);
        var depth = 0;
        foreach (var token in tokens)
        {
            if (token.TokenType == TSqlTokenType.LeftParenthesis && ++depth > 128)
                throw new SchemaInputException("ddl-depth", token.Line, token.Column);
            if (token.TokenType == TSqlTokenType.RightParenthesis) depth--;
        }
        if (parser.Parse(tokens, out errors) is not TSqlScript script || errors.Count != 0)
            throw new SchemaInputException("ddl-syntax", errors.FirstOrDefault()?.Line, errors.FirstOrDefault()?.Column);

        string? database = null;
        var databases = new HashSet<string?>(StringComparer.Ordinal);
        var objects = new Dictionary<(string? Database, string? Schema, string Name, string Kind), SchemaObject>();
        var tableNames = new Dictionary<string, List<(string? Database, string? Schema, string Name, string Kind)>>(
            SchemaLookup.IdentifierVariants);
        var issues = new List<SchemaIssue>();
        var uncertain = new HashSet<string?>(StringComparer.Ordinal);
        foreach (var batch in script.Batches)
        foreach (var statement in batch.Statements)
        {
            switch (statement)
            {
                case UseStatement use:
                    database = use.DatabaseName.Value;
                    databases.Add(database);
                    break;
                case PredicateSetStatement:
                    break;
                case CreateTableStatement { Definition: { } def, SelectStatement: null, CloneSource: null, AsFileTable: false } table:
                    Add(table.SchemaObjectName, "table", def, table);
                    if (table.Options.Count > 0)
                    {
                        Edit(table.SchemaObjectName, table, item => item with { State = item.State == "conflict" ? "conflict" : "partial" });
                        Issue("unsupported-ddl", table);
                    }
                    break;
                case CreateTypeTableStatement type:
                    Add(type.Name, "table-type", type.Definition, type);
                    break;
                case CreateTypeUddtStatement:
                    // A scalar alias declaration does not change a collected table's representation.
                    Issue("unsupported-ddl", statement);
                    break;
                case CreateIndexStatement index:
                    Edit(index.OnName, index, item => WithIndex(item, new(index.Name.Value, null,
                        index.Clustered == true ? "clustered" : "nonclustered", index.Unique, false, false,
                        index.FilterPredicate is not null, Text(index.FilterPredicate), null, null,
                        IndexColumns(index.Columns ?? [], index.IncludeColumns ?? []), Text(index.OnFileGroupOrPartitionScheme))));
                    break;
                case AlterTableAddTableElementStatement alter when alter.Definition.ColumnDefinitions.Count == 0 &&
                        alter.Definition.Indexes.Count == 0:
                    Edit(alter.SchemaObjectName, alter, item => AddConstraints(item, alter.Definition.TableConstraints.Select(c => (c, (string?)null)), text),
                        invalidatesDefinition: true);
                    break;
                case AlterTableStatement alter:
                    Edit(alter.SchemaObjectName, alter, MarkPartial, invalidatesDefinition: true);
                    Issue("unsupported-ddl", alter);
                    break;
                case DropTableStatement drop:
                    foreach (var name in drop.Objects)
                        Edit(name, drop, item => item with { State = "conflict" }, invalidatesDefinition: true);
                    Issue("unsupported-ddl", drop);
                    break;
                default:
                    // Unknown effects can invalidate declarations in the input, including dynamic cross-database statements.
                    uncertain.Add(null);
                    Issue("opaque-ddl", statement);
                    break;
            }
        }
        var rows = objects.Values.Select(item => uncertain.Contains(null) || uncertain.Contains(item.Database)
            ? item with { State = item.State == "conflict" ? "conflict" : "partial" } : item).ToArray();
        return new(SchemaInput.Format, 1, null, "ddl", null, databases.Select(name => new SchemaDatabase(name, null, null, null)).ToArray(),
            rows, new("partial", issues.Count == 0 ? "provided" : "partial", "partial", "partial", true), issues);

        void Add(SchemaObjectName name, string kind, TableDefinition definition, TSqlStatement statement)
        {
            if (Name(name, database) is not { } id)
            {
                Issue("unsupported-name", statement);
                return;
            }
            databases.Add(id.Database);
            var key = (id.Database, id.Schema, id.Name, kind);
            if (objects.TryGetValue(key, out var found))
            {
                objects[key] = found with { State = "conflict" };
                Issue("duplicate-object", statement);
                return;
            }
            if (objects.Count >= SchemaInput.MaxObjects) throw new SchemaInputException("object-limit");
            var item = FromDefinition(id.Database, id.Schema, id.Name, kind, definition, text);
            if (item.State == "conflict") Issue("conflicting-definition", statement);
            objects.Add(key, item);
            if (kind == "table")
            {
                if (!tableNames.TryGetValue(id.Name, out var matching)) tableNames.Add(id.Name, matching = []);
                matching.Add(key);
            }
        }

        void Edit(SchemaObjectName name, TSqlStatement statement, Func<SchemaObject, SchemaObject> change,
            bool invalidatesDefinition = false)
        {
            if (Name(name, database) is not { } id)
            {
                Issue("unresolved-target", statement);
                return;
            }
            if (!objects.TryGetValue((id.Database, id.Schema, id.Name, "table"), out var item))
            {
                if (invalidatesDefinition && tableNames.TryGetValue(id.Name, out var matching))
                {
                    var comparer = SchemaLookup.IdentifierVariants;
                    foreach (var key in matching.Where(key =>
                        (id.Database is null || key.Database is null || comparer.Equals(key.Database, id.Database)) &&
                        (id.Schema is null || key.Schema is null || comparer.Equals(key.Schema, id.Schema))))
                        objects[key] = MarkPartial(objects[key]);
                }
                Issue("unresolved-target", statement);
                return;
            }
            var next = change(item);
            if (next.State == "conflict" && item.State != "conflict") Issue("conflicting-definition", statement);
            objects[(id.Database, id.Schema, id.Name, "table")] = next;
        }

        string? Text(TSqlFragment? part) => FragmentText(text, part);
        void Issue(string code, TSqlFragment part)
        {
            if (issues.Count >= SchemaInput.MaxIssues) throw new SchemaInputException("issue-limit", part.StartLine, part.StartColumn);
            issues.Add(new(code, part.StartLine, part.StartColumn));
        }
    }

    private static SchemaObject MarkPartial(SchemaObject item) =>
        item.State == "provided" ? item with { State = "partial" } : item;

    internal static (string? Database, string? Schema, string Name)? Name(SchemaObjectName name, string? database)
    {
        if (name.Identifiers.Count is < 1 or > 3 || name.BaseIdentifier is not { Value.Length: > 0 } id) return null;
        return (name.DatabaseIdentifier?.Value is { Length: > 0 } db ? db : database,
            name.SchemaIdentifier?.Value is { Length: > 0 } schema ? schema : null, id.Value);
    }

    internal static SchemaObject FromDefinition(string? db, string? schema, string name, string kind,
        TableDefinition definition, string text)
    {
        var columns = definition.ColumnDefinitions.Select(item =>
        {
            var nullable = item.Constraints.OfType<NullableConstraintDefinition>().LastOrDefault();
            return new SchemaColumn(item.ColumnIdentifier.Value, null, SchemaTypes.Read(item.DataType), nullable?.Nullable,
                item.IdentityOptions is not null, item.ComputedColumnExpression is not null, item.Collation?.Value,
                FragmentText(text, item.ComputedColumnExpression), FragmentText(text, item.DefaultConstraint?.Expression),
                nullable is null ? null : "declaration");
        }).ToArray();
        var item = new SchemaObject(db, schema, name, kind, null, columns, [], [],
            columns.Select(c => c.Name).Distinct(StringComparer.Ordinal).Count() == columns.Length ? "provided" : "conflict");
        var constraints = definition.TableConstraints.Select(c => (c, (string?)null))
            .Concat(definition.ColumnDefinitions.SelectMany(column => column.Constraints
                .Where(c => c is not NullableConstraintDefinition)
                .Select(c => (c, (string?)column.ColumnIdentifier.Value))));
        item = AddConstraints(item, constraints, text);
        foreach (var index in definition.Indexes.Concat(definition.ColumnDefinitions.Select(c => c.Index).OfType<IndexDefinition>()))
            item = WithIndex(item, new(index.Name?.Value, null,
                index.IndexType?.IndexTypeKind switch
                {
                    IndexTypeKind.Clustered => "clustered", IndexTypeKind.NonClustered or null => "nonclustered",
                    IndexTypeKind.NonClusteredHash => "hash",
                    IndexTypeKind.ClusteredColumnStore or IndexTypeKind.NonClusteredColumnStore => "columnstore", _ => "other"
                },
                index.Unique, false, false, index.FilterPredicate is not null,
                FragmentText(text, index.FilterPredicate), null, null, IndexColumns(index.Columns ?? [], index.IncludeColumns ?? []),
                FragmentText(text, index.OnFileGroupOrPartitionScheme)));
        return item;
    }

    private static SchemaObject AddConstraints(SchemaObject item, IEnumerable<(ConstraintDefinition Definition, string? Column)> constraints, string text)
    {
        var rows = constraints.Select(pair => (pair.Definition, pair.Column, Metadata: Constraint(pair.Definition, pair.Column, text))).ToArray();
        item = WithConstraints(item, rows.Select(row => row.Metadata));
        foreach (var row in rows)
        {
            if (item.Kind != "table" || row.Definition is not UniqueConstraintDefinition { Clustered: bool clustered } key)
                continue;
            var keys = key.Columns.Count > 0 ? IndexColumns(key.Columns, []) :
                row.Column is { } name ? [new(name, 1, false, false)] : Array.Empty<SchemaIndexColumn>();
            if (keys.Length > 0)
                item = WithIndex(item, new(row.Metadata.Name, null, clustered ? "clustered" : "nonclustered",
                    true, key.IsPrimaryKey, !key.IsPrimaryKey, false, null, null, null, keys));
        }
        return item;
    }

    private static SchemaObject WithConstraints(SchemaObject item, IEnumerable<SchemaConstraint> added)
    {
        var existing = item.Constraints.ToList();
        var columns = item.Columns.GroupBy(c => c.Name, StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.Ordinal);
        foreach (var constraint in added)
        {
            if (constraint.Name is not null && existing.Any(c => c.Name == constraint.Name) ||
                constraint.Columns.Any(name => !columns.ContainsKey(name)))
                item = item with { State = "conflict" };
            if (constraint.Kind == "primary-key")
            {
                if (existing.Any(c => c.Kind == "primary-key")) item = item with { State = "conflict" };
                foreach (var key in constraint.Columns)
                {
                    if (!columns.TryGetValue(key, out var column)) continue;
                    if (column.Nullable == true) item = item with { State = "conflict" };
                    else if (column.Nullable is null)
                        columns[key] = column with { Nullable = false, NullEvidence = "primary-key" };
                }
            }
            existing.Add(constraint);
        }
        return item with { Columns = columns.Values.ToArray(), Constraints = existing };
    }

    private static SchemaObject WithIndex(SchemaObject item, SchemaIndex index)
    {
        var columns = item.Columns.Select(c => c.Name).ToHashSet(StringComparer.Ordinal);
        if (item.Indexes.Any(i => i.Name is not null && i.Name == index.Name) ||
            index.Columns.Any(c => !columns.Contains(c.Name)) ||
            index.Columns.Select(c => c.Name).Distinct(StringComparer.Ordinal).Count() != index.Columns.Count)
            return item with { State = "conflict" };
        return item with { Indexes = [.. item.Indexes, index] };
    }

    private static SchemaConstraint Constraint(ConstraintDefinition constraint, string? column, string text)
    {
        var name = constraint.ConstraintIdentifier?.Value;
        var parent = column is null ? Array.Empty<string>() : [column];
        return constraint switch
        {
            UniqueConstraintDefinition key => new(name, key.IsPrimaryKey ? "primary-key" : "unique",
                key.Columns.Count == 0 ? parent : key.Columns.Select(col => col.Column.MultiPartIdentifier.Identifiers[^1].Value).ToArray(),
                null, null, null, null),
            CheckConstraintDefinition check => new(name, "check", parent, FragmentText(text, check.CheckCondition), null, null, null),
            ForeignKeyConstraintDefinition fk => new(name, "foreign-key", fk.Columns.Count == 0 ? parent :
                fk.Columns.Select(id => id.Value).ToArray(), FragmentText(text, fk), null, null, null),
            DefaultConstraintDefinition fallback => new(name, "default", fallback.Column is { } id ? [id.Value] : parent,
                FragmentText(text, fallback.Expression), null, null, null),
            _ => new(name, "other", parent, null, null, null, null)
        };
    }

    private static SchemaIndexColumn[] IndexColumns(IList<ColumnWithSortOrder> keys, IList<ColumnReferenceExpression> includes) =>
        keys.Select((key, i) => new SchemaIndexColumn(key.Column.MultiPartIdentifier.Identifiers[^1].Value, i + 1,
            key.SortOrder == SortOrder.Descending, false)).Concat(includes.Select(col =>
            new SchemaIndexColumn(col.MultiPartIdentifier.Identifiers[^1].Value, 0, null, true))).ToArray();

    internal static string? FragmentText(string text, TSqlFragment? part) => part is null || part.StartOffset < 0 ||
        part.FragmentLength <= 0 || part.FragmentLength > text.Length - part.StartOffset
        ? null : text.Substring(part.StartOffset, part.FragmentLength);
}
