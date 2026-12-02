using System.Globalization;
using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core;

internal static class SqlCandidates
{
    public static (FunctionCall Function, string Sql, int Year)? YearRange(BooleanComparisonExpression comparison)
    {
        if (comparison.ComparisonType != BooleanComparisonType.Equals ||
            comparison.FirstExpression is not FunctionCall { CallTarget: null, Collation: null } function ||
            function.FunctionName.QuoteType != QuoteType.NotQuoted ||
            !function.FunctionName.Value.Equals("YEAR", StringComparison.OrdinalIgnoreCase) ||
            function.Parameters.Count != 1 ||
            function.Parameters[0] is not ColumnReferenceExpression column ||
            ColumnSql(column) is not { } identifier ||
            comparison.SecondExpression is not IntegerLiteral { Collation: null } literal ||
            !int.TryParse(literal.Value, NumberStyles.None, CultureInfo.InvariantCulture, out var year) ||
            year is < 1753 or > 9998)
            return null;

        // The range replaces the entire comparison. Parentheses preserve its binding under NOT and OR.
        var sql = FormattableString.Invariant($"({identifier} >= '{year:0000}0101' AND {identifier} < '{year + 1:0000}0101')");
        return (function, sql, year);
    }

    public static string? InList(IReadOnlyList<BooleanExpression> operands)
    {
        string? columnSql = null;
        string? literalFamily = null;
        var values = new List<string>(operands.Count);
        foreach (var operand in operands)
        {
            if (SimpleEquality(operand) is not { } equality ||
                ColumnSql(equality.Column) is not { } identifier ||
                LiteralSql(equality.Value) is not { } literal)
                return null;

            columnSql ??= identifier;
            literalFamily ??= literal.Family;
            if (identifier != columnSql || literal.Family != literalFamily)
                return null;

            values.Add(literal.Sql);
        }

        return columnSql is null ? null : $"({columnSql} IN ({string.Join(", ", values)}))";
    }

    public static (ColumnReferenceExpression Column, ScalarExpression Value)? SimpleEquality(BooleanExpression operand)
    {
        if (operand is not BooleanComparisonExpression { ComparisonType: BooleanComparisonType.Equals } comparison)
            return null;

        if (comparison.FirstExpression is ColumnReferenceExpression { ColumnType: ColumnType.Regular } first &&
            comparison.SecondExpression is Literal or VariableReference)
            return (first, comparison.SecondExpression);

        if (comparison.SecondExpression is ColumnReferenceExpression { ColumnType: ColumnType.Regular } second &&
            comparison.FirstExpression is Literal or VariableReference)
            return (second, comparison.FirstExpression);

        return null;
    }

    private static string? ColumnSql(ColumnReferenceExpression column)
    {
        if (column is not { ColumnType: ColumnType.Regular, Collation: null, MultiPartIdentifier.Identifiers: { Count: >= 1 and <= 4 } parts } ||
            parts.Any(part => string.IsNullOrEmpty(part.Value)))
            return null;

        // Reuse only parsed identifier tokens, excluding comments and whitespace between name parts.
        return string.Join(".", parts.Select(part => part.ScriptTokenStream[part.FirstTokenIndex].Text));
    }

    private static (string Family, string Sql)? LiteralSql(ScalarExpression expression) => expression switch
    {
        IntegerLiteral { Collation: null } integer when int.TryParse(integer.Value, NumberStyles.None, CultureInfo.InvariantCulture, out var value)
            => ("int", value.ToString(CultureInfo.InvariantCulture)),
        StringLiteral { Collation: null } text => (
            text.IsNational ? "nvarchar" : "varchar",
            $"{(text.IsNational ? "N" : "")}'{text.Value.Replace("'", "''", StringComparison.Ordinal)}'"),
        _ => null
    };
}
