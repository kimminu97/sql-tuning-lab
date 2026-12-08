using Xunit;

public sealed class RewriteSemanticsTests
{
    public static TheoryData<int?, int?[], bool?, bool> AntiJoinCases => new()
    {
        { null, [], true, true },
        { null, [1], null, true },
        { null, [null], null, true },
        { 1, [], true, true },
        { 1, [1], false, false },
        { 1, [2], true, true },
        { 1, [2, 2], true, true },
        { 1, [null], null, true },
        { 1, [1, null], false, false },
        { 1, [2, null], null, true },
        { 1, [1, 1], false, false },
        { null, [1, 2, 2], null, true },
        { 2, [1, 2, 3, 3], false, false },
        { 2, [1, 3, 3], true, true },
        { int.MinValue, [int.MaxValue, int.MinValue, null], false, false },
        { int.MaxValue, [int.MinValue, int.MinValue, null], null, true },
    };

    [Theory]
    [MemberData(nameof(AntiJoinCases))]
    public void NotInAndNotExistsHaveDistinctTruthTables(int? outer, int?[] inner, bool? notIn, bool notExists)
    {
        var comparisons = inner.Select(value => Compare(outer, value)).ToArray();
        bool? quantifiedNotIn = comparisons.Contains(true) ? false : comparisons.Contains(null) ? null : true;
        Assert.Equal(notIn, quantifiedNotIn);
        Assert.Equal(notExists, !comparisons.Contains(true));
        Assert.Equal(notIn == true, comparisons.All(value => value == false));
    }

    [Theory]
    [InlineData(null, 0, true)]
    [InlineData(0, 0, true)]
    [InlineData(1, 0, false)]
    [InlineData(null, 5, true)]
    [InlineData(5, 5, true)]
    [InlineData(0, 5, false)]
    [InlineData(int.MinValue, 0, false)]
    [InlineData(int.MaxValue, int.MaxValue, true)]
    [InlineData(null, int.MaxValue, true)]
    public void IntReplacementPreservesTruthAndSelectedRows(int? value, int fallback, bool expected)
    {
        var original = (value ?? fallback) == fallback;
        var replacement = Or(Compare(value, fallback), value is null);
        Assert.Equal(expected, original);
        Assert.Equal(expected, replacement);
    }

    [Fact]
    public void NarrowVarcharCounterexampleRequiresTypeEvidence()
    {
        const string input = "ab";
        string? source = null;
        var firstArgumentWidth = 1;
        var narrowedReplacement = input[..firstArgumentWidth];
        var oldComparison = (source ?? narrowedReplacement) == input;
        var rewrittenComparison = source == input || source is null;
        Assert.False(oldComparison);
        Assert.True(rewrittenComparison);
    }

    [Fact]
    public void AddingAnOuterNullFilterChangesTheEmptyAntiJoin()
    {
        int? outer = null;
        int?[] inner = [];
        Assert.True(inner.All(value => Compare(outer, value) == false));
        Assert.False(outer is not null && !inner.Any(value => Compare(outer, value) == true));
    }

    [Theory]
    [InlineData(null, "null,1,2,2")]
    [InlineData(1, "1")]
    [InlineData(2, "2,2")]
    [InlineData(3, "")]
    public void OptionalPredicateFiltersTheSameLimitedMultiset(int? parameter, string expected)
    {
        int?[] values = [null, 1, 2, 2];
        var original = values.Where(value => Or(parameter is null, Compare(value, parameter)) == true);
        var branch = parameter is null ? values : values.Where(value => Compare(value, parameter) == true);
        Assert.Equal(expected, string.Join(",", original.Select(value => value?.ToString() ?? "null")));
        Assert.Equal(original, branch);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(1, true)]
    [InlineData(2, true)]
    [InlineData(3, false)]
    public void OrAndInAgreeInAnIntegerOnlyDomainWithDuplicates(int? value, bool? expected)
    {
        Assert.Equal(expected, Or(Or(Compare(value, 1), Compare(value, 2)), Compare(value, 2)));
        Assert.Equal(expected, value is null ? null : new[] { 1, 2, 2 }.Contains(value.Value));
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(int.MinValue, true)]
    [InlineData(int.MaxValue, true)]
    [InlineData(0, true)]
    [InlineData(-1, false)]
    public void IntegerMembershipModelCoversSignedLimitsAndDuplicateValues(int? value, bool? expected)
    {
        int[] operands = [int.MinValue, 0, int.MaxValue, 0];
        var disjunction = operands.Aggregate((bool?)false, (result, item) => Or(result, Compare(value, item)));
        var membership = value.HasValue ? (bool?)operands.Contains(value.Value) : null;
        Assert.Equal(expected, disjunction);
        Assert.Equal(expected, membership);
    }

