using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class ConditionConversionRule(bool inspectJoins = true, bool groupRepeated = true) : AnalysisRule
{
    private QueryBlock? block;
    private Condition condition;
    private PrimaryExpression? collatedOperand;
    private int nextBlock;
    private int nextCondition;

    private readonly record struct Condition(int Id, bool IsJoin);
    private sealed record QueryBlock(int Number)
    {
        public Dictionary<ConversionKey, Repetition> Groups { get; } = [];
    }
    private sealed class Repetition(PrimaryExpression first)
    {
        public PrimaryExpression First { get; set; } = first;
        public int Count { get; set; } = 1;
    }
    private readonly record struct Conversion(string Function, DataTypeReference Type, ScalarExpression Input, ScalarExpression? Style);
    private readonly record struct ConversionKey(string Function, string Column, SqlDataTypeOption Type, string Parameters,
        string Style, string? Collation, int ConditionId);

    public override void ExplicitVisit(QuerySpecification node)
    {
        var outerBlock = block;
        var outerCondition = condition;
        block = groupRepeated ? new(++nextBlock) : null;
        condition = default;
        base.ExplicitVisit(node);
        if (block is { } current)
        {
            foreach (var (key, group) in current.Groups)
            {
                if (group.Count >= 2)
                    Report(group.First, "SQL008", "warning", "조건식에서 반복되는 컬럼 형변환 검토",
                        $"쿼리 블록 {current.Number}의 조건식에서 동일한 {key.Function} 컬럼 형변환이 {group.Count}회 나타납니다. 실행 성능은 미측정입니다.",
                        "컬럼 자료형과 입력 형식, 조건식에서 각 변환이 필요한 이유를 확인하세요.",
                        "변환 실패·NULL·경계값의 반환 결과와 실제 실행계획 및 CPU·경과시간·논리적 읽기를 비교하세요.");
            }
        }
        block = outerBlock;
        condition = outerCondition;
    }

    public override void ExplicitVisit(ScalarSubquery node)
    {
        var outerCondition = condition;
        condition = default;
        base.ExplicitVisit(node);
        condition = outerCondition;
    }

    public override void ExplicitVisit(QualifiedJoin node)
    {
        // Nested joins visit their own ON, leaving the current join's scope for its predicate.
        node.FirstTableReference?.Accept(this);
        node.SecondTableReference?.Accept(this);
        VisitCondition(node.SearchCondition, isJoin: true);
    }

    public override void ExplicitVisit(WhereClause node) => VisitCondition(node.SearchCondition, isJoin: false);

    private void VisitCondition(BooleanExpression? expression, bool isJoin)
    {
        var outerCondition = condition;
        condition = new(++nextCondition, isJoin);
        expression?.Accept(this);
        condition = outerCondition;
    }

    public override void ExplicitVisit(BooleanComparisonExpression node)
    {
        if (inspectJoins && condition.IsJoin)
        {
            ReportJoinOperand(node.FirstExpression);
            ReportJoinOperand(node.SecondExpression);
        }
        base.ExplicitVisit(node);
    }

    public override void Visit(CastCall node) => Count(node);
    public override void Visit(ConvertCall node) => Count(node);
    public override void Visit(TryCastCall node) => Count(node);
    public override void Visit(TryConvertCall node) => Count(node);

    public override void ExplicitVisit(ParenthesisExpression node)
    {
        // ScriptDom may attach COLLATE to the wrapper instead of the conversion.
        var outerOperand = collatedOperand;
        if (node.Collation is not null && Unwrap(node.Expression) is PrimaryExpression operand)
            collatedOperand = operand;
        base.ExplicitVisit(node);
        collatedOperand = outerOperand;
    }

    private void ReportJoinOperand(ScalarExpression operand)
    {
        if (Unwrap(operand) is not PrimaryExpression expression ||
            GetConversion(expression) is not { } conversion || DirectColumn(conversion.Input) is null) return;
        Report(expression, "SQL007", "warning", "JOIN 조건에서 컬럼에 적용된 명시적 형변환 검토",
            $"JOIN ON 비교의 컬럼 참조에 {conversion.Function} 명시적 형변환이 적용돼 있습니다. 실행 성능은 미측정입니다.",
            "양쪽 컬럼의 실제 자료형, Collation과 인덱스 구성 및 명시적 변환의 목적을 확인하세요.",
            "JOIN 결과와 NULL·변환 실패 동작을 대조하고 Predicate·Seek Predicate 및 CPU·경과시간·IO를 확인하세요.");
    }

    private void Count(PrimaryExpression expression)
    {
        if (block is null || condition.Id == 0 || ReferenceEquals(expression, collatedOperand) ||
            GetConversion(expression) is not { Type: SqlDataTypeReference type } conversion ||
            DirectColumn(conversion.Input) is not { } column || StyleIdentity(conversion.Style) is not { } style) return;

        var parameters = new List<string>(type.Parameters.Count);
        foreach (var parameter in type.Parameters)
        {
            if (parameter.Collation is not null) return;
            switch (parameter)
            {
                case IntegerLiteral number: parameters.Add(number.Value); break;
                case MaxLiteral: parameters.Add("MAX"); break;
                default: return;
            }
        }

        // An unqualified name can bind differently in WHERE and individual JOIN predicates.
        var key = new ConversionKey(conversion.Function, string.Concat(column.Select(part => Encode(part.Value))),
            type.SqlDataTypeOption, string.Join(",", parameters), style, expression.Collation?.Value,
            column.Count == 1 ? condition.Id : 0);
        if (!block.Groups.TryGetValue(key, out var repeat))
        {
            block.Groups.Add(key, new(expression));
            return;
        }
        repeat.Count++;
        if (expression.StartOffset < repeat.First.StartOffset)
            repeat.First = expression;
    }

    private static Conversion? GetConversion(PrimaryExpression expression) => expression switch
    {
        CastCall cast => new("CAST", cast.DataType, cast.Parameter, null),
        ConvertCall cast => new("CONVERT", cast.DataType, cast.Parameter, cast.Style),
        TryCastCall cast => new("TRY_CAST", cast.DataType, cast.Parameter, null),
        TryConvertCall cast => new("TRY_CONVERT", cast.DataType, cast.Parameter, cast.Style),
        _ => null,
    };

    private static ScalarExpression Unwrap(ScalarExpression expression)
    {
        while (expression is ParenthesisExpression { Collation: null } wrapper)
            expression = wrapper.Expression;
        return expression;
    }

    private static IList<Identifier>? DirectColumn(ScalarExpression expression) =>
        Unwrap(expression) is ColumnReferenceExpression { ColumnType: ColumnType.Regular, Collation: null,
            MultiPartIdentifier.Identifiers: { Count: > 0 } parts } &&
        parts.All(part => !string.IsNullOrEmpty(part.Value)) ? parts : null;

    private static string Encode(string value) => $"{value.Length}:{value}";

    private static string? StyleIdentity(ScalarExpression? style) => style is null ? "omitted" : Unwrap(style) switch
    {
        IntegerLiteral { Collation: null } number => "int:" + number.Value,
        StringLiteral { Collation: null } text => $"string:{text.IsNational}:{text.IsLargeObject}:" + text.Value,
        NullLiteral { Collation: null } => "null",
        _ => null,
    };
}
