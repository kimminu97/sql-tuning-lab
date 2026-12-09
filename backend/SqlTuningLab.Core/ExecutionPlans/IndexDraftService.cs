using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.SqlServer.TransactSql.ScriptDom;
using SqlTuningLab.Core.Schema;

namespace SqlTuningLab.Core.ExecutionPlans;

public sealed record IndexColumn(string? Name, int? ColumnId = null);
public sealed record IndexColumnGroup(string? Usage, IReadOnlyList<IndexColumn?>? Columns);
public sealed record IndexDraftInput(string? Database, string? Schema, string? Table, string? Build,
    IReadOnlyList<IndexColumnGroup?>? ColumnGroups);
public sealed record IndexDraftEligibility(string? HoldReason, int KeyColumns, int IncludeColumns, int DuplicateColumns);
public sealed record IndexDraftResult(string? Sql, string? HoldReason, int KeyLimit, int DuplicateColumns);

public static class IndexDraftService
{
    private const int MaxIncludeColumns = 1023;
    private static readonly string[] Roles = ["EQUALITY", "INEQUALITY", "INCLUDE"];

    internal static string? ReadIdentifier(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw) || raw.Length > 258) return null;
        foreach (var rune in raw.EnumerateRunes())
            if (rune == Rune.ReplacementChar || Rune.GetUnicodeCategory(rune) is UnicodeCategory.Control or UnicodeCategory.Format)
                return null;
        if (raw.Contains(';') || raw.Contains("--", StringComparison.Ordinal) ||
            raw.Contains("/*", StringComparison.Ordinal) || raw.Contains("*/", StringComparison.Ordinal)) return null;
        string name;
        if (raw[0] == '[')
        {
            if (raw[^1] != ']') return null;
            var value = new StringBuilder(raw.Length);
            for (var index = 1; index < raw.Length - 1; index++)
            {
                if (raw[index] == ']' && (++index >= raw.Length - 1 || raw[index] != ']')) return null;
                value.Append(raw[index]);
            }
            name = value.ToString();
        }
        else
        {
            if (char.IsWhiteSpace(raw[0]) || char.IsWhiteSpace(raw[^1]) || raw[0] == '"' ||
                raw.Contains('[') || raw.EndsWith(']')) return null;
            name = raw;
        }
        return name.Length is >= 1 and <= 128 && !string.IsNullOrWhiteSpace(name) ? name : null;
    }

    internal static (string Database, string Schema, string Table)? Target(string? database, string? schema, string? table) =>
        ReadIdentifier(database) is { } db && ReadIdentifier(schema) is { } owner && ReadIdentifier(table) is { } relation
            ? (db, owner, relation) : null;

    internal static IndexDraftEligibility Inspect(IndexDraftInput input) => Prepare(input, maxKeyColumns: 32).Eligibility;

    public static IndexDraftResult Generate(IndexDraftInput input)
    {
        var keyLimit = KeyLimit(input.Build);
        var prepared = Prepare(input, keyLimit);
        var eligibility = prepared.Eligibility;
        if (eligibility.HoldReason is not null)
            return new(null, eligibility.HoldReason, keyLimit, eligibility.DuplicateColumns);
        var objectName = prepared.Target!.Value;
        var name = DraftName(prepared);
        var sql = "-- 검토용 인덱스 설계 초안\n-- 대상 DB, 기존 인덱스, 자료형과 권한을 확인하세요.\n-- 구문 검증만 수행했습니다.\n" +
            $"CREATE NONCLUSTERED INDEX {Quote(name)}\nON {Quote(objectName.Schema)}.{Quote(objectName.Table)}\n" +
            "(\n    " + string.Join(",\n    ", prepared.Keys.Select(Quote)) + "\n)" +
            (prepared.Includes.Count == 0 ? "" : "\nINCLUDE\n(\n    " + string.Join(",\n    ", prepared.Includes.Select(Quote)) + "\n)") +
            ";";
        return IsAllowed(sql, name, objectName.Schema, objectName.Table, prepared.Keys, prepared.Includes)
            ? new(sql, null, keyLimit, eligibility.DuplicateColumns)
            : new(null, "syntax", keyLimit, eligibility.DuplicateColumns);
    }

    internal static string DraftName(Prepared prepared)
    {
        var objectName = prepared.Target!.Value;
        var suffix = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new { objectName.Database, objectName.Schema, objectName.Table, prepared.Keys, prepared.Includes })))[..12];
        return "IX_Review_" + suffix;
    }

    internal sealed record Prepared(IndexDraftEligibility Eligibility,
        (string Database, string Schema, string Table)? Target, List<string> Keys, List<string> Includes);

    internal static Prepared Prepare(IndexDraftInput input, int maxKeyColumns)
    {
        var target = Target(input.Database, input.Schema, input.Table);
        var keys = new List<string>();
        var includes = new List<string>();
        var duplicates = 0;
        Prepared Result(string? hold) => new(new(hold, keys.Count, includes.Count, duplicates), target, keys, includes);
        if (target is null) return Result("target");
        if (target.Value.Table.StartsWith('#') || target.Value.Table.StartsWith('@')) return Result("unsupported-target");
        if (input.ColumnGroups is not { Count: > 0 and <= 3 } ||
            input.ColumnGroups.Any(group => group?.Usage is null || !Roles.Contains(group.Usage, StringComparer.Ordinal) ||
                group.Columns is not { Count: > 0 }) ||
            input.ColumnGroups.Select(group => group!.Usage).Distinct(StringComparer.Ordinal).Count() != input.ColumnGroups.Count)
            return Result("column-groups");

        var names = new Dictionary<string, (string Name, string Role, int? ColumnId)>(SchemaLookup.IdentifierVariants);
        var ids = new Dictionary<int, string>();
        foreach (var role in Roles)
        {
            var columns = input.ColumnGroups.FirstOrDefault(group => group?.Usage == role)?.Columns;
            if (columns is null) continue;
            foreach (var raw in columns)
            {
                if (ReadIdentifier(raw?.Name) is not { } column) return Result("identifier");
                if (raw?.ColumnId is int id && (id <= 0 || ids.TryGetValue(id, out var existingColumn) && existingColumn != column))
                    return Result("column-identity");
                if (raw?.ColumnId is int columnId) ids[columnId] = column;
                if (names.TryGetValue(column, out var previous))
                {
                    if (previous.Name != column || previous.Role != role) return Result("role-conflict");
                    if (previous.ColumnId is int previousId && raw?.ColumnId is int currentId && previousId != currentId)
                        return Result("column-identity");
                    if (previous.ColumnId is null && raw?.ColumnId is not null) names[column] = (column, role, raw.ColumnId);
                    duplicates++;
                    continue;
                }
                names.Add(column, (column, role, raw?.ColumnId));
                (role == "INCLUDE" ? includes : keys).Add(column);
            }
        }
        return Result(keys.Count == 0 ? "no-key" :
            keys.Count > maxKeyColumns || includes.Count > MaxIncludeColumns ? "column-limit" : null);
    }

    private static int KeyLimit(string? build) =>
        Version.TryParse(build, out var version) && version.Major is >= 13 and <= 17 ? 32 : 16;
    private static string Quote(string name) => "[" + name.Replace("]", "]]", StringComparison.Ordinal) + "]";

    private static bool IsAllowed(string sql, string name, string schema, string table, List<string> keys, List<string> includes)
    {
        var fragment = SqlAnalyzer.Parse(sql, out var errors);
        return errors.Count == 0 && fragment is TSqlScript { Batches: [ { Statements: [CreateIndexStatement statement] } ] } &&
            statement is { Unique: false, Clustered: false, FilterPredicate: null, OnFileGroupOrPartitionScheme: null,
                FileStreamOn: null, IndexOptions.Count: 0 } &&
            statement.Name.Value == name &&
            statement.OnName.Identifiers.Select(id => id.Value).SequenceEqual([schema, table], StringComparer.Ordinal) &&
            statement.Columns.All(column => column.SortOrder == SortOrder.NotSpecified) &&
            statement.Columns.Select(column => column.Column.MultiPartIdentifier is { Identifiers: [var key] } ? key.Value : null)
                .SequenceEqual(keys, StringComparer.Ordinal) &&
            statement.IncludeColumns.Select(column => column.MultiPartIdentifier is { Identifiers: [var included] } ? included.Value : null)
                .SequenceEqual(includes, StringComparer.Ordinal);
    }
}
