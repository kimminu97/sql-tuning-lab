using System.Globalization;
using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rewrites;

internal sealed partial class RewriteVisitor
{
    private void MonthRange(TSqlStatement owner, QuerySpecification query, BooleanBinaryExpression and)
    {
        // A flat AND chain is left-associative. Only its last left operand is adjacent to the right operand.
        var first = and.FirstExpression is BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.And } prefix
            ? prefix.SecondExpression : and.FirstExpression;
        var y = DatePart(first, "YEAR");
        var m = DatePart(and.SecondExpression, "MONTH");
        if (y is null || m is null)
        {
            y = DatePart(and.SecondExpression, "YEAR");
            m = DatePart(first, "MONTH");
        }
        if (y is not { } year || m is not { } month) return;
        if (!SameColumn(year.Column, month.Column) || year.Value is < 1 or > 9999 || month.Value is < 1 or > 12 ||
            year.Value == 9999 && month.Value == 12)
        {
            Hold("SQL002", month.Call, "date-boundary-or-column");
            return;
        }
        var start = new DateOnly(year.Value, month.Value, 1);
        var end = start.AddMonths(1);
        var edit = ReferenceEquals(first, and.FirstExpression) ? and : new BooleanBinaryExpression
        {
            FirstTokenIndex = first.FirstTokenIndex,
            LastTokenIndex = and.SecondExpression.LastTokenIndex,
            ScriptTokenStream = and.ScriptTokenStream
        };
        if (Offer(year.Call, DatePlan("month-range", owner, query, edit, year.Column, start, end)))
            Hold("SQL002", month.Call, "combined-on-year");
    }

    private static (FunctionCall Call, ColumnReferenceExpression Column, int Value)? DatePart(BooleanExpression term, string name) =>
        Plain(term) is BooleanComparisonExpression { ComparisonType: BooleanComparisonType.Equals, FirstExpression: FunctionCall f } match &&
        BuiltIn(f, name, 1) && Column(f.Parameters[0]) is { } column && SimpleInteger(match.SecondExpression, out var value)
            ? (f, column, value) : null;

    private static bool SameColumn(ColumnReferenceExpression left, ColumnReferenceExpression right) =>
        left.MultiPartIdentifier.Identifiers.Select(part => part.Value)
            .SequenceEqual(right.MultiPartIdentifier.Identifiers.Select(part => part.Value), StringComparer.Ordinal);

    private void DailyRange(TSqlStatement owner, QuerySpecification query, BooleanComparisonExpression condition)
    {
        if (condition.ComparisonType != BooleanComparisonType.Equals) return;
        var (pattern, operand) = condition.FirstExpression switch
        {
            CastCall { DataType: SqlDataTypeReference { SqlDataTypeOption: SqlDataTypeOption.Date }, Collation: null } cast =>
                ("cast-date", cast.Parameter),
            ConvertCall { DataType: SqlDataTypeReference { SqlDataTypeOption: SqlDataTypeOption.Date }, Style: null, Collation: null } convert =>
                ("convert-date", convert.Parameter),
            _ => (null, null)
        };
        if (pattern is null || operand is null || Column(operand) is not { } column) return;
        if (condition.SecondExpression is not StringLiteral { Collation: null, Value.Length: 8 } date ||
            !DateOnly.TryParseExact(date.Value, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start) ||
            start == DateOnly.MaxValue)
        {
            Hold("SQL002", condition.FirstExpression, "date-literal");
            return;
        }
        Offer(condition.FirstExpression, DatePlan(pattern, owner, query, condition, column, start, start.AddDays(1)));
    }

    private RewritePlan DatePlan(string pattern, TSqlStatement owner, TSqlFragment query, BooleanExpression edit,
        ColumnReferenceExpression column, DateOnly start, DateOnly end)
    {
        var allowed = new List<string> { "date", "datetime2" };
        if (start >= new DateOnly(1753, 1, 1)) allowed.Add("datetime");
        if (start >= new DateOnly(1900, 1, 1) && end <= new DateOnly(2079, 6, 6)) allowed.Add("smalldatetime");
        return new("SQL002", pattern, owner, query, edit,
            () => FormattableString.Invariant($"({Text(column)} >= '{start:yyyyMMdd}' AND {Text(column)} < '{end:yyyyMMdd}')"),
            [Binding, new("RequiresColumnType", "이번 두 경계를 표현할 수 있는 원본 형식인지 확인하세요 · " + string.Join(", ", allowed)),
             new("RequiresValueRange", "yyyyMMdd 리터럴과 종료일 자정의 날짜 해석 및 저장 정밀도를 확인하세요.")], DateRisks)
            { Operands = [column], DateStart = start, DateEnd = end };
    }

    private void NullReplacement(TSqlStatement owner, QuerySpecification query, BooleanComparisonExpression comparison)
    {
        if (comparison.ComparisonType != BooleanComparisonType.Equals) return;
        var (operands, test) = (comparison.FirstExpression, comparison.SecondExpression);
        if (!SimpleInteger(test, out var tested) && SimpleInteger(operands, out tested))
            (operands, test) = (test, operands);
        var (pattern, columnValue, replacementValue) = operands switch
        {
            FunctionCall f when BuiltIn(f, "ISNULL", 2) => ("isnull-int", f.Parameters[0], f.Parameters[1]),
            CoalesceExpression { Collation: null, Expressions: [var first, var second] } => ("coalesce-int", first, second),
            _ => (null, null, null)
        };
        if (pattern is null || columnValue is null || replacementValue is null || Column(columnValue) is not { } column ||
            !SimpleInteger(test, out tested) || !SimpleInteger(replacementValue, out var replaced) || replaced != tested)
            return;
        var value = tested.ToString(CultureInfo.InvariantCulture);
        Offer(operands, new RewritePlan("SQL009", pattern, owner, query, comparison,
            () => $"({Text(column)} = {value} OR {Text(column)} IS NULL)",
            [Binding, new("RequiresColumnType", "이 컬럼의 실제 자료형이 int인지 확인하세요.")],
            [pattern == "isnull-int" ? "ISNULL은 첫 인자 형식을 따릅니다. 다른 자료형에서는 변환·잘림이 달라질 수 있습니다."
                : "COALESCE는 자료형 우선순위와 인자 평가 방식의 영향을 받습니다. 이 가이드는 두 직접 인자에 한정됩니다.",
             "NULL, 대체값과 다른 정수에서 WHERE가 선택하는 행과 오류 동작을 대조하세요."]) { Operands = [column] });
    }

    private void AntiJoin(TSqlStatement owner, QuerySpecification outer, InPredicate original)
    {
        if (SingleFrom(outer) is not { Alias: { } outerAlias } ||
            Column(original.Expression) is not { } left || !Qualified(left, outerAlias) ||
            original.Subquery?.QueryExpression is not QuerySpecification
            {
                SelectElements: [SelectScalarExpression { Expression: ColumnReferenceExpression right }],
                TopRowFilter: null, GroupByClause: null, HavingClause: null, WindowClause: null,
                OrderByClause: null, OffsetClause: null, ForClause: null
            } inner || Column(right) is null ||
            SingleFrom(inner) is not { Alias: { } innerAlias } ||
            CouldShadow(innerAlias, outerAlias) || !Qualified(right, innerAlias) ||
            inner.WhereClause is { SearchCondition: var filter } && !LocalFilter(filter, innerAlias))
        {
            Hold("SQL004", original, "binding-or-subquery");
            return;
        }

        Offer(original, new RewritePlan("SQL004", "not-in-exists", owner, outer, original, () =>
        {
            var comparison = $"{Text(right)} = {Text(left)}";
            var predicate = inner.WhereClause is { SearchCondition: var filter }
                ? $"({Text(filter)}) AND {comparison}" : comparison;
            return $"(NOT EXISTS (SELECT 1 {Text(inner.FromClause!)} WHERE {predicate}))";
        }, [Binding, Comparison,
            new("RequiresNonNullableOperand", "외부 비교 컬럼과 내부 결과가 모두 NULL을 반환하지 않는지 확인하세요. OUTER JOIN과 정의도 확인합니다."),
            new("RequiresExecutionContext", "원본의 NULL 비교 설정과 서브쿼리 필터 의미를 유지하는지 확인하세요.")],
            ["외부 NULL은 내부 집합이 비어 있을 때와 비어 있지 않을 때 동작이 다릅니다.",
             "내부 NULL, 빈 집합, 일치·불일치, 중복 및 NULL과 값의 혼합에서 결과를 비교하세요."]) { Operands = [left, right] });
    }

    private static NamedTableReference? SingleFrom(QuerySpecification query) =>
        query.FromClause?.TableReferences is [NamedTableReference { TableSampleClause: null, TemporalClause: null } table] ? table : null;

    private static bool Qualified(ColumnReferenceExpression column, Identifier alias) =>
        column.MultiPartIdentifier.Identifiers is [var qualifier, _] && qualifier.Value == alias.Value;

    // Moving the outer reference into the inner query must not introduce a plausible alias match.
    private static bool CouldShadow(Identifier inner, Identifier outer) =>
        inner.Value.Equals(outer.Value, StringComparison.OrdinalIgnoreCase) ||
        CultureInfo.InvariantCulture.CompareInfo.Compare(inner.Value, outer.Value,
            CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace | CompareOptions.IgnoreKanaType | CompareOptions.IgnoreWidth) == 0;

    private static bool LocalFilter(BooleanExpression expression, Identifier alias) => Plain(expression) switch
    {
        BooleanBinaryExpression group => LocalFilter(group.FirstExpression, alias) && LocalFilter(group.SecondExpression, alias),
        BooleanNotExpression not => LocalFilter(not.Expression, alias),
        BooleanComparisonExpression pair => LocalTerm(pair.FirstExpression, alias) && LocalTerm(pair.SecondExpression, alias),
        BooleanIsNullExpression test => LocalTerm(test.Expression, alias),
        _ => false
    };

    private static bool LocalTerm(ScalarExpression value, Identifier alias) =>
        value is Literal { Collation: null } or VariableReference { Collation: null } ||
        Column(value) is { } column && Qualified(column, alias);

    private sealed record OptionalMatch(VariableReference Variable, BooleanComparisonExpression Filter, ColumnReferenceExpression Column);

    private static OptionalMatch? Optional(BooleanBinaryExpression group)
    {
        return Match(Plain(group.FirstExpression), Plain(group.SecondExpression)) ??
            Match(Plain(group.SecondExpression), Plain(group.FirstExpression));

        static OptionalMatch? Match(BooleanExpression nullable, BooleanExpression filter)
        {
            if (nullable is not BooleanIsNullExpression { IsNot: false, Expression: VariableReference { Collation: null } tested } ||
                filter is not BooleanComparisonExpression { ComparisonType: BooleanComparisonType.Equals } pair)
                return null;
            var (used, col) = pair.FirstExpression is VariableReference first ? (first, Column(pair.SecondExpression)) :
                (pair.SecondExpression as VariableReference, Column(pair.FirstExpression));
            return used is { Collation: null } && used.Name == tested.Name && col is not null ? new(tested, pair, col) : null;
        }
    }

    private bool CanBranch(SelectStatement owner, QuerySpecification query)
    {
        if (!topLevel.Contains(owner) || !ReferenceEquals(owner.QueryExpression, query) ||
            owner.WithCtesAndXmlNamespaces is not null || owner.Into is not null ||
            query.GroupByClause is not null || query.HavingClause is not null || query.WindowClause is not null ||
            query.SelectElements.Any(element => element is SelectSetVariable) || SingleFrom(query) is null)
            return false;
        var subqueries = new ContainsSubquery();
        owner.Accept(subqueries);
        return !subqueries.Found;
    }

    private sealed class ContainsSubquery : TSqlFragmentVisitor
    {
        public bool Found { get; private set; }
        public override void ExplicitVisit(ScalarSubquery node) => Found = true;
        public override void ExplicitVisit(NextValueForExpression node) => Found = true;
    }

    private string MakeBranch(SelectStatement owner, WhereClause where, Branch branch, BooleanBinaryExpression group, OptionalMatch match)
    {
        var original = Text(owner);
        var nullBranch = branch.RemoveFrom is { } and && branch.Keep is { } keep
            ? RewriteEngine.Replace(original, and.StartOffset - owner.StartOffset, and.FragmentLength, Text(keep))
            : RewriteEngine.Replace(original, where.StartOffset - owner.StartOffset, where.FragmentLength, "");
        var valueBranch = RewriteEngine.Replace(original, group.StartOffset - owner.StartOffset, group.FragmentLength, Text(match.Filter));
        return $"IF {Text(match.Variable)} IS NULL\nBEGIN\n{Terminate(nullBranch)}\nEND\nELSE\nBEGIN\n{Terminate(valueBranch)}\nEND";
    }

    private static string Terminate(string sql) => sql.TrimEnd().EndsWith(';') ? sql : sql + ";";
}
