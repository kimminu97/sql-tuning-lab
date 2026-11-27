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
    };

    [Theory]
    [MemberData(nameof(AntiJoinCases))]
    public void NotInAndNotExistsHaveDistinctTruthTables(int? outer, int?[] inner, bool? notIn, bool notExists)
    {
        var comparisons = inner.Select(value => Compare(outer, value)).ToArray();
        bool? quantifiedNotIn = comparisons.Contains(true) ? false : comparisons.Contains(null) ? null : true;
        Assert.Equal(notIn, quantifiedNotIn);
        Assert.Equal(notExists, !comparisons.Contains(true));
    }

    [Theory]
    [InlineData(null, 0, true)]
    [InlineData(0, 0, true)]
    [InlineData(1, 0, false)]
    [InlineData(null, 5, true)]
    [InlineData(5, 5, true)]
    [InlineData(0, 5, false)]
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

    private static bool? Or(bool? a, bool? b) => a == true || b == true ? true : a == false && b == false ? false : null;
    private static bool? Compare(int? left, int? right) => left is null || right is null ? null : left == right;
}
