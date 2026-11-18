using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class SelectDistinctRule : AnalysisRule
{
    public override void ExplicitVisit(QuerySpecification node)
    {
        if (node.UniqueRowFilter == UniqueRowFilter.Distinct)
        {
            // The AST establishes SELECT DISTINCT; use its header tokens to locate the keyword.
            for (var i = node.FirstTokenIndex; i < node.SelectElements[0].FirstTokenIndex; i++)
            {
                var token = node.ScriptTokenStream[i];
                if (token.TokenType != TSqlTokenType.Distinct)
                    continue;

                Report(token.Line, token.Column, token, "SQL006", "info", "SELECT DISTINCT 사용 검토",
                    "중복 제거가 필요한지 데이터 특성, JOIN 관계와 실행계획을 확인하세요. DISTINCT를 제거하면 결과가 달라질 수 있습니다.",
                    "중복 제거가 실제 요구사항인지 확인하고, JOIN으로 예상하지 못한 중복이 발생한다면 JOIN 관계나 데이터 모델을 검토하세요.",
                    "중복 발생 여부와 실제 반환 결과를 비교하고 실제 실행계획에서 중복 제거 연산의 비용을 확인하세요.");
                break;
            }
        }

        base.ExplicitVisit(node);
    }
}
