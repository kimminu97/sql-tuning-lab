using System.Diagnostics;
using System.Globalization;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.Rewrites;

namespace SqlTuningLab.Core.Schema;

public static class SchemaEvaluation
{
    public static SchemaSqlEvidence Analyze(string sql, SchemaUse schema, Action<string, double>? timing = null)
    {
        if (sql.Length > SqlAnalyzer.MaxLength) throw new SchemaInputException("sql-size");
        var start = Stopwatch.GetTimestamp();
        SchemaInput.ValidateUse(schema);
        Report("validate");
        var root = SqlAnalyzer.Parse(sql, out var errors);
        if (errors.Count != 0) throw new SchemaInputException("sql-syntax", errors[0].Line, errors[0].Column);
        var analysis = SqlAnalyzer.AnalyzeParsed(sql, root, errors);
        var source = new SqlStatementSpans(sql);
        Report("sql-ast");
        var lookup = new SchemaLookup(schema);
        Report("object-index");
        var bindings = SchemaBinder.Bind(sql, root, lookup);
        Report("binding");
        var visitor = new RewriteVisitor(sql, root, analysis.Statements);
        root.Accept(visitor);
        var chosen = visitor.Options.Values.SelectMany(list => list)
            .DistinctBy(plan => (plan.Pattern, plan.Edit.StartOffset, plan.Edit.FragmentLength))
            .Select(plan => Assess(plan, bindings, schema)).ToArray();
        Report("prerequisites");
        if (chosen.Length > 6000) throw new SchemaInputException("evidence-limit");

        var ordered = bindings.Columns.OrderBy(entry => entry.Key).Select(entry => entry.Value).ToArray();
        var starts = ordered.Select(item => item.SourceStart!.Value).ToArray();
        var comparisons = bindings.Comparisons.Select(item => item.Comparison)
            .OrderBy(item => item.StartOffset).ToArray();
        var compareStarts = comparisons.Select(item => item.StartOffset).ToArray();
        var arithmetic = bindings.Arithmetic.GroupBy(expr => expr.StartOffset).ToDictionary(group => group.Key, group => group.First());
        var diagnostics = new List<SchemaDiagnostic>();
        for (var i = 0; i < analysis.Findings.Count; i++)
        {
            var finding = analysis.Findings[i];
            if (finding.RuleId is "SQL001" or "SQL003" or "SQL006") continue;
            var from = source.Offset(finding.StartLine, finding.StartColumn);
            var to = source.Offset(finding.EndLine, finding.EndColumn);
            string? target = null, literal = null, note = null;
            if (finding.RuleId is "SQL007" or "SQL008" && Enclosing(from, to) is { } comparison)
            {
                target = ConversionType(comparison.FirstExpression) ?? ConversionType(comparison.SecondExpression);
                if (finding.RuleId == "SQL007")
                {
                    from = comparison.StartOffset;
                    to = from + comparison.FragmentLength;
                    note = "comparison-metadata";
                }
            }
            if (finding.RuleId == "SQL010" && arithmetic.TryGetValue(from, out var math))
            {
                literal = LiteralType(math.FirstExpression) ?? LiteralType(math.SecondExpression);
                note = "arithmetic-range";
            }
            var begin = LowerBound(starts, from);
            var count = LowerBound(starts, to) - begin;
            var evidence = ordered.AsSpan(begin, Math.Min(count, 8)).ToArray();
            if (finding.RuleId == "SQL011")
            {
                var databases = evidence.Select(item => item.Database).OfType<string>().Distinct(StringComparer.Ordinal).ToArray();
                note = databases is [var database] ? Oppo(schema.Snapshot, database) : "oppo-unknown";
            }
            SchemaRewriteAssessment? context = null;
            if (finding.RuleId == "SQL004" && bindings.AntiPredicates.TryGetValue(from, out var predicate) &&
                predicate.Expression is ColumnReferenceExpression left &&
                predicate.Subquery?.QueryExpression is QuerySpecification
                { SelectElements: [SelectScalarExpression { Expression: ColumnReferenceExpression right }] })
            {
                var operands = new[] { Binding(left, bindings), Binding(right, bindings) };
                var (state, reason) = NullRequirement(operands);
                evidence = operands;
                count = operands.Length;
                context = new("not-in-exists", predicate.StartOffset, predicate.FragmentLength,
                    [new("RequiresNonNullableOperand", state, schema.Snapshot.SourceKind, "outer-and-inner-query", reason, operands)]);
            }
            if (evidence.Length > 0 || note is not null)
                diagnostics.Add(new(i, evidence, note, target, literal, count, context));
        }
        if (diagnostics.Count > 8000) throw new SchemaInputException("evidence-limit");
        var counts = bindings.Columns.Values.Concat(bindings.Objects).GroupBy(item => item.State, StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
        Report("guidance");
        return new(diagnostics, chosen, counts, bindings.Columns.Values.Count(item => item.Type?.SystemName is not null));

        void Report(string name)
        {
            var elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            timing?.Invoke(name, elapsed);
            start = Stopwatch.GetTimestamp();
        }

        BooleanComparisonExpression? Enclosing(int first, int last)
        {
            var i = LowerBound(compareStarts, first + 1) - 1;
            for (var tried = 0; i >= 0 && tried < 32; i--, tried++)
                if (comparisons[i].StartOffset + comparisons[i].FragmentLength >= last) return comparisons[i];
            return null;
        }
    }

    private static int LowerBound(int[] values, int key)
    {
        var lo = 0;
        var hi = values.Length;
        while (lo < hi)
        {
            var pivot = lo + (hi - lo) / 2;
            if (values[pivot] < key) lo = pivot + 1; else hi = pivot;
        }
        return lo;
    }

    private static string? ConversionType(ScalarExpression expression) => expression switch
    {
        CastCall cast => SchemaTypes.Read(cast.DataType).Name,
        ConvertCall convert => SchemaTypes.Read(convert.DataType).Name,
        TryCastCall cast => SchemaTypes.Read(cast.DataType).Name,
        TryConvertCall convert => SchemaTypes.Read(convert.DataType).Name,
        ParenthesisExpression wrapped => ConversionType(wrapped.Expression),
        _ => null
    };
    private static string? LiteralType(ScalarExpression expression) => expression switch
    {
        IntegerLiteral integer => int.TryParse(integer.Value, NumberStyles.None, CultureInfo.InvariantCulture, out _) ? "int" : "decimal",
        NumericLiteral => "decimal", RealLiteral => "float", MoneyLiteral => "money",
        StringLiteral { IsNational: true } => "nvarchar", StringLiteral => "varchar",
        UnaryExpression signed => LiteralType(signed.Expression), _ => null
    };

    private static string Oppo(SchemaSnapshot snapshot, string database)
    {
        var db = snapshot.Databases.FirstOrDefault(row => row.Name == database);
        if (db is { CompatibilityLevel: < 170 } or { Oppo: false } ||
            snapshot.ServerEnvironment is { ProductMajorVersion: < 17, EngineEdition: 2 or 3 or 4 })
            return "oppo-requirement-missing";
        return snapshot.ServerEnvironment is { ProductMajorVersion: 17, EngineEdition: 2 or 3 or 4 } &&
            db is { CompatibilityLevel: 170, Oppo: true } ? "oppo-eligibility-recorded" : "oppo-unknown";
    }

    internal static SchemaRewriteAssessment Assess(RewritePlan plan, SchemaBinder binder, SchemaUse schema)
    {
        var operands = plan.Operands.Select(column => Binding(column, binder)).ToArray();
        var output = plan.Preconditions.Select(requirement => Evaluate(requirement.Code)).ToArray();
        return new(plan.Pattern, plan.Edit.StartOffset, plan.Edit.FragmentLength, output);

        SchemaRequirementEvaluation Evaluate(string code)
        {
            var (state, reason) = Result(code);
            var source = operands.Any(item => item.Scope is "local-temp" or "global-temp" or "table-variable")
                ? "script-and-" + schema.Snapshot.SourceKind : schema.Snapshot.SourceKind;
            return new(code, state, source,
                plan.Pattern == "not-in-exists" ? "outer-and-inner-query" : "query-block", reason, operands);
        }

        (string, string) Result(string code)
        {
            if (code == "RequiresExecutionContext") return ("unknown", "runtime-context");
            if (operands.Any(item => item.State == "conflict")) return ("conflicting-evidence", "binding-conflict");
            if (code == "RequiresNonNullableOperand")
                return NullRequirement(operands);
            if (operands.Length == 0 || operands.Any(item => item.State != "bound"))
                return ("unknown", "binding-unconfirmed");
            if (code == "RequiresObjectBinding") return ("satisfied", "direct-binding");
            if (code == "RequiresCompatibleComparison")
                return Comparison(plan, operands);
            if (code is "RequiresColumnType" or "RequiresValueRange")
            {
                if (operands is not [var operand])
                    return ("unknown", "type-unrecorded");
                if (operand.Type?.Alias == true) return ("not-satisfied", "alias-type-outside-policy");
                if (operand.Type is not { SystemName: { } type, Alias: false }) return ("unknown", "type-unrecorded");
                if (operand.Computed) return ("unknown", "computed-expression");
                if (plan.Pattern is "isnull-int" or "coalesce-int")
                    return type == "int" ? ("satisfied", "builtin-int") : ("not-satisfied", "type-mismatch");
                if (plan.Rule == "SQL002")
                {
                    if (type is not ("date" or "datetime" or "datetime2" or "smalldatetime") ||
                        type == "smalldatetime" && plan.Pattern == "year-range")
                        return ("not-satisfied", "type-mismatch");
                    var minimum = type switch
                    {
                        "datetime" => new DateOnly(1753, 1, 1),
                        "smalldatetime" => new DateOnly(1900, 1, 1),
                        _ => DateOnly.MinValue
                    };
                    var maximum = type == "smalldatetime" ? new DateOnly(2079, 6, 6) : DateOnly.MaxValue;
                    return plan.DateStart is { } start && start < minimum || plan.DateEnd is { } end && end > maximum
                        ? ("not-satisfied", "date-out-of-range") : ("satisfied", "date-type-and-boundary");
                }
            }
            return ("unknown", "runtime-context");
        }
    }

    private static SchemaBinding Binding(ColumnReferenceExpression column, SchemaBinder binder) =>
        binder.Columns.GetValueOrDefault(column.StartOffset) ?? new("unsupported", "unknown", SourceStart: column.StartOffset);

    private static (string, string) NullRequirement(SchemaBinding[] operands)
    {
        if (operands.Any(item => item.State == "conflict")) return ("conflicting-evidence", "binding-conflict");
        if (operands.Any(item => item.State == "bound" && item.EffectiveNull == "possible")) return ("not-satisfied", "possible-null");
        if (operands.Length > 0 && operands.All(item => item.State == "bound" && item.EffectiveNull == "not-null"))
            return ("satisfied", "non-null-context");
        return ("unknown", "nullability-unrecorded");
    }

    private static (string, string) Comparison(RewritePlan plan, SchemaBinding[] operands)
    {
        if (operands.Any(item => item.Computed || item.Type is not { SystemName: not null, Alias: false }))
            return ("unknown", "comparison-unconfirmed");
        if (plan.Pattern == "not-in-exists" && operands is [var left, var right])
        {
            var a = left.Type!;
            var b = right.Type!;
            if (a.SystemName != b.SystemName) return ("not-satisfied", "comparison-type-mismatch");
            if (!SchemaTypes.Supported.Contains(a.SystemName!)) return ("unknown", "comparison-unconfirmed");
            if (a.SystemName is "varchar" or "nvarchar" or "char" or "nchar" &&
                (left.Collation is null || right.Collation is null || left.Collation != right.Collation))
                return ("unknown", "collation-unconfirmed");
            if (a.SystemName is "varchar" or "nvarchar" or "char" or "nchar" or "binary" or "varbinary" && a.MaxLength is null ||
                a.SystemName is "decimal" or "numeric" && (a.Precision is null || a.Scale is null) ||
                a.SystemName is "datetime2" or "datetimeoffset" or "time" && a.Scale is null)
                return ("unknown", "comparison-unconfirmed");
            return (a.MaxLength, a.Precision, a.Scale) == (b.MaxLength, b.Precision, b.Scale)
                ? ("satisfied", "recorded-comparison") : ("unknown", "comparison-unconfirmed");
        }
        if (plan.Pattern == "or-in" && operands is [var candidate] && candidate.Type?.SystemName is { } type)
        {
            long? maximum = type switch { "tinyint" => 255, "smallint" => 32767, "int" or "bigint" => int.MaxValue, _ => null };
            if (maximum is not null && plan.Values.Count >= 3 && plan.Values.All(value => value is IntegerLiteral number &&
                long.TryParse(number.Value, NumberStyles.None, CultureInfo.InvariantCulture, out var parsed) && parsed <= maximum))
                return ("satisfied", "integer-literal-range");
        }
        return ("unknown", "comparison-unconfirmed");
    }
}
