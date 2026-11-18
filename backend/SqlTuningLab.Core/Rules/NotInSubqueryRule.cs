using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class NotInSubqueryRule : AnalysisRule
{
    public override void ExplicitVisit(InPredicate node)
    {
        if (node.NotDefined && node.Subquery is not null)
        {
            Report(node, "SQL004", "warning", "NOT IN 서브쿼리 사용 검토",
                "서브쿼리 결과 또는 비교 값에 NULL이 있으면 조건이 UNKNOWN이 되어 WHERE에서 행이 제외될 수 있습니다.",
                "양쪽의 NULL 허용 여부와 실제 데이터를 확인하고, 같은 반환 결과를 유지할 수 있는 경우 NOT EXISTS 등의 대안을 검토하세요.",
                "NULL이 포함된 사례에서 원본과 대안의 반환 결과를 비교하고 실제 실행계획과 논리적 읽기 수를 확인하세요.");
        }

        base.ExplicitVisit(node);
    }
}
