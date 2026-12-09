using System.Globalization;
using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace SqlTuningLab.Core.Schema;

internal static class SchemaTypes
{
    internal static readonly HashSet<string> Supported = new(StringComparer.Ordinal)
    {
        "tinyint", "smallint", "int", "bigint", "bit", "decimal", "numeric", "money", "smallmoney",
        "real", "float", "char", "varchar", "nchar", "nvarchar", "binary", "varbinary", "date", "datetime",
        "datetime2", "smalldatetime", "datetimeoffset", "time", "uniqueidentifier"
    };

    public static SchemaType Read(DataTypeReference? node)
    {
        if (node is XmlDataTypeReference) return new("xml", "xml", false, -1, null, null);
        if (node is not SqlDataTypeReference sql)
            return new(node is null ? "unknown" : string.Join(".", node.Name.Identifiers.Select(id => id.Value)),
                null, node is UserDataTypeReference ? true : null, null, null, null);
        var name = sql.SqlDataTypeOption.ToString().ToLowerInvariant();
        if (!Supported.Contains(name)) return new(name, name, false, null, null, null);
        int? p = Parameter(sql, 0), sc = Parameter(sql, 1);
        if (name == "float" && p is < 1 or > 53) throw new SchemaInputException("column", sql.StartLine, sql.StartColumn);
        var (length, precision, scale) = name switch
        {
            "binary" or "varbinary" or "char" or "varchar" => (p ?? 1, (int?)null, (int?)null),
            "nchar" or "nvarchar" => (p == -1 ? -1 : 2 * (p ?? 1), (int?)null, (int?)null),
            "decimal" or "numeric" => (DecimalBytes(p ?? 18), p ?? 18, sc ?? 0),
            "time" or "datetime2" or "datetimeoffset" => (TemporalBytes(name, p ?? 7), (int?)null, p ?? 7),
            "float" => ((p ?? 53) <= 24 ? 4 : 8, (p ?? 53) <= 24 ? 24 : 53, (int?)null),
            _ => (FixedBytes(name), (int?)null, (int?)null)
        };
        return new(name, name, false, length, precision, scale);
    }

    internal static int? DecimalBytes(int p) => p switch
    {
        >= 1 and <= 9 => 5, <= 19 and >= 10 => 9, <= 28 and >= 20 => 13, <= 38 and >= 29 => 17, _ => null
    };
    internal static int? TemporalBytes(string name, int scale) => scale is < 0 or > 7 ? null :
        (scale <= 2 ? 3 : scale <= 4 ? 4 : 5) + (name == "datetime2" ? 3 : name == "datetimeoffset" ? 5 : 0);
    internal static int? FixedBytes(string type) => type switch
    {
        "tinyint" or "bit" => 1, "smallint" => 2, "date" => 3,
        "int" or "smallmoney" or "real" or "smalldatetime" => 4,
        "bigint" or "money" or "datetime" => 8, "uniqueidentifier" => 16, _ => null
    };

    private static int? Parameter(SqlDataTypeReference type, int index)
    {
        if (type.Parameters.Count <= index) return null;
        return type.Parameters[index] switch
        {
            MaxLiteral => -1,
            IntegerLiteral value when int.TryParse(value.Value, NumberStyles.None, CultureInfo.InvariantCulture, out var n) => n,
            _ => throw new SchemaInputException("column", type.StartLine, type.StartColumn)
        };
    }
}
