using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class ColumnFunctionRule : AnalysisRule
{
    public override void ExplicitVisit(WhereClause node)
    {
        node.SearchCondition?.Accept(new ConditionVisitor(ReportFunction));
        base.ExplicitVisit(node);
    }

    private void ReportFunction(TSqlFragment node, string? candidateSql) => Report(node, "SQL002", "warning",
        "WHERE 조건의 컬럼 함수 사용",
        "컬럼 참조에 적용된 함수 또는 형변환이 일반적인 인덱스 탐색에 불리할 가능성이 있습니다.",
        "NULL, 데이터 형식, 시간 정밀도와 경계값을 고려해 같은 결과를 유지하는 범위 조건이나 다른 조건식을 검토하세요.",
        "계산 열 인덱스와 옵티마이저의 변환 가능성을 고려해 실제 실행계획, 인덱스 구성, 논리적 읽기 수 및 반환 결과를 비교하세요.", candidateSql);

    private sealed class ConditionVisitor(Action<TSqlFragment, string?> report) : TSqlFragmentVisitor
    {
        // The outer rule visits the subquery's WHERE independently.
        public override void ExplicitVisit(ScalarSubquery node) { }

        public override void ExplicitVisit(BooleanComparisonExpression node)
        {
            if (SqlCandidates.YearRange(node) is { } candidate)
            {
                // This shape has one tracked function and no other function-bearing operands.
                report(candidate.Function, candidate.Sql);
                return;
            }

            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(FunctionCall node)
        {
            if (node.CallTarget is null && node.Parameters.Count == 1 &&
                (node.FunctionName.Value.Equals("YEAR", StringComparison.OrdinalIgnoreCase) ||
                 node.FunctionName.Value.Equals("MONTH", StringComparison.OrdinalIgnoreCase)))
                CheckArgument(node, node.Parameters[0]);

            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(CastCall node)
        {
            CheckArgument(node, node.Parameter);
            base.ExplicitVisit(node);
        }

        public override void ExplicitVisit(ConvertCall node)
        {
            CheckArgument(node, node.Parameter);
            base.ExplicitVisit(node);
        }

        private void CheckArgument(TSqlFragment call, ScalarExpression argument)
        {
            var visitor = new ColumnReferenceVisitor();
            argument.Accept(visitor);
            if (visitor.Found)
                report(call, null);
        }
    }

    private sealed class ColumnReferenceVisitor : TSqlFragmentVisitor
    {
        public bool Found { get; private set; }

        public override void ExplicitVisit(ScalarSubquery node) { }

        public override void ExplicitVisit(ColumnReferenceExpression node)
        {
            // ScriptDom identifies the syntactic reference. Binding requires schema metadata.
            Found |= node.ColumnType == ColumnType.Regular && node.MultiPartIdentifier is not null;
        }
    }
}
