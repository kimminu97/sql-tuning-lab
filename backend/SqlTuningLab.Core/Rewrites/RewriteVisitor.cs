using System.Globalization;
using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Rewrites;

internal sealed partial class RewriteVisitor : TSqlFragmentVisitor
{
    private readonly string sql;
    private readonly HashSet<(int Start, int End)> leaves;
    private readonly HashSet<TSqlStatement> topLevel;
    private readonly (string Pattern, int Start, int Length)? requested;
    private QuerySpecification? query;
    private TSqlStatement? statement;

    public Dictionary<(string Rule, int Offset), List<RewritePlan>> Options { get; } = [];
    public Dictionary<(string Rule, int Offset), string> Holds { get; } = [];
    public RewritePlan? Selected { get; private set; }
    public bool QuotedSetting { get; }

    public RewriteVisitor(string sql, TSqlFragment fragment, IReadOnlyList<SqlStatementSpan> spans,
        (string Pattern, int Start, int Length)? requested = null)
    {
        this.sql = sql;
        this.requested = requested;
        leaves = spans.Select(span => (span.StartOffset, span.EndOffset)).ToHashSet();
        topLevel = fragment is TSqlScript script ? script.Batches.SelectMany(batch => batch.Statements)
            .ToHashSet<TSqlStatement>(ReferenceEqualityComparer.Instance) : [];
        // The standalone preview parser starts with QUOTED_IDENTIFIER ON.
        // An explicit QUOTED_IDENTIFIER directive in this script makes that assumption unsafe.
        var settings = new QuoteSettings();
        if (fragment.ScriptTokenStream?.Any(token => string.Equals(token.Text, "QUOTED_IDENTIFIER", StringComparison.OrdinalIgnoreCase)) == true)
            fragment.Accept(settings);
        QuotedSetting = settings.Found;
    }

    private sealed class QuoteSettings : TSqlFragmentVisitor
    {
        public bool Found { get; private set; }
        public override void ExplicitVisit(PredicateSetStatement node) =>
            Found |= (node.Options & SetOptions.QuotedIdentifier) != 0;
    }

    private void VisitOwner(TSqlStatement node, Action visit)
    {
        var previous = statement;
        statement = node;
        visit();
        statement = previous;
    }

