using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class SearchPredicateRule(bool inspectNullHandling = true, bool inspectCalculations = true,
    bool inspectOptional = true) : AnalysisRule
{
    internal const string NullOptional = "nullOptionalPredicate";
    internal const string SentinelOptional = "sentinelOptionalPredicate";
    private WhereClause? selectWhere;

    public override void ExplicitVisit(QuerySpecification node)
    {
        var enclosingWhere = selectWhere;
        selectWhere = node.WhereClause;
        base.ExplicitVisit(node);
        selectWhere = enclosingWhere;
    }

    public override void ExplicitVisit(WhereClause node)
    {
        if (ReferenceEquals(selectWhere, node) && node.SearchCondition is { } search)
            InspectCondition(search, inspectOptional);
        base.ExplicitVisit(node);
    }

    public override void ExplicitVisit(QualifiedJoin node)
    {
        if ((inspectNullHandling || inspectCalculations) && node.SearchCondition is { } search)
            InspectCondition(search, allowOptional: false);
        base.ExplicitVisit(node);
    }

    private void InspectCondition(BooleanExpression condition, bool allowOptional, bool startsOrGroup = true)
    {
        // Only Boolean search branches are examined here. The regular AST traversal finds nested SELECTs separately.
        switch (condition)
        {
            case BooleanParenthesisExpression group:
                InspectCondition(group.Expression, allowOptional);
                break;
            case BooleanNotExpression negated:
                InspectCondition(negated.Expression, allowOptional: false);
                break;
            case BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.Or } either:
                if (allowOptional && startsOrGroup) InspectOptionalGroup(either);
                InspectCondition(either.FirstExpression, allowOptional, startsOrGroup: false);
                InspectCondition(either.SecondExpression, allowOptional, startsOrGroup: false);
                break;
            case BooleanBinaryExpression both:
                InspectCondition(both.FirstExpression, allowOptional);
                InspectCondition(both.SecondExpression, allowOptional);
                break;
            case BooleanComparisonExpression comparison when inspectNullHandling || inspectCalculations:
                InspectOperand(comparison.FirstExpression);
                InspectOperand(comparison.SecondExpression);
                break;
        }
    }

    private void InspectOperand(ScalarExpression operand)
    {
        var expression = UnwrapTerm(operand);
        if (InspectTerms(expression) && inspectCalculations && expression is BinaryExpression binary && IsCalculation(binary))
            Report(binary, "SQL010", "info", "검색 조건의 컬럼 연산식 검토",
                "검색 비교의 피연산자에 컬럼이 포함된 연산식이 있습니다. 실행 성능은 미측정입니다.",
                "자료형과 연산 의미, 계산 열 인덱스와 실제 실행계획을 확인하세요. 더하기 기호는 문자열 연결에도 쓰입니다.",
                "NULL·정밀도·정수 나눗셈·오버플로·0으로 나누기 경계에서 결과와 실행계획을 비교하세요.");
    }

    private bool InspectTerms(ScalarExpression term)
    {
        var expression = UnwrapTerm(term);
        if (expression is BinaryExpression binary && IsCalculation(binary))
            return InspectTerms(binary.FirstExpression) | InspectTerms(binary.SecondExpression);
        if (NullHandlingFunction(expression) is not { } name) return IsDirectColumn(expression);
        if (inspectNullHandling)
            Report(expression, "SQL009", "info", "검색 조건의 컬럼 NULL 처리 검토",
                $"검색 조건에서 컬럼에 {name} NULL 처리 함수가 적용돼 있습니다. 실행 성능은 미측정입니다.",
                "NULL 대체 의도와 실제 자료형, 인덱스 및 계산 열을 확인하세요.",
                "NULL과 대체값에 대한 결과 및 실제 계획의 Predicate·Seek Predicate와 논리적 읽기를 비교하세요.");
        return true;
    }

    private static string? NullHandlingFunction(ScalarExpression expression)
    {
        if (expression is FunctionCall { CallTarget: null, OverClause: null, WithinGroupClause: null,
                FunctionName: { QuoteType: QuoteType.NotQuoted, Value: var name }, Parameters.Count: 2 } call &&
            name.Equals("ISNULL", StringComparison.OrdinalIgnoreCase) && IsDirectColumn(call.Parameters[0]))
            return "ISNULL";
        if (expression is CoalesceExpression coalesce && coalesce.Expressions.Count >= 2 &&
            IsDirectColumn(coalesce.Expressions[0]) && coalesce.Expressions.Skip(1).All(IsSimpleReplacement))
            return "COALESCE";
        return null;
    }

    private static bool IsSimpleReplacement(ScalarExpression expression) => Unwrap(expression) switch
    {
        Literal { Collation: null } or VariableReference { Collation: null } => true,
        UnaryExpression { UnaryExpressionType: UnaryExpressionType.Positive or UnaryExpressionType.Negative } signed =>
            Unwrap(signed.Expression) is IntegerLiteral or NumericLiteral or RealLiteral or MoneyLiteral,
        _ => false,
    };

    private void InspectOptionalGroup(BooleanBinaryExpression either)
    {
        var left = Unwrap(either.FirstExpression);
        var right = Unwrap(either.SecondExpression);
        var pattern = MatchOptional(left, right) ?? MatchOptional(right, left);
        if (pattern is null) return;
        var description = pattern == NullOptional ? "NULL 기반 선택적 검색 조건이 발견됐습니다."
            : "센티널 기반 선택적 검색 조건이 발견됐습니다.";
        Report(either, "SQL011", "info", "선택적 파라미터 검색 조건 검토",
            description + " 같은 변수의 값에 따라 이 필터의 적용 범위가 달라집니다. 실행 성능은 미측정입니다.",
            "두 변수 상태의 조회 범위와 데이터 선택도를 확인하세요.",
            "같은 환경에서 변수 상태별 반환 결과와 CPU·경과시간·논리적 읽기를 비교하세요.", patternKind: pattern);
    }

    private static string? MatchOptional(BooleanExpression test, BooleanExpression filter)
    {
        if (EqualityVariable(filter, IsDirectColumn) is not { } filtered) return null;
        if (test is BooleanIsNullExpression { IsNot: false } nullTest &&
            Unwrap(nullTest.Expression) is VariableReference { Collation: null } checkedVariable &&
            string.Equals(checkedVariable.Name, filtered.Name, StringComparison.Ordinal))
            return NullOptional;
        return string.Equals(EqualityVariable(test, IsSentinel)?.Name, filtered.Name, StringComparison.Ordinal)
            ? SentinelOptional : null;
    }

    private static VariableReference? EqualityVariable(BooleanExpression expression, Func<ScalarExpression, bool> other)
    {
        if (expression is not BooleanComparisonExpression { ComparisonType: BooleanComparisonType.Equals } comparison)
            return null;
        var left = Unwrap(comparison.FirstExpression);
        var right = Unwrap(comparison.SecondExpression);
        if (left is VariableReference { Collation: null } variable && other(right)) return variable;
        return right is VariableReference { Collation: null } reversed && other(left) ? reversed : null;
    }

    private static bool IsSentinel(ScalarExpression value) =>
        value is IntegerLiteral { Value: "0", Collation: null } or StringLiteral { Value.Length: 0, Collation: null };

    private static bool IsCalculation(BinaryExpression expression) => expression.BinaryExpressionType is
        BinaryExpressionType.Add or BinaryExpressionType.Subtract or BinaryExpressionType.Multiply
        or BinaryExpressionType.Divide or BinaryExpressionType.Modulo;

    private static bool IsDirectColumn(ScalarExpression expression) =>
        Unwrap(expression) is ColumnReferenceExpression { ColumnType: ColumnType.Regular, Collation: null,
            MultiPartIdentifier.Identifiers.Count: > 0 };

    private static BooleanExpression Unwrap(BooleanExpression expression)
    {
        while (expression is BooleanParenthesisExpression group) expression = group.Expression;
        return expression;
    }

    private static ScalarExpression Unwrap(ScalarExpression expression)
    {
        while (expression is ParenthesisExpression { Collation: null } group) expression = group.Expression;
        return expression;
    }

    private static ScalarExpression UnwrapTerm(ScalarExpression expression)
    {
        expression = Unwrap(expression);
        while (expression is UnaryExpression { UnaryExpressionType: UnaryExpressionType.Positive or UnaryExpressionType.Negative } signed)
            expression = Unwrap(signed.Expression);
        return expression;
    }
}
