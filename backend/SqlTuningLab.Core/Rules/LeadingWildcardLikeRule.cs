using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rules;

internal sealed class LeadingWildcardLikeRule : AnalysisRule
{
    public override void ExplicitVisit(LikePredicate node)
    {
        if (UnwrapLiteral(node.SecondExpression) is { } pattern && StartsWithWildcard(pattern.Value, node.EscapeExpression))
        {
            Report(pattern, "SQL003", "warning", "LIKE 선행 와일드카드 사용",
                "검색 패턴이 와일드카드로 시작해 일반적인 B-tree 인덱스의 탐색 효율이 낮아질 가능성이 있습니다.",
                "검색 의미를 유지할 수 있는 접두어 검색이나 적절한 검색 방식을 검토하세요.",
                "데이터 형식과 데이터 정렬을 고려해 실행계획, 인덱스 구성, 논리적 읽기 수 및 실제 반환 결과를 비교하세요.");
        }

        base.ExplicitVisit(node);
    }

    private static StringLiteral? UnwrapLiteral(ScalarExpression expression)
    {
        while (expression is ParenthesisExpression parentheses)
            expression = parentheses.Expression;

        return expression as StringLiteral;
    }

    private static bool StartsWithWildcard(string pattern, ScalarExpression? escapeExpression)
    {
        char? escape = null;
        if (escapeExpression is not null)
        {
            if (UnwrapLiteral(escapeExpression) is not { Value.Length: 1 } literal)
                return false;
            escape = literal.Value[0];
        }

        if (pattern.Length == 0 || pattern[0] == escape)
            return false;

        var leadingWildcard = pattern[0] is '%' or '_' ||
            (pattern[0] == '[' && StartsWithCharacterClass(pattern, escape));
        return leadingWildcard && (escape is null || !HasDanglingEscape(pattern, escape.Value));
    }

    private static bool HasDanglingEscape(string pattern, char escape)
    {
        var startOfSuffix = pattern.Length;
        while (startOfSuffix > 0 && pattern[startOfSuffix - 1] == escape)
            startOfSuffix--;

        // Pairs are escaped literals. An unpaired escape at the end cannot match.
        return (pattern.Length - startOfSuffix) % 2 != 0;
    }

    private static bool StartsWithCharacterClass(string pattern, char? escape)
    {
        var negated = pattern.Length > 1 && pattern[1] == '^' && escape != '^';
        char? firstMember = null;
        var hasDifferentMember = false;
        for (var i = negated ? 2 : 1; i < pattern.Length; i++)
        {
            if (pattern[i] == escape)
            {
                if (++i == pattern.Length)
                    return false;
            }
            else if (pattern[i] == ']' && firstMember is not null)
            {
                // A class containing only one value gives a fixed prefix, even if repeated.
                return negated || hasDifferentMember;
            }

            firstMember ??= pattern[i];
            hasDifferentMember |= pattern[i] != firstMember;
        }

        return false;
    }
}