    public override void ExplicitVisit(SelectStatement node) => VisitOwner(node, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(InsertStatement node) => VisitOwner(node, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(UpdateStatement node) => VisitOwner(node, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(DeleteStatement node) => VisitOwner(node, () => base.ExplicitVisit(node));
    public override void ExplicitVisit(MergeStatement node) => VisitOwner(node, () => base.ExplicitVisit(node));

    public override void ExplicitVisit(QuerySpecification node)
    {
        var previous = query;
        query = node;
        base.ExplicitVisit(node);
        query = previous;
    }

    public override void ExplicitVisit(WhereClause node)
    {
        if (!QuotedSetting && Selected is null && statement is { } owner &&
            leaves.Contains((owner.StartOffset, End(owner))) && node.SearchCondition is { } condition &&
            (requested is not { } filter || filter.Start >= owner.StartOffset && filter.Start + filter.Length <= End(owner)))
            Inspect(owner, ReferenceEquals(query?.WhereClause, node) ? query : null, node, condition);
        if (Selected is null) base.ExplicitVisit(node);
    }

    private sealed record Branch(BooleanExpression Expression, bool Conjunctive = true,
        bool Negated = false, bool StartsOr = true, BooleanBinaryExpression? RemoveFrom = null, BooleanExpression? Keep = null);

    private void Inspect(TSqlStatement owner, QuerySpecification? select, WhereClause where, BooleanExpression condition)
    {
        var scope = (TSqlFragment?)select ?? where;
        var pending = new Stack<Branch>();
        var optional = new List<(Branch Branch, BooleanBinaryExpression Group, OptionalMatch Match)>();
        pending.Push(new(condition));
        while (pending.TryPop(out var frame))
        {
            switch (frame.Expression)
            {
                case BooleanParenthesisExpression wrapped:
                    pending.Push(frame with { Expression = wrapped.Expression, StartsOr = true });
                    break;
                case BooleanNotExpression not:
                    pending.Push(new(not.Expression, false, true));
                    break;
                case BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.And } and:
                    if (frame.Conjunctive && select is not null)
                        MonthRange(owner, select, and);
                    pending.Push(new(and.SecondExpression, frame.Conjunctive, frame.Negated, true, and, and.FirstExpression));
                    pending.Push(new(and.FirstExpression, frame.Conjunctive, frame.Negated, true, and, and.SecondExpression));
                    break;
                case BooleanBinaryExpression or:
                    if (frame.StartsOr)
                    {
                        var operands = OrOperands(or);
                        if (operands.Count >= 3 && SqlCandidates.InList(operands) is { } list)
                            Offer(or, new RewritePlan("SQL005", "or-in", owner, scope, or, () => list,
                                [Binding, Comparison], ["같은 컬럼·리터럴이라도 IN 목록의 자료형과 Collation을 확인해야 합니다."])
                            {
                                Operands = [SqlCandidates.SimpleEquality(operands[0])!.Value.Column],
                                Values = operands.Select(item => SqlCandidates.SimpleEquality(item)!.Value.Value).ToArray()
                            });
                        if (select is not null && Optional(or) is { } match)
                            optional.Add((frame, or, match));
                    }
                    pending.Push(new(or.SecondExpression, false, frame.Negated, false));
                    pending.Push(new(or.FirstExpression, false, frame.Negated, false));
                    break;
                case BooleanComparisonExpression comparison:
                    if (SqlCandidates.YearRange(comparison) is { } year)
                        Offer(year.Function, new RewritePlan("SQL002", "year-range", owner, scope, comparison, () => year.Sql,
                            [Binding, new("RequiresColumnType", "컬럼이 date, datetime 또는 datetime2이며 두 yyyyMMdd 경계를 표현할 수 있는지 확인하세요.")],
                            DateRisks)
                        {
                            Operands = [(ColumnReferenceExpression)year.Function.Parameters[0]],
                            DateStart = new(year.Year, 1, 1), DateEnd = new(year.Year + 1, 1, 1)
                        });
                    if (select is not null)
                    {
                        DailyRange(owner, select, comparison);
                        if (!frame.Negated && owner is SelectStatement) NullReplacement(owner, select, comparison);
                    }
                    break;
                case InPredicate { NotDefined: true, Subquery: not null } notIn when select is not null && frame.Conjunctive:
                    AntiJoin(owner, select, notIn);
                    break;
            }
        }
        foreach (var (branch, group, match) in optional)
        {
            if (optional.Count != 1 || !branch.Conjunctive || owner is not SelectStatement root || select is null ||
                !CanBranch(root, select))
            {
                Hold("SQL011", group, "control-context");
                continue;
            }
            Offer(group, new RewritePlan("SQL011", "optional-null", owner, select, owner,
                () => MakeBranch(root, where, branch, group, match),
                [Binding, Comparison, new("RequiresExecutionContext", "같은 파라미터·세션 설정에서 결과 집합과 스키마, 후속 @@ROWCOUNT·@@ERROR 사용을 확인하세요.")],
                ["두 SELECT를 함께 유지보수해야 합니다. 컴파일 및 오류 시점과 계획 캐시는 달라질 수 있습니다.",
                 "SQL Server 2025의 OPPO 적격성과 실제 적용 여부를 기존 실행계획으로 확인하세요."]) { Operands = [match.Column] });
        }
    }

    private static List<BooleanExpression> OrOperands(BooleanBinaryExpression root)
    {
        var result = new List<BooleanExpression>();
        var pending = new Stack<BooleanExpression>();
        pending.Push(root);
        while (pending.TryPop(out var expression))
            if (expression is BooleanBinaryExpression { BinaryExpressionType: BooleanBinaryExpressionType.Or } next)
            {
                pending.Push(next.SecondExpression);
                pending.Push(next.FirstExpression);
            }
            else result.Add(expression);
        return result;
    }

    private bool Offer(TSqlFragment diagnostic, RewritePlan plan)
    {
        var edit = plan.Edit;
        if (requested is { } filter &&
            (plan.Pattern != filter.Pattern || edit.StartOffset != filter.Start || edit.FragmentLength != filter.Length))
            return false;
        if (edit.FragmentLength <= 0 || edit.StartOffset < plan.Statement.StartOffset || End(edit) > End(plan.Statement))
        {
            Hold(plan.Rule, diagnostic, "invalid-range");
            return false;
        }
        var tokens = edit.ScriptTokenStream;
        for (var i = edit.FirstTokenIndex; i <= edit.LastTokenIndex; i++)
            if (tokens[i].TokenType is TSqlTokenType.SingleLineComment or TSqlTokenType.MultilineComment)
            {
                Hold(plan.Rule, diagnostic, "embedded-comment");
                return false;
            }
        if (requested is not null)
        {
            Selected = plan;
            return true;
        }
        var key = (plan.Rule, diagnostic.StartOffset);
        if (!Options.TryGetValue(key, out var options)) Options.Add(key, options = []);
        options.Add(plan);
        return true;
    }

    private void Hold(string rule, TSqlFragment diagnostic, string reason) => Holds.TryAdd((rule, diagnostic.StartOffset), reason);
    private static int End(TSqlFragment fragment) => fragment.StartOffset + fragment.FragmentLength;
    private string Text(TSqlFragment fragment) => RewriteEngine.Slice(sql, fragment);
    private static BooleanExpression Plain(BooleanExpression node)
    {
        while (node is BooleanParenthesisExpression group) node = group.Expression;
        return node;
    }

    private static ColumnReferenceExpression? Column(ScalarExpression node) =>
        node is ColumnReferenceExpression { ColumnType: ColumnType.Regular, Collation: null,
            MultiPartIdentifier.Identifiers: { Count: >= 1 and <= 4 } parts } column &&
            parts.All(part => !string.IsNullOrEmpty(part.Value)) ? column : null;

    private static bool SimpleInteger(ScalarExpression node, out int value)
    {
        value = 0;
        return node is IntegerLiteral { Collation: null } integer &&
            int.TryParse(integer.Value, NumberStyles.None, CultureInfo.InvariantCulture, out value);
    }

    private static bool BuiltIn(FunctionCall call, string name, int parameters) =>
        call is { CallTarget: null, Collation: null, OverClause: null, WithinGroupClause: null,
            FunctionName.QuoteType: QuoteType.NotQuoted } &&
        call.FunctionName.Value.Equals(name, StringComparison.OrdinalIgnoreCase) && call.Parameters.Count == parameters;

    private static readonly RewriteRequirement Binding =
        new("RequiresObjectBinding", "컬럼과 별칭이 원래와 같은 객체·쿼리 범위에 바인딩되는지 확인하세요.");
    private static readonly RewriteRequirement Comparison =
        new("RequiresCompatibleComparison", "양쪽 자료형·Collation·암시적 변환과 비교 오류의 의미를 확인하세요.");
    private static readonly string[] DateRisks =
        ["문자열 날짜·정수 코드·time·datetimeoffset에는 이 범위식을 적용할 수 없습니다.",
         "NULL, 시작 경계와 다음 기간의 자정·직전에 반환 행을 대조하세요."];
}
