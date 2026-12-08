using System.Text.Json;
using System.Xml.Linq;

namespace SqlTuningLab.Core.ExecutionPlans;

public record OperatorComparisonEvidence(int? Object, int? Index, int? Output, int? Predicate, int? Seek, int? Join,
    bool Incomplete);

/// <summary>Assigns equality tokens shared by the two files of one comparison request.</summary>
public sealed class OperatorEvidencePool
{
    private const int MaxFragmentChars = 16 * 1024;
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";
    private readonly Dictionary<string, int> tokens = new(StringComparer.Ordinal);

    internal OperatorComparisonEvidence Read(XElement op, IEnumerable<XElement> operatorBodies)
    {
        var bodies = operatorBodies.Take(2).ToArray();
        var body = bodies.Length == 1 ? bodies[0] : null;
        var incomplete = body is null;
        int? target = null;
        int? index = null;
        if (body is not null && body.Name.LocalName is "IndexScan" or "TableScan")
        {
            var objects = body.Elements(Ns + "Object").Take(2).ToArray();
            if (objects.Length == 1)
            {
                string?[] identity = [(string?)objects[0].Attribute("Database"), (string?)objects[0].Attribute("Schema"),
                    (string?)objects[0].Attribute("Table")];
                var server = (string?)objects[0].Attribute("Server");
                if (identity.All(part => !string.IsNullOrWhiteSpace(part) && part.Length <= 512) &&
                    (server is null || server.Length <= 512 && !string.IsNullOrWhiteSpace(server)))
                {
                    target = Intern(JsonSerializer.Serialize(new { server, identity }));
                    var indexName = (string?)objects[0].Attribute("Index");
                    if (!string.IsNullOrWhiteSpace(indexName) && indexName.Length <= 512)
                        index = Intern(JsonSerializer.Serialize(new { target, indexName }));
                }
            }

            if (!target.HasValue || (body.Name == Ns + "IndexScan" && !index.HasValue)) incomplete = true;
        }

        var output = Fragment(op.Elements(Ns + "OutputList").Where(list => list.HasElements), ref incomplete);
        var predicate = Fragment(body?.Elements(Ns + "Predicate") ?? [], ref incomplete);
        var seek = Fragment(body?.Elements(Ns + "SeekPredicates") ?? [], ref incomplete);
        var join = Fragment(body?.Elements().Where(e => e.Name.Namespace == Ns && e.Name.LocalName is
            "HashKeysBuild" or "HashKeysProbe" or "BuildResidual" or "ProbeResidual" or "InnerSideJoinColumns"
            or "OuterSideJoinColumns" or "Residual" or "PassThru" or "OuterReferences") ?? [], ref incomplete);
        return new(target, index, output, predicate, seek, join, incomplete);
    }

    private int? Fragment(IEnumerable<XElement> elements, ref bool incomplete)
    {
        var snippets = new List<string>();
        var length = 0;
        foreach (var element in elements)
        {
            if (element.Descendants().Any(n => n.Name == Ns + "RelOp" || n.Name.Namespace != Ns))
            {
                incomplete = true;
                return null;
            }

            var snippet = element.ToString(SaveOptions.DisableFormatting);
            length += snippet.Length;
            if (length > MaxFragmentChars)
            {
                incomplete = true;
                return null;
            }
            snippets.Add(snippet);
        }

        // Length framing via JSON ensures a list boundary cannot collide with fragment content.
        return snippets.Count == 0 ? null : Intern(JsonSerializer.Serialize(snippets));
    }

    private int Intern(string value)
    {
        if (!tokens.TryGetValue(value, out var result))
        {
            result = tokens.Count + 1;
            tokens.Add(value, result);
        }
        return result;
    }
}
