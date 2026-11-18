using System.Text.RegularExpressions;
using SqlTuningLab.Core;
using Xunit;

public class ComplexSqlAccuracyTests
{
    public static TheoryData<string, string, (string RuleId, string Anchor, string Text)[]> Cases => new()
    {
        { "A01 Multi-join",
          "SELECT A.*, YEAR(A.EventDate) FROM dbo.SampleA A INNER JOIN dbo.SampleB B ON YEAR(B.EventDate) = A.YearKey LEFT JOIN dbo.SampleC C ON MONTH(C.EventDate) = B.MonthKey WHERE MONTH(A.EventDate) = 2 AND C.Label NOT LIKE '_test%';",
          [("SQL001", "A.*", "A.*"), ("SQL002", "MONTH(A.EventDate)", "MONTH(A.EventDate)"), ("SQL003", "'_test%'", "'_test%'")] },
        { "A02 JOIN predicate scope",
          "SELECT A.Id FROM dbo.SampleA AS A INNER JOIN dbo.SampleB AS B ON A.Id = B.Id OR A.Id = B.ParentId OR A.Id = B.OtherId WHERE A.EventDate >= '2026-01-01' ORDER BY YEAR(A.EventDate);",
          [] },
        { "B01 Single CTE",
          "WITH C AS (SELECT SourceRow.* FROM dbo.SampleA AS SourceRow) SELECT ResultRow.* FROM C AS ResultRow;",
          [("SQL001", "SourceRow.*", "SourceRow.*"), ("SQL001", "ResultRow.*", "ResultRow.*")] },
        { "B02 Multiple CTEs",
          "WITH FirstSet AS (SELECT DISTINCT Id FROM dbo.SampleA WHERE Id NOT IN (SELECT Id FROM dbo.SampleB)),\nSecondSet AS (SELECT Id FROM FirstSet WHERE CAST(EventDate AS date) IS NULL)\nSELECT Id FROM SecondSet;",
          [("SQL006", "DISTINCT", "DISTINCT"), ("SQL004", "Id NOT IN (SELECT Id FROM dbo.SampleB)", "Id NOT IN (SELECT Id FROM dbo.SampleB)"), ("SQL002", "CAST(EventDate AS date)", "CAST(EventDate AS date)")] },
        { "C01 Scalar and derived",
          "SELECT (SELECT TOP (1) YEAR(B.EventDate) FROM dbo.SampleB B WHERE YEAR(B.EventDate) = 2026 AND B.Label LIKE '%tail') AS Value FROM (SELECT S.* FROM dbo.SampleA S) AS D;",
          [("SQL002", "YEAR(B.EventDate) = 2026", "YEAR(B.EventDate)"), ("SQL003", "'%tail'", "'%tail'"), ("SQL001", "S.*", "S.*")] },
        { "C02 Nested existence and membership",
          "SELECT A.Id FROM dbo.SampleA A WHERE EXISTS (SELECT B.* FROM dbo.SampleB B WHERE B.Id NOT IN (SELECT C.Id FROM dbo.SampleC C WHERE EXISTS (SELECT * FROM (SELECT D.* FROM dbo.SampleD D) V)));",
          [("SQL004", "B.Id NOT IN (SELECT C.Id FROM dbo.SampleC C WHERE EXISTS (SELECT * FROM (SELECT D.* FROM dbo.SampleD D) V))", "B.Id NOT IN (SELECT C.Id FROM dbo.SampleC C WHERE EXISTS (SELECT * FROM (SELECT D.* FROM dbo.SampleD D) V))"), ("SQL001", "D.*", "D.*")] },
        { "C03 Aggregate and subquery scope",
          "SELECT COUNT(*) FROM dbo.SampleA WHERE YEAR((SELECT MAX(B.EventDate) FROM dbo.SampleB B WHERE MONTH(B.EventDate) = 8)) = 2026;",
          [("SQL002", "MONTH(B.EventDate)", "MONTH(B.EventDate)")] },
        { "D01 Set branch distinct",
          "SELECT DISTINCT Id FROM dbo.SampleA UNION SELECT distinct Id FROM dbo.SampleB UNION ALL SELECT Distinct Id FROM dbo.SampleC EXCEPT SELECT dIstinct Id FROM dbo.SampleD INTERSECT SELECT distincT Id FROM dbo.SampleE;",
          [("SQL006", "DISTINCT", "DISTINCT"), ("SQL006", "distinct", "distinct"), ("SQL006", "Distinct", "Distinct"), ("SQL006", "dIstinct", "dIstinct"), ("SQL006", "distincT", "distincT")] },
        { "D02 EXISTS union",
          "SELECT 1 WHERE EXISTS (SELECT A.* FROM dbo.SampleA A UNION SELECT B.* FROM dbo.SampleB B UNION ALL SELECT C.* FROM dbo.SampleC C);",
          [] },
        { "D03 EXISTS except",
          "SELECT 1 WHERE EXISTS (SELECT A.* FROM dbo.SampleA A EXCEPT SELECT B.* FROM dbo.SampleB B);",
          [("SQL001", "A.*", "A.*"), ("SQL001", "B.*", "B.*")] },
        { "D04 EXISTS intersect below union",
          "SELECT 1 WHERE EXISTS (SELECT U.* FROM dbo.SampleU U UNION ALL (SELECT A.* FROM dbo.SampleA A INTERSECT SELECT B.* FROM dbo.SampleB B));",
          [("SQL001", "A.*", "A.*"), ("SQL001", "B.*", "B.*")] },
        { "D05 EXISTS union below except",
          "SELECT 1 WHERE NOT EXISTS ((SELECT A.* FROM dbo.SampleA A UNION ALL SELECT B.* FROM dbo.SampleB B) EXCEPT SELECT C.* FROM dbo.SampleC C);",
          [("SQL001", "A.*", "A.*"), ("SQL001", "B.*", "B.*"), ("SQL001", "C.*", "C.*")] },
        { "E01 Procedure and batches",
          "CREATE PROCEDURE dbo.SampleProcedure AS\nBEGIN\n CREATE TABLE #Temp (Id int, EventDate datetime2);\n DECLARE @Rows TABLE (Id int);\n IF EXISTS (SELECT * FROM @Rows)\n  SELECT T.* FROM #Temp T WHERE CONVERT(date, T.EventDate) IS NULL;\n ELSE\n  SELECT DISTINCT Id FROM @Rows;\n WHILE 1 = 0\n BEGIN\n  SELECT Id FROM #Temp WHERE Id = 1 OR Id = 2 OR Id = 3;\n END;\nEND;\nGO\nSELECT FinalRow.* FROM dbo.SampleA FinalRow;\nGO",
          [("SQL001", "T.*", "T.*"), ("SQL002", "CONVERT(date, T.EventDate)", "CONVERT(date, T.EventDate)"), ("SQL006", "DISTINCT", "DISTINCT"), ("SQL005", "Id = 1 OR Id = 2 OR Id = 3", "Id = 1 OR Id = 2 OR Id = 3"), ("SQL001", "FinalRow.*", "FinalRow.*")] },
        { "F01 Dynamic SQL and comments",
          "-- SELECT * FROM dbo.SampleA\nDECLARE @Sql nvarchar(max) = N'SELECT * FROM dbo.SampleA';\nSET @Sql = @Sql + N' WHERE Id NOT IN (SELECT Id FROM dbo.SampleB) AND Label LIKE ''%a''';\nEXEC sys.sp_executesql @Sql;\nEXEC(N'SELECT DISTINCT * FROM ' + N'dbo.SampleC');",
          [] },
        { "G01 Boolean scopes",
          "SELECT A.Id FROM dbo.SampleA A WHERE NOT (NOT (A.Id = 1 OR A.Id = 2 OR A.Id = 3)) AND (A.Kind = 'A' OR A.Kind = 'B' OR A.Kind IS NULL) AND CASE WHEN YEAR(A.EventDate) = 2026 THEN 1 ELSE 0 END = 1 AND EXISTS (SELECT 1 FROM dbo.SampleB B WHERE B.Id = 1 OR B.Id = 2 OR B.Id = 3);",
          [("SQL005", "A.Id = 1 OR A.Id = 2 OR A.Id = 3", "A.Id = 1 OR A.Id = 2 OR A.Id = 3"), ("SQL005", "A.Kind = 'A' OR A.Kind = 'B' OR A.Kind IS NULL", "A.Kind = 'A' OR A.Kind = 'B' OR A.Kind IS NULL"), ("SQL002", "YEAR(A.EventDate)", "YEAR(A.EventDate)"), ("SQL005", "B.Id = 1 OR B.Id = 2 OR B.Id = 3", "B.Id = 1 OR B.Id = 2 OR B.Id = 3")] },
        { "G02 HAVING and grouping",
          "SELECT COUNT(DISTINCT Id) FROM dbo.SampleA WHERE Id IS DISTINCT FROM ParentId GROUP BY Kind, EventDate HAVING YEAR(EventDate) = 2026 OR Kind = 'A' OR Kind = 'B';",
          [] },
        { "G03 Class, static and dynamic LIKE",
          "DECLARE @Tail nvarchar(20); SELECT Id FROM dbo.SampleA WHERE EXISTS (SELECT 1 FROM dbo.SampleB WHERE Label NOT LIKE N'[a-c]tail') AND Label LIKE N'[!]tail' AND Label LIKE N'!%tail' ESCAPE N'!' AND Label LIKE N'fixed%' AND Label LIKE @Tail AND Label LIKE '%' + @Tail;",
          [("SQL003", "N'[a-c]tail'", "N'[a-c]tail'")] },
        { "G04 Repeated class member",
          "SELECT Id FROM dbo.SampleA WHERE Label LIKE '[aa]tail' OR Label LIKE '[!!]next' ESCAPE '!';",
          [] },
        { "G05 Dangling escape",
          "SELECT Id FROM dbo.SampleA WHERE Label LIKE '%tail!' ESCAPE '!' OR Label NOT LIKE '_other!' ESCAPE '!';",
          [] },
        { "G06 Escaped trailing escape",
          "SELECT Id FROM dbo.SampleA WHERE Label LIKE '%tail!!' ESCAPE '!';",
          [("SQL003", "'%tail!!'", "'%tail!!'")] },
        { "G07 Parenthesized literal",
          "SELECT Id FROM dbo.SampleA WHERE Label NOT LIKE ((N'%tail')) OR Label LIKE ('!%tail') ESCAPE '!';",
          [("SQL003", "N'%tail'", "N'%tail'")] },
        { "G08 Unicode and mixed newlines",
          "SELECT N'🚀', A.* FROM dbo.SampleA A;\r\nSELECT DISTINCT Id FROM dbo.SampleB\rWHERE Label LIKE N'%🚀\nend';",
          [("SQL001", "A.*", "A.*"), ("SQL006", "DISTINCT", "DISTINCT"), ("SQL003", "N'%🚀\nend'", "N'%🚀\nend'")] },
        { "H01 Apply and table hint",
          "SELECT X.*, Y.Id FROM dbo.SampleA A WITH (NOLOCK) CROSS APPLY (SELECT TOP (2) B.* FROM dbo.SampleB B WHERE B.Id = A.Id AND CAST(B.EventDate AS date) IS NULL) X OUTER APPLY (SELECT DISTINCT C.Id FROM dbo.SampleC C WHERE C.Label LIKE '%end') Y;",
          [("SQL001", "X.*", "X.*"), ("SQL001", "B.*", "B.*"), ("SQL002", "CAST(B.EventDate AS date)", "CAST(B.EventDate AS date)"), ("SQL006", "DISTINCT", "DISTINCT"), ("SQL003", "'%end'", "'%end'")] },
        { "H02 Pivot",
          "SELECT P.* FROM (SELECT Kind, Metric FROM dbo.SampleA) S PIVOT (MAX(Metric) FOR Kind IN ([A], [B])) P;",
          [("SQL001", "P.*", "P.*")] },
        { "H03 Merge output scope",
          "MERGE dbo.SampleA AS A USING dbo.SampleB AS B ON A.Id = B.Id OR A.Id = B.ParentId OR A.Id = B.OtherId WHEN MATCHED AND YEAR(B.EventDate) = 2026 THEN UPDATE SET A.EventDate = B.EventDate OUTPUT inserted.*;",
          [] },
        { "H04 OUTPUT scalar and TOP",
          "DELETE TOP (3) FROM dbo.SampleA OUTPUT deleted.Id WHERE MONTH(EventDate) = 2;",
          [("SQL002", "MONTH(EventDate)", "MONTH(EventDate)")] },
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void ReportsOnlyExpectedDiagnostics(string scenario, string sql,
        (string RuleId, string Anchor, string Text)[] expected)
    {
        var result = SqlAnalyzer.Analyze(sql);

        Assert.True(result.ParseSucceeded, scenario + ": " +
            string.Join(", ", result.ParseErrors.Select(error => $"{error.Line}:{error.Column} {error.Message}")));
        Assert.Empty(result.ParseErrors);
        Assert.Equal(expected.Select(item => item.RuleId), result.Findings.Select(item => item.RuleId));

        var searchFrom = 0;
        foreach (var (item, finding) in expected.Zip(result.Findings))
        {
            var anchor = sql.IndexOf(item.Anchor, searchFrom, StringComparison.Ordinal);
            Assert.True(anchor >= 0 && item.Anchor.StartsWith(item.Text, StringComparison.Ordinal), scenario);
            var (startLine, startColumn) = Position(sql, anchor);
            var (endLine, endColumn) = Position(sql, anchor + item.Text.Length);
            Assert.Equal((startLine, startColumn, endLine, endColumn),
                (finding.StartLine, finding.StartColumn, finding.EndLine, finding.EndColumn));
            searchFrom = anchor + 1;
        }
    }

    [Fact]
    public void SyntaxErrorInLaterBatchSuppressesAllFindings()
    {
        const string sql = "SELECT DISTINCT * FROM dbo.SampleA;\nGO\nSELECT FROM";
        var result = SqlAnalyzer.Analyze(sql);
        Assert.False(result.ParseSucceeded);
        Assert.Empty(result.Findings);
        Assert.Contains(result.ParseErrors, error => error.Line == 3);
    }

    private static (int Line, int Column) Position(string sql, int offset)
    {
        var lines = Regex.Split(sql[..offset], "\\r\\n|\\r|\\n");
        return (lines.Length, lines[^1].Length + 1);
    }
}