    [Theory]
    [InlineData(null, null, true, true)]
    [InlineData(null, int.MinValue, false, false)]
    [InlineData(null, 0, null, null)]
    [InlineData(0, null, true, null)]
    [InlineData(0, null, false, false)]
    [InlineData(0, 0, true, true)]
    [InlineData(1, 2, null, false)]
    [InlineData(-1, -1, null, null)]
    [InlineData(int.MaxValue, int.MaxValue, true, true)]
    [InlineData(int.MinValue, 0, true, false)]
    public void OptionalBranchRetainsTheRemainingThreeValuedFilter(int? parameter, int? column, bool? remaining, bool? expected)
    {
        var original = And(remaining, Or(parameter is null, Compare(column, parameter)));
        var branch = parameter is null ? remaining : And(remaining, Compare(column, parameter));
        Assert.Equal(expected, original);
        Assert.Equal(expected, branch);
        Assert.Equal(original == true, branch == true);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("2024-01-31T23:59:59.9999999", false)]
    [InlineData("2024-02-01T00:00:00.0000000", true)]
    [InlineData("2024-02-29T23:59:59.9999999", true)]
    [InlineData("2024-03-01T00:00:00.0000000", false)]
    public void GregorianMonthBoundariesPreserveThePredicateInALimitedDateDomain(string? timestamp, bool? expected)
    {
        var value = timestamp is null ? (DateTime?)null : DateTime.Parse(timestamp, System.Globalization.CultureInfo.InvariantCulture);
        Assert.Equal(expected, value is { } date ? date.Year == 2024 && date.Month == 2 : null);
        Assert.Equal(expected, value is { } item ? item >= new DateTime(2024, 2, 1) && item < new DateTime(2024, 3, 1) : null);
    }

    [Theory]
    [InlineData(null, 1900, 2, "1900-02-01", "1900-03-01", null)]
    [InlineData("1900-02-28T23:59:59", 1900, 2, "1900-02-01", "1900-03-01", true)]
    [InlineData("1900-03-01T00:00:00", 1900, 2, "1900-02-01", "1900-03-01", false)]
    [InlineData("2000-02-29T23:59:59.9999999", 2000, 2, "2000-02-01", "2000-03-01", true)]
    [InlineData("2026-12-31T23:59:59.9999999", 2026, 12, "2026-12-01", "2027-01-01", true)]
    [InlineData("2027-01-01T00:00:00", 2026, 12, "2026-12-01", "2027-01-01", false)]
    [InlineData("0001-01-01T00:00:00", 1, 1, "0001-01-01", "0001-02-01", true)]
    [InlineData("9999-11-30T23:59:59.9999999", 9999, 11, "9999-11-01", "9999-12-01", true)]
    public void MonthPredicateMatchesIndependentlyRecordedGregorianBoundaries(
        string? timestamp, int year, int month, string first, string next, bool? expected)
    {
        var invariant = System.Globalization.CultureInfo.InvariantCulture;
        DateTime? value = timestamp is null ? null : DateTime.Parse(timestamp, invariant);
        var start = DateTime.Parse(first, invariant);
        var end = DateTime.Parse(next, invariant);
        Assert.Equal(expected, value is { } original ? original.Year == year && original.Month == month : null);
        Assert.Equal(expected, value is { } candidate ? candidate >= start && candidate < end : null);
    }

    private static bool? And(bool? a, bool? b) => a == false || b == false ? false : a == true && b == true ? true : null;
    private static bool? Or(bool? a, bool? b) => a == true || b == true ? true : a == false && b == false ? false : null;
    private static bool? Compare(int? left, int? right) => left is null || right is null ? null : left == right;
}
