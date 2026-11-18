using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class MultipleOrRule : AnalysisRule
{
    public override void ExplicitVisit(WhereClause node)
    {
        node.SearchCondition?.Accept(new ConditionVisitor(ReportGroup));
        base.ExplicitVisit(node);
    }

    private void ReportGroup(BooleanBinaryExpression group, IReadOnlyList<BooleanExpression> operands)
    {
        var suggestion = IsSameColumnEquality(operands)
            ? "같은 컬럼의 동등 비교를 IN 조건으로 표현할 수 있는지 검토하고 NULL, 데이터 형식 및 결과 동등성을 확인하세요."
            : "각 조건이 필요한지 검토하고 논리적 그룹과 반환 결과가 유지되는지 확인하세요.";

        Report(group, "SQL005", "info", "다수 OR 조건 사용",
            "동일한 조건 그룹에 OR로 연결된 피연산자가 3개 이상 있어 조건 구조와 실행계획을 검토할 필요가 있습니다.",
            suggestion,
            "실행계획, 인덱스 구성, 논리적 읽기 수와 변경 전후 반환 결과의 동등성을 확인하세요.", SqlCandidates.InList(operands));
    }

    private static bool IsSameColumnEquality(IReadOnlyList<BooleanExpression> operands)
    {
        var column = SqlCandidates.SimpleEquality(operands[0])?.Column.MultiPartIdentifier;
        return column is not null && operands.Skip(1).All(operand =>
            SqlCandidates.SimpleEquality(operand)?.Column.MultiPartIdentifier is { } other &&
            column.Identifiers.Select(part => part.Value)
                .SequenceEqual(other.Identifiers.Select(part => part.Value), StringComparer.Ordinal));
    }

    private sealed class ConditionVisitor(Action<BooleanBinaryExpression, IReadOnlyList<BooleanExpression>> report) : TSqlFragmentVisitor
    {
        // The outer visitor analyzes the subquery's own WHERE.
        public override void ExplicitVisit(ScalarSubquery node) { }

        public override void ExplicitVisit(BooleanBinaryExpression node)
        {
            if (node.BinaryExpressionType != BooleanBinaryExpressionType.Or)
            {
                base.ExplicitVisit(node);
                return;
            }

            var operands = new List<BooleanExpression>();
            var pending = new Stack<BooleanExpression>();
            pending.Push(node);
            while (pending.TryPop(out var expression))
            {
                if (expression is BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.Or } or)
                {
                    pending.Push(or.SecondExpression);
                    pending.Push(or.FirstExpression);
                }
                else
                {
                    operands.Add(expression);
                }
            }

            if (operands.Count >= 3)
                report(node, operands);

            // Parenthesized expressions and AND operands can contain independent groups.
            foreach (var operand in operands)
                operand.Accept(this);
        }
    }
}
