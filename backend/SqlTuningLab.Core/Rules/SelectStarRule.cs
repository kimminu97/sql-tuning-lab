using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class SelectStarRule : AnalysisRule
{
    private readonly HashSet<QuerySpecification> _existenceOnlyQueries = [];

    public override void ExplicitVisit(ExistsPredicate node)
    {
        MarkExistenceOnlyQueries(node.Subquery.QueryExpression);
        base.ExplicitVisit(node);
    }

    private void MarkExistenceOnlyQueries(QueryExpression query)
    {
        switch (query)
        {
            case QuerySpecification specification:
                _existenceOnlyQueries.Add(specification);
                break;
            case QueryParenthesisExpression parentheses:
                MarkExistenceOnlyQueries(parentheses.QueryExpression);
                break;
            case BinaryQueryExpression { BinaryQueryExpressionType: BinaryQueryExpressionType.Union } union:
                // EXCEPT and INTERSECT compare projected rows, even inside EXISTS.
                MarkExistenceOnlyQueries(union.FirstQueryExpression);
                MarkExistenceOnlyQueries(union.SecondQueryExpression);
                break;
        }
    }

    public override void ExplicitVisit(QuerySpecification node)
    {
        // OUTPUT uses SelectStarExpression too. Restrict this rule to SELECT projections.
        if (!_existenceOnlyQueries.Contains(node))
        {
            foreach (var star in node.SelectElements.OfType<SelectStarExpression>())
            {
                Report(star, "SQL001", "info", "SELECT * 사용",
                    "필요한 컬럼보다 많은 컬럼을 조회할 가능성이 있습니다.",
                    "실제로 필요한 컬럼만 명시할 수 있는지 검토하세요.",
                    "실행계획, 실제 읽기량, 반환 컬럼 및 결과 정확성을 비교하여 검증하세요.");
            }
        }

        base.ExplicitVisit(node);
    }
}
