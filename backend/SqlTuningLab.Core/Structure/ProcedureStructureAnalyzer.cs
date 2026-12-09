using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Structure;

internal sealed partial class ProcedureStructureAnalyzer
{
    private readonly SqlStatementSpans source;
    private readonly Dictionary<(int Offset, string Kind), SqlStatementSpan> links;
    private readonly List<StructureScope> scopes = [];
    private readonly List<StructureStatement> statements = [];
    private readonly List<StructureQuery> queries = [];
    private readonly List<StructureObject> objects = [];
    private readonly List<StructureReference> references = [];
    private readonly List<StructureEdge> edges = [];
    private readonly HashSet<StructureEdge> seenEdges = [];
    private readonly Dictionary<(string Scope, string Kind, string Identity), StructureObject> objectIndex = [];
    private readonly Dictionary<string, ScopeBindings> bindings = new(StringComparer.Ordinal);
    private readonly ScopeBindings globalCursorBindings = new();
    private string batchKey = "";
    private string? procedureKey;
    private int databaseSegment;

    private sealed class ScopeBindings
    {
        public Dictionary<string, StructureObject> TableParameters { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, StructureObject> Cursors { get; } = new(StringComparer.Ordinal);
        public HashSet<string> AmbiguousCursors { get; } = new(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> CursorNames { get; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private ProcedureStructureAnalyzer(SqlStatementSpans source, IReadOnlyList<SqlStatementSpan> spans)
    {
        this.source = source;
        links = new();
        foreach (var span in spans) links.TryAdd((span.StartOffset, span.Kind), span);
    }

    public static ProcedureStructureAnalysis? Analyze(TSqlFragment fragment, SqlStatementSpans source,
        IReadOnlyList<SqlStatementSpan> spans, IReadOnlyList<Finding> findings)
    {
        if (fragment is not TSqlScript script) return null;
        var analyzer = new ProcedureStructureAnalyzer(source, spans);
        analyzer.Read(script);
        analyzer.AttachFindings(findings);
        return new(analyzer.scopes, analyzer.statements, analyzer.queries, analyzer.objects,
            analyzer.references, analyzer.edges, analyzer.Reviews());
    }

    private string ScopeKey => procedureKey ?? batchKey;
    private ScopeBindings Bindings => bindings[ScopeKey];
    private StructureRange Range(TSqlFragment fragment)
    {
        var start = Math.Clamp(fragment.StartOffset, 0, source.Length);
        var length = Math.Clamp(fragment.FragmentLength, 0, source.Length - start);
        var (line, column) = source.Position(start);
        var (endLine, endColumn) = source.Position(start + length);
        return new(start, length, line, column, endLine, endColumn);
    }

    private void Read(TSqlScript script)
    {
        var index = 0;
        scopes.Add(new("script", "script", null, null, Range(script)));
        foreach (var batch in script.Batches)
        {
            batchKey = $"batch-{++index}";
            databaseSegment = 0;
            bindings[batchKey] = new();
            scopes.Add(new(batchKey, "batch", "script", null, Range(batch)));
            foreach (var item in batch.Statements)
            {
                ReadStatement(item, null, []);
            }
        }
    }

    private void ReadStatement(TSqlStatement item, StructureStatement? parent, IReadOnlyList<ControlFrame> context)
    {
        var range = Range(item);
        var found = links.GetValueOrDefault((range.SourceStart, item.GetType().Name));
        var role = StatementRole(item);
        var statement = new StructureStatement($"stmt-{statements.Count + 1}", batchKey, procedureKey, parent?.Key,
            found?.EndOffset == range.SourceStart + range.SourceLength ? found.StatementKey : null,
            StatementKind(item), role, range, parent is null ? 0 : parent.Depth + 1, statements.Count + 1, context,
            item is IfStatement conditional ? Range(conditional.Predicate) :
                item is WhileStatement loop ? Range(loop.Predicate) : null);
        if (item is ProcedureStatementBody procedure)
        {
            procedureKey = $"proc-{statement.LexicalOrder}";
            scopes.Add(new(procedureKey, "procedure", batchKey, Display(procedure.ProcedureReference?.Name), range));
            bindings[procedureKey] = new();
            statement = statement with { ProcedureKey = procedureKey };
        }
        statements.Add(statement);
        if (role == "unsupported") statement.Flags.Add("unsupported");
        var visitor = new ReferenceVisitor(this, statement);
        switch (item)
        {
            case ProcedureStatementBody body:
                foreach (var parameter in body.Parameters)
                {
                    if (parameter.Modifier != ParameterModifier.ReadOnly || parameter.DataType is not UserDataTypeReference)
                        continue;
                    var name = parameter.VariableName.Value;
                    var table = Object("table-parameter", ScopeKey, name, name);
                    table.Flags.Add("parameter-type-unknown");
                    Bindings.TableParameters.TryAdd(name, table);
                    Reference(statement, null, table, "declare", parameter.VariableName);
                }
                if (body.StatementList is null) statement.Flags.Add("external-body");
                else ReadChildren(body.StatementList.Statements, statement, context);
                procedureKey = null;
                break;
            case BeginEndBlockStatement block:
                ReadChildren(block.StatementList.Statements, statement, context);
                break;
            case IfStatement branch:
                branch.Predicate.Accept(visitor);
                ReadStatement(branch.ThenStatement, statement, [.. context, new(statement.Key, "if")]);
                if (branch.ElseStatement is not null)
                    ReadStatement(branch.ElseStatement, statement, [.. context, new(statement.Key, "else")]);
                break;
            case WhileStatement repeat:
                repeat.Predicate.Accept(visitor);
                ReadStatement(repeat.Statement, statement, [.. context, new(statement.Key, "while")]);
                break;
            case TryCatchStatement attempt:
                ReadChildren(attempt.TryStatements.Statements, statement, [.. context, new(statement.Key, "try")]);
                ReadChildren(attempt.CatchStatements.Statements, statement, [.. context, new(statement.Key, "catch")]);
                break;
            case AlterTableStatement alter:
                visitor.ReadAlter(alter);
                break;
            default:
                if (item is StatementWithCtesAndXmlNamespaces { WithCtesAndXmlNamespaces: { } with })
                    with.Accept(visitor);
                item.Accept(visitor);
                if (item is SelectStatement { Into: null } select && ReturnsRows(select.QueryExpression))
                {
                    statement.PossibleResult = true;
                    Edge(statement.Key, "result-" + statement.Key, "possible-result", statement.Key);
                }
                if (item is ReturnStatement or BreakStatement or ContinueStatement or ThrowStatement or GoToStatement)
                    statement.Flags.Add("possible-exit");
                if (item is GoToStatement or LabelStatement or RollbackTransactionStatement or CommitTransactionStatement or UseStatement)
                    statement.Flags.Add("flow-uncertain");
                if (item is UseStatement) databaseSegment++;
                break;
        }
    }

    private void ReadChildren(IEnumerable<TSqlStatement> children, StructureStatement parent, IReadOnlyList<ControlFrame> context)
    {
        foreach (var child in children) ReadStatement(child, parent, context);
    }

    private static bool ReturnsRows(QueryExpression query) => query switch
    {
        QuerySpecification select => select.SelectElements.Count != 0 && select.SelectElements.All(element => element is not SelectSetVariable),
        BinaryQueryExpression binary => ReturnsRows(binary.FirstQueryExpression) && ReturnsRows(binary.SecondQueryExpression),
        QueryParenthesisExpression parentheses => ReturnsRows(parentheses.QueryExpression),
        _ => false
    };

    private static string StatementRole(TSqlStatement sql) => sql switch
    {
        ProcedureStatementBody or BeginEndBlockStatement => "container",
        IfStatement or WhileStatement or TryCatchStatement or ReturnStatement or BreakStatement or ContinueStatement or ThrowStatement
            or GoToStatement or LabelStatement or BeginTransactionStatement or CommitTransactionStatement
            or RollbackTransactionStatement or SaveTransactionStatement => "control",
        SelectStatement or InsertStatement or UpdateStatement or DeleteStatement or MergeStatement => "data",
        CreateTableStatement or AlterTableStatement or DropTableStatement or TruncateTableStatement or CreateIndexStatement
            or DeclareTableVariableStatement or DeclareVariableStatement or SetVariableStatement or ExecuteStatement or UseStatement
            or DeclareCursorStatement or OpenCursorStatement or FetchCursorStatement or CloseCursorStatement or DeallocateCursorStatement => "supported",
        _ => "unsupported"
    };

    private static string StatementKind(TSqlStatement item) => item is SelectStatement { Into: not null }
        ? "SelectIntoStatement" : item.GetType().Name;

    private static string? Display(SchemaObjectName? name) => name is null ? null : DisplayParts(name);

    private static string DisplayParts(MultiPartIdentifier name) =>
        string.Join('.', name.Identifiers.Select(part => part?.Value is { Length: > 0 } value
            ? "[" + value.Replace("]", "]]", StringComparison.Ordinal) + "]" : ""));

    private StructureObject Object(string kind, string scope, string identity, string? name)
    {
        if (objectIndex.TryGetValue((scope, kind, identity), out var item)) return item;
        item = new($"obj-{objects.Count + 1}", kind, scope, name);
        objectIndex.Add((scope, kind, identity), item);
        objects.Add(item);
        return item;
    }

    private StructureObject Named(SchemaObjectName name, bool function = false)
    {
        var display = Display(name)!;
        var baseName = name.BaseIdentifier?.Value ?? "";
        if (name.Identifiers.Count == 1 && baseName.StartsWith('#') && !function)
        {
            var kind = baseName.StartsWith("##", StringComparison.Ordinal) ? "global-temp" : "local-temp";
            return Object(kind, kind == "global-temp" ? "script" : procedureKey ?? "script", baseName, baseName);
        }
        var status = name.Identifiers.Count == 4 ? "remote" : function ? "table-function" : "named";
        var item = Object(status, ScopeKey, databaseSegment + "/" + display, display);
        if (status == "named" && item.Flags.Count == 0)
            item.Flags.Add(name.Identifiers.Any(part => string.IsNullOrEmpty(part?.Value)) || name.Identifiers.Count < 3
                ? "binding-unconfirmed" : "definition-unconfirmed");
        return item;
    }

    private void Reference(StructureStatement statement, StructureQuery? query, StructureObject item, string role,
        TSqlFragment span, string? alias = null, string? flowActor = null)
    {
        references.Add(new(statement.Key, query?.Key, item.Key, role, Range(span), alias));
        // CTE definitions have their own actor so reading a non-recursive CTE does not invent a cycle.
        var actor = flowActor ?? statement.Key;
        var kind = item.Kind == "unresolved" ? "unresolved" : role switch
        {
            "read" when item.Kind == "cte" => "cte-read",
            "read" => "read",
            "insert" or "update" or "delete" or "merge" or "output" or "select-into" => "write",
            "create" or "declare" or "define-cte" => "create",
            "call" => "call",
            "drop" => "drop",
            "alter" or "truncate" or "index" => "ddl",
            _ => "cursor"
        };
        if (role == "read") Edge(item.Key, actor, kind, statement.Key);
        else Edge(actor, item.Key, kind, statement.Key);
    }

    private void Edge(string from, string to, string kind, string owner)
    {
        var edge = new StructureEdge(from, to, kind, owner);
        if (seenEdges.Add(edge)) edges.Add(edge);
    }

    private void AttachFindings(IReadOnlyList<Finding> findings)
    {
        var executable = statements.Where(statement => statement.LinkStatementKey is not null)
            .ToDictionary(statement => statement.LinkStatementKey!, StringComparer.Ordinal);
        var ordered = statements.OrderBy(statement => statement.Range.SourceStart).ThenBy(statement => statement.Depth).ToArray();
        var active = new List<StructureStatement>();
        var next = 0;
        for (var i = 0; i < findings.Count; i++)
        {
            var finding = findings[i];
            if (finding.StatementKey is { } key && executable.TryGetValue(key, out var linked))
            {
                linked.FindingIndexes.Add(i);
                continue;
            }
            var start = source.Offset(finding.StartLine, finding.StartColumn);
            var end = source.Offset(finding.EndLine, finding.EndColumn);
            while (next < ordered.Length && ordered[next].Range.SourceStart <= start)
            {
                var item = ordered[next++];
                while (active.Count > 0 && End(active[^1]) <= item.Range.SourceStart) active.RemoveAt(active.Count - 1);
                active.Add(item);
            }
            while (active.Count > 0 && End(active[^1]) <= start) active.RemoveAt(active.Count - 1);
            if (start >= 0 && end > start)
                for (var j = active.Count - 1; j >= 0; j--)
                    if (End(active[j]) >= end) { active[j].FindingIndexes.Add(i); break; }
        }
        static int End(StructureStatement item) => item.Range.SourceStart + item.Range.SourceLength;
    }

    private IReadOnlyList<StructureReview> Reviews()
    {
        var result = new List<StructureReview>();
        var byStatement = statements.ToDictionary(item => item.Key, StringComparer.Ordinal);
        var byObject = references.ToLookup(item => item.ObjectKey, StringComparer.Ordinal);
        var dynamicScopes = statements.Where(node => node.CallKind is "dynamic-literal" or "dynamic-expression" or "sp-executesql" or "unresolved")
            .Select(node => node.ProcedureKey ?? "script").ToHashSet(StringComparer.Ordinal);
        var boundaries = statements.Where(node => node.CallKind is not null || node.Flags.Contains("possible-exit") ||
            node.Kind is nameof(RollbackTransactionStatement) or nameof(LabelStatement))
            .GroupBy(node => node.ProcedureKey ?? "script", StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.Select(node => node.LexicalOrder).ToArray(), StringComparer.Ordinal);
        var loops = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var item in objects)
        {
            var usage = byObject[item.Key].ToArray();
            var reads = usage.Where(entry => entry.Role == "read").ToArray();
            var definitions = usage.Where(entry => entry.Role is "create" or "declare").ToArray();
            void Add(string kind, IEnumerable<StructureReference> evidence)
            {
                var matches = evidence.ToArray();
                if (matches.Length > 0) result.Add(new(kind, item.ScopeKey, item.Key,
                    matches.Select(entry => entry.StatementKey).Distinct().ToArray(), matches.Length));
            }
            if (reads.Select(read => read.StatementKey).Distinct().Skip(1).Any() &&
                item.Kind is "named" or "remote" or "local-temp" or "global-temp" or "table-variable" or "table-parameter")
                Add("repeated-read", reads);
            var repeatedHere = reads.GroupBy(read => read.StatementKey).Where(group => group.Skip(1).Any()).SelectMany(group => group);
            if (item.Kind is "named" or "local-temp" or "global-temp") Add("same-statement-read", repeatedHere);
            if (item.Kind is "local-temp" or "global-temp" or "table-variable")
            {
                var ordinary = usage.Where(entry => entry.Role is "read" or "insert" or "update" or "delete" or "merge" or "output");
                if (definitions.Length == 0) item.Flags.Add(item.Kind == "table-variable" ? "declaration-unconfirmed" : "external-possible");
                else if (ordinary.Any(entry => entry.Range.SourceStart < definitions[0].Range.SourceStart))
                    item.Flags.Add("reference-before-definition");
                if (definitions.Any(entry => byStatement[entry.StatementKey].Context.Count > 0)) item.Flags.Add("conditional-definition");
                var lastUse = ordinary.Select(entry => entry.Range.SourceStart).DefaultIfEmpty(-1).Max();
                if (definitions.Length > 1 || usage.Any(entry => entry.Role == "drop" && entry.Range.SourceStart < lastUse))
                    item.Flags.Add("lifetime-uncertain");
                if (item.Flags.Contains("lifetime-uncertain"))
                {
                    item.Columns = null;
                    item.Constraints = 0;
                    item.DeclaredIndexes = 0;
                }
                if (dynamicScopes.Contains(item.ScopeKey) || item.Kind == "global-temp" && dynamicScopes.Count > 0)
                    item.Flags.Add("dynamic-scope-uncertain");
                if (item.Kind == "table-variable") Add("table-variable", usage);
                else
                {
                    foreach (var updates in UpdateGroups(usage, byStatement, boundaries))
                        Add("temp-repeated-update", updates);
                    if (reads.Length > 0 && ordinary.Count() >= 3) Add("temp-usage", ordinary);
                }
            }
            if (item.Kind == "cte" && reads.Length > 1) Add("cte-repeated", reads);
            if (item.Kind == "cursor") Add("cursor-processing", usage);
            foreach (var entry in usage.Where(entry => item.Kind != "unresolved" &&
                entry.Role is "insert" or "update" or "delete" or "merge" or "select-into" or "output"))
                foreach (var frame in byStatement[entry.StatementKey].Context.Where(frame => frame.Kind == "while"))
                {
                    if (!loops.TryGetValue(frame.StatementKey, out var members)) loops.Add(frame.StatementKey, members = []);
                    members.Add(entry.StatementKey);
                }
        }
        foreach (var (key, members) in loops)
        {
            var loop = byStatement[key];
            result.Add(new("loop-write", loop.ProcedureKey ?? loop.BatchKey, null, [key, .. members], members.Count));
        }
        foreach (var node in statements.Where(node => node.CallKind is not null))
            result.Add(new(node.CallKind is "static" or "remote" ? "external-call" : "dynamic-call",
                node.ProcedureKey ?? node.BatchKey, null, [node.Key], 1));
        return result;
    }

    private static IEnumerable<List<StructureReference>> UpdateGroups(
        IReadOnlyList<StructureReference> usage, Dictionary<string, StructureStatement> statements,
        Dictionary<string, int[]> boundaries)
    {
        var groups = new Dictionary<(string Scope, int Definition, int Boundary, string Context), List<StructureReference>>();
        var definition = 0;
        foreach (var entry in usage)
        {
            if (entry.Role is "create" or "drop" or "alter") definition++;
            if (entry.Role != "update") continue;
            var node = statements[entry.StatementKey];
            var scope = node.ProcedureKey ?? "script";
            var stops = boundaries.GetValueOrDefault(scope);
            var boundary = stops is null ? 0 : ~Array.BinarySearch(stops, node.LexicalOrder);
            // A repeat within the same lexical branch is reviewable. Calls, rollback and possible exits split the evidence.
            var context = string.Join('/', node.Context.Select(frame => $"{frame.StatementKey}:{frame.Kind}"));
            var key = (scope, definition, boundary, context);
            if (!groups.TryGetValue(key, out var group)) groups.Add(key, group = []);
            group.Add(entry);
        }
        return groups.Values.Where(group => group.Select(entry => entry.StatementKey).Distinct().Skip(1).Any());
    }
}
