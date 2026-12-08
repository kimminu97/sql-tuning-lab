using System.Globalization;
using System.Numerics;
using System.Xml;
using System.Xml.Linq;

namespace SqlTuningLab.Core.ExecutionPlans;

public static class ShowplanParser
{
    public const int MaxBytes = 10 * 1024 * 1024;
    public const int MaxDepth = 128;
    public const int MaxNodesAndAttributes = 150_000;
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    // The endpoint supplies a bounded in-memory stream positioned at zero.
    public static PlanAnalysis Parse(MemoryStream input, CancellationToken cancellationToken = default) =>
        Parse(input, cancellationToken, null);

    public static PlanAnalysis ParseWithSchemaObjects(MemoryStream input, CancellationToken cancellationToken = default) =>
        Parse(input, cancellationToken, null, schemaObjects: true);

    // The optional observer consumes text in-process. StatementText is never added to the response model.
    internal static PlanAnalysis Parse(MemoryStream input, CancellationToken cancellationToken,
        Action<PlanStatement, string?, bool>? observeStatement, OperatorEvidencePool? evidence = null, bool schemaObjects = false)
    {
        if (input.Length > MaxBytes) throw new PlanFormatException("파일 크기 제한을 초과했습니다.");
        if (input.Length == 0) throw new PlanFormatException("빈 파일입니다.");
        var settings = new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            ValidationType = ValidationType.None,
            MaxCharactersInDocument = MaxBytes,
            MaxCharactersFromEntities = MaxBytes,
            CloseInput = false
        };

        XElement root;
        try
        {
            input.Position = 0;
            // Check the entire document before allocating an XML tree.
            using (var reader = XmlReader.Create(input, settings))
            {
                var count = 0;
                while (reader.Read())
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    count += 1 + reader.AttributeCount;
                    if (reader.Depth > MaxDepth || count > MaxNodesAndAttributes)
                        throw new PlanFormatException("XML 중첩 깊이 또는 노드 수 제한을 초과했습니다.");
                }
            }
            input.Position = 0;
            // Comparison tokens should preserve content, without indentation from each node's XML depth.
            settings.IgnoreWhitespace = evidence is not null;
            using var safeReader = XmlReader.Create(input, settings);
            root = XElement.Load(safeReader);
        }
        catch (XmlException)
        {
            // XmlException may include names, values or paths from the input.
            throw new PlanFormatException("XML 문법과 파일 인코딩 선언을 확인하세요. DTD는 사용할 수 없습니다.");
        }

        if (root.Name != Ns + "ShowPlanXML")
            throw new PlanFormatException("SQL Server ShowPlanXML 루트와 네임스페이스를 확인하세요.");
        var statements = new List<PlanStatement>();
        var batches = new List<PlanBatch>();
        foreach (var batch in root.Elements(Ns + "BatchSequence").Elements(Ns + "Batch"))
        {
            var batchAnalysis = new PlanBatch(batches.Count + 1);
            batches.Add(batchAnalysis);
            var blocks = batch.Elements(Ns + "Statements");
            if (!blocks.Any())
                throw new PlanFormatException("Showplan의 Batch/Statements 구조를 확인하세요.");
            foreach (var block in blocks)
                ReadBlock(block, batchAnalysis, statements, cancellationToken, observeStatement, evidence, topLevel: true, schemaObjects);
        }
        if (batches.Count == 0)
            throw new PlanFormatException("Showplan의 BatchSequence/Batch 구조를 확인하세요.");

        var operators = statements.SelectMany(s => s.Operators);
        var runtime = statements.SelectMany(s => s.QueryPlans).Any(plan =>
            plan.TimeStats is { CpuTimeMs: not null } or { ElapsedTimeMs: not null }) ||
            operators.Any(op => op.CounterCount > 0) ? "present" : operators.Any() ? "absent" : "unknown";
        return new(new((string?)root.Attribute("Version"), (string?)root.Attribute("Build"), runtime), statements,
            ["추정 비용은 옵티마이저의 상대 비용입니다. 실제 경과 시간과 병목은 별도로 확인하세요.",
             "Scan, Seek, Lookup은 접근 방식입니다. 입력 행 수, 반환 결과 및 인덱스 구성과 함께 검토하세요.",
             "실제 행 수와 실행 횟수는 기록된 작업자별 합계입니다. 병렬 연산자의 실행 횟수에는 여러 작업자의 실행이 포함됩니다. 값이 빠지면 해당 합계는 미기록으로 표시합니다.",
             "비교 가능한 직렬 연산자에서 실제 평균이 예상의 10배 이상 또는 0.1배 이하이면 차이를 표시합니다. XML 계층은 실행 순서를 의미하지 않습니다.",
             "Missing Index 영향은 컴파일 시 추정치입니다. 파일만으로는 기존 인덱스 중복, 쓰기 비용과 전체 워크로드 영향을 판단할 수 없습니다."]) { Batches = batches };
    }

    private static void ReadBlock(XElement block, PlanBatch batch, List<PlanStatement> statements, CancellationToken token,
        Action<PlanStatement, string?, bool>? observeStatement, OperatorEvidencePool? evidence, bool topLevel, bool schemaObjects)
    {
        foreach (var item in block.Elements())
        {
            token.ThrowIfCancellationRequested();
            if (item.Name.Namespace != Ns || item.Name.LocalName is not
                ("StmtSimple" or "StmtCond" or "StmtCursor" or "StmtReceive" or "StmtUseDb")) continue;

            var index = batch.StatementKeys.Count + 1;
            var text = (string?)item.Attribute("StatementText");
            var statement = new PlanStatement(statements.Count + 1, batch.BatchIndex, Integer(item, "StatementId"),
                item.Name.LocalName, (string?)item.Attribute("StatementType"),
                !string.IsNullOrEmpty(text), Number(item, "StatementSubTreeCost"))
            {
                StatementKey = $"b{batch.BatchIndex}/s{index}",
                StatementIndex = index,
                XmlStatementCompId = Integer(item, "StatementCompId")
            };
            statements.Add(statement);
            batch.StatementKeys.Add(statement.StatementKey);
            observeStatement?.Invoke(statement, text, topLevel);
            ReadStatementContents(item, statement, batch, statements, token, observeStatement, evidence, schemaObjects);
        }
    }

    private static void ReadStatementContents(XElement parent, PlanStatement statement, PlanBatch batch,
        List<PlanStatement> statements, CancellationToken token, Action<PlanStatement, string?, bool>? observeStatement,
        OperatorEvidencePool? evidence, bool schemaObjects)
    {
        foreach (var child in parent.Elements())
        {
            if (child.Name.Namespace != Ns) continue;
            switch (parent.Name.LocalName, child.Name.LocalName)
            {
                case ("StmtSimple" or "StmtCond" or "StmtCursor" or "StmtReceive" or "StmtUseDb", "Warnings"):
                    ReadWarnings(child, statement, null, null);
                    break;
                case ("StmtSimple" or "Condition" or "Operation", "QueryPlan"):
                    ReadQueryPlan(child, statement, token, evidence, schemaObjects);
                    break;
                case ("Then" or "Else" or "UDF" or "StoredProc", "Statements"):
                    ReadBlock(child, batch, statements, token, observeStatement, evidence, topLevel: false, schemaObjects);
                    break;
                case ("StmtCond", "Condition" or "Then" or "Else"):
                case ("StmtCursor", "CursorPlan"):
                case ("StmtReceive", "ReceivePlan"):
                case ("CursorPlan" or "ReceivePlan", "Operation"):
                case ("StmtSimple", "UDF" or "StoredProc"):
                case ("Condition" or "Operation", "UDF"):
                    ReadStatementContents(child, statement, batch, statements, token, observeStatement, evidence, schemaObjects);
                    break;
            }
        }
    }

    private static void ReadQueryPlan(XElement element, PlanStatement statement, CancellationToken token,
        OperatorEvidencePool? evidence, bool schemaObjects)
    {
        var index = statement.QueryPlans.Count + 1;
        var time = element.Element(Ns + "QueryTimeStats");
        var degree = Integer(element, "DegreeOfParallelism");
        var effectiveDegree = Integer(element, "EffectiveDegreeOfParallelism");
        var plan = new PlanQuery($"{statement.StatementKey}/p{index}", index,
            (string?)element.Parent?.Attribute("OperationType"), Integer(element, "QueryVariantID"))
        {
            TimeStats = time is null ? null : new(CounterText(time, "CpuTime"), CounterText(time, "ElapsedTime")),
            ExclusiveProfileTimeActive = ((string?)element.Attribute("ExclusiveProfileTimeActive"))?.Trim() switch
            {
                "true" or "1" => true,
                "false" or "0" => false,
                _ => null
            },
            DegreeOfParallelism = degree,
            UnsupportedWorkerScope = (element.Attribute("DegreeOfParallelism") is not null && degree != 1) ||
                (element.Attribute("EffectiveDegreeOfParallelism") is not null && effectiveDegree != 1)
        };
        statement.QueryPlans.Add(plan);

        foreach (var warnings in element.Elements(Ns + "Warnings"))
            ReadWarnings(warnings, statement, plan, null);
        var indexEvidence = new IndexQueryEvidence(schemaObjects);
        indexEvidence.ReadSuggestions(element, statement, plan, token);
        var start = statement.Operators.Count;
        foreach (var root in element.Elements(Ns + "RelOp"))
            ReadRelOp(root, statement, plan, null, false, false, token, evidence, indexEvidence);
        // Live captures may have counters before the root reaches the end of its stream.
        plan.CompletedRuntimeEvidence = plan.TimeStats?.ElapsedTimeMs is not null && plan.RootOperatorKeys.Count == 1 &&
            AdvancedPlanDiagnostics.CompletedRoot(statement.Operators[start]);
        AdvancedPlanDiagnostics.ReadQueryRecords(element, statement, plan);
    }

    private static void ReadRelOp(XElement element, PlanStatement statement, PlanQuery plan, PlanOperator? parent,
        bool contextDependent, bool planInProgress, CancellationToken token, OperatorEvidencePool? evidence, IndexQueryEvidence indexEvidence)
    {
        token.ThrowIfCancellationRequested();
        var siblings = parent?.ChildOperatorKeys ?? plan.RootOperatorKeys;
        var op = ReadOperator(element, statement.Id, parent is null, contextDependent, planInProgress, out var rootInProgress) with
        {
            StatementKey = statement.StatementKey,
            PlanKey = plan.PlanKey,
            OperatorKey = $"{plan.PlanKey}/o{plan.OperatorKeys.Count + 1}",
            ParentOperatorKey = parent?.OperatorKey,
            Depth = parent is null ? 0 : parent.Depth + 1,
            SiblingOrder = siblings.Count + 1,
            ComparisonEvidence = evidence?.Read(element, element.Elements().Where(IsOperatorBody))
        };
        planInProgress |= rootInProgress;
        op.IndexAccess = indexEvidence.ReadAccess(element, op.Category);
        siblings.Add(op.OperatorKey);
        plan.OperatorKeys.Add(op.OperatorKey);
        statement.Operators.Add(op);
        PlanDiagnostics.ReadCardinality(statement, plan, op);
        if (op.Category is "Key Lookup" or "RID Lookup")
            AdvancedPlanDiagnostics.ReadLookup(statement, plan, op, parent, planInProgress);

        foreach (var warning in element.Elements(Ns + "Warnings"))
        {
            var start = statement.Warnings.Count;
            ReadWarnings(warning, statement, plan, op);
            for (var i = start; i < statement.Warnings.Count; i++)
                op.WarningKinds.Add(statement.Warnings[i].Kind);
        }

        if (element.Element(Ns + "OutputList") is { } output)
            ReadOperatorContent(output, statement, plan, op, planInProgress, token, evidence, indexEvidence);
        foreach (var wrapper in element.Elements().Where(IsOperatorBody))
        {
            var inputIndex = 0;
            foreach (var part in wrapper.Elements())
            {
                if (part.Name == Ns + "RelOp")
                {
                    var loopsInner = wrapper.Name == Ns + "NestedLoops" && inputIndex > 0;
                    ReadRelOp(part, statement, plan, op, contextDependent || loopsInner, planInProgress, token, evidence, indexEvidence);
                    inputIndex++;
                }
                else
                    ReadOperatorContent(part, statement, plan, op, planInProgress, token, evidence, indexEvidence);
            }
        }
    }

    // The operator body is the choice under RelOpType in the Showplan XSD.
    private static bool IsOperatorBody(XElement element) => element.Name.Namespace == Ns && element.Name.LocalName is
        "AdaptiveJoin" or "Apply" or "Assert" or "BatchHashTableBuild" or "Bitmap" or "Collapse" or "ComputeScalar"
        or "Concat" or "ConstantScan" or "ConstTableGet" or "CreateIndex" or "Delete" or "DeletedScan" or "Extension"
        or "ExternalSelect" or "ExtExtractScan" or "Filter" or "ForeignKeyReferencesCheck" or "GbAgg" or "GbApply"
        or "Generic" or "Get" or "Hash" or "IndexScan" or "InsertedScan" or "Insert" or "Join" or "LocalCube"
        or "LogRowScan" or "Merge" or "MergeInterval" or "Move" or "NestedLoops" or "OnlineIndex" or "Parallelism"
        or "ParameterTableScan" or "PrintDataflow" or "Project" or "Put" or "RemoteFetch" or "RemoteModify"
        or "RemoteQuery" or "RemoteRange" or "RemoteScan" or "RowCountSpool" or "ScalarInsert" or "Segment"
        or "Sequence" or "SequenceProject" or "SimpleUpdate" or "Sort" or "Split" or "Spool" or "StreamAggregate"
        or "Switch" or "TableScan" or "TableValuedFunction" or "Top" or "TopSort" or "Update" or "Union"
        or "UnionAll" or "WindowSpool" or "WindowAggregate" or "XcsScan";

    private static void ReadOperatorContent(XElement element, PlanStatement statement, PlanQuery plan,
        PlanOperator op, bool planInProgress, CancellationToken token, OperatorEvidencePool? evidence, IndexQueryEvidence indexEvidence)
    {
        if (element.Name.Namespace != Ns || element.Name.LocalName is "RelOp" or "InternalInfo" or "QueryPlan")
            return;

        if (element.Name.LocalName == "ScalarOperator") PlanDiagnostics.ReadScalar(element, statement, plan, op);
        foreach (var child in element.Elements())
        {
            if (child.Name == Ns + "RelOp" && element.Name == Ns + "Subquery" && element.Parent?.Name == Ns + "ScalarOperator")
                ReadRelOp(child, statement, plan, op, true, planInProgress, token, evidence, indexEvidence);
            else
                ReadOperatorContent(child, statement, plan, op, planInProgress, token, evidence, indexEvidence);
        }
    }

    private static void ReadWarnings(XElement warnings, PlanStatement statement, PlanQuery? plan, PlanOperator? op)
    {
        var output = statement.Warnings;
        PlanWarning Record(string kind) => new(op?.NodeId, kind) { PlanKey = plan?.PlanKey, OperatorKey = op?.OperatorKey };
        foreach (var flag in new[] { "NoJoinPredicate", "SpatialGuess", "UnmatchedIndexes", "FullUpdateForOnlineIndexBuild" })
            if (((string?)warnings.Attribute(flag))?.Trim() is "true" or "1") output.Add(Record(flag));
        List<PlanSpillRecord>? records = null;
        foreach (var child in warnings.Elements().Where(e => e.Name.Namespace == Ns))
        {
            output.Add(Record(child.Name.LocalName)); // Payloads can contain expressions or literal values.
            AdvancedPlanDiagnostics.ReadWarning(child, statement, plan, op);
            if (PlanDiagnostics.ReadWarning(child, statement, plan, op) is { } spill)
                (records ??= []).Add(spill);
        }
        if (records is not null) PlanDiagnostics.RecordSpill(records, statement, plan, op);
    }

    private static PlanOperator ReadOperator(XElement op, int statement, bool isRoot, bool contextDependent,
        bool planInProgress, out bool rootInProgress)
    {
        var physical = (string?)op.Attribute("PhysicalOp");
        var logical = (string?)op.Attribute("LogicalOp");
        var lookup = AdvancedPlanDiagnostics.LookupKind(op, physical, logical);
        var category = lookup ?? (physical switch
        {
            "Table Scan" or "Clustered Index Scan" or "Index Scan" or "Clustered Index Seek" or "Index Seek"
                or "Sort" or "Hash Match" or "Nested Loops" or "Merge Join"
                or "Filter" or "Compute Scalar" or "Parallelism" => physical,
            _ => "기타"
        });
        var counters = op.Elements(Ns + "RunTimeInformation").Elements(Ns + "RunTimeCountersPerThread").ToArray();
        var ambiguousWorkers = AmbiguousWorkers(counters);
        var rows = ambiguousWorkers ? null : Sum(counters, "ActualRows");
        var executions = ambiguousWorkers ? null : Sum(counters, "ActualExecutions");
        var endOfScans = ambiguousWorkers ? null : Sum(counters, "ActualEndOfScans");
        rootInProgress = isRoot && endOfScans < executions;
        var estimate = Number(op, "EstimateRows");
        var serial = ((string?)op.Attribute("Parallel"))?.Trim() is "false" or "0" && counters.Length == 1 &&
            Integer(counters[0], "Thread") == 0 && counters[0].Attribute("BrickId") is null;
        var exchange = physical == "Parallelism" || op.Element(Ns + "Parallelism") is not null;
        double? average = serial && !exchange && rows.HasValue && executions > 0
            ? (double)rows.Value / (double)executions.Value : null;

        var rebinds = Number(op, "EstimateRebinds");
        var rewinds = Number(op, "EstimateRewinds");
        var withoutRowGoal = Number(op, "EstimateRowsWithoutRowGoal");
        var actualMode = counters.Length == 1 ? (string?)counters[0].Attribute("ActualExecutionMode") : null;
        var estimatedMode = (string?)op.Attribute("EstimatedExecutionMode");
        (string? hold, string? limitation) = true switch
        {
            _ when ambiguousWorkers => ("worker-scope", "작업자 식별 누락 또는 중복"),
            _ when counters.Length == 0 || !rows.HasValue || !executions.HasValue =>
                ("missing-values", "실제 행 또는 실행 횟수 미기록"),
            _ when exchange => ("exchange", "병렬 교환 연산자"),
            _ when !serial => ("worker-scope", "직렬 단일 작업자로 확인할 수 없음"),
            _ when executions == 0 => ("zero-executions", "실행 횟수 0"),
            _ when planInProgress => ("plan-progress", "루트의 실행 완료 근거 부족"),
            _ when contextDependent => ("nested-context", "Nested Loops 내부 입력 또는 스칼라 하위 쿼리"),
            _ when rebinds > 0 || rewinds > 0 || Counter(counters[0], "ActualRebinds") > 0 ||
                Counter(counters[0], "ActualRewinds") > 0 => ("rebind", "재바인드 또는 되감기가 있는 실행"),
            _ when executions > 1 && (!isRoot || rebinds != 0 || rewinds != 0) =>
                ("repeated-executions", "반복 실행의 비교 기준 불명확"),
            _ when endOfScans < executions => ("scan-progress", "기록된 스캔 종료 횟수가 실행 횟수보다 적음"),
            _ when !(estimate > 0) => ("invalid-estimate", "양수 예상 행 수 미기록"),
            _ when withoutRowGoal.HasValue && withoutRowGoal != estimate => ("row-goal", "행 목표 적용 추정 기준 차이"),
            _ when actualMode is not (null or "Row" or "Batch") || estimatedMode is not (null or "Row" or "Batch") ||
                actualMode is not null && estimatedMode is not null && actualMode != estimatedMode =>
                ("execution-mode", "추정·실제 실행 모드 비교 기준 불명확"),
            _ => (null, null)
        };
        var ratio = limitation is null ? average / estimate : null;
        bool? review = false;
        if (ratio is double value)
            review = double.IsFinite(value) ? ReachesCardinalityThreshold(value, rows!.Value, executions!.Value, op) : null;
        if (review is null)
        {
            ratio = null;
            limitation = "비교 비율 계산 범위 초과";
            hold = "ratio-range";
        }
        return new(statement, Integer(op, "NodeId"), physical, logical, category, estimate,
            Number(op, "EstimatedTotalSubtreeCost"), counters.Length,
            rows?.ToString(CultureInfo.InvariantCulture), executions?.ToString(CultureInfo.InvariantCulture),
            (ambiguousWorkers ? null : Sum(counters, "ActualRowsRead"))?.ToString(CultureInfo.InvariantCulture), average, ratio,
            review == true)
        {
            EstimateRowsWithoutRowGoal = withoutRowGoal,
            EstimateCpu = Number(op, "EstimateCPU"),
            EstimateIo = Number(op, "EstimateIO"),
            SerialRuntime = serial && !exchange,
            ActualEndOfScans = endOfScans?.ToString(CultureInfo.InvariantCulture),
            ComparisonLimitation = limitation,
            // Preserve the legacy ratio for older excerpts and require the XSD counter for PLAN003 evidence.
            CardinalityHoldReason = hold ?? (endOfScans.HasValue ? null : "missing-end-scans"),
            WorkerCounters = counters.Select(c => new PlanWorkerCounter(Integer(c, "Thread"), Integer(c, "BrickId"),
                CounterText(c, "ActualRows"), CounterText(c, "ActualExecutions"),
                CounterText(c, "ActualRowsRead"), CounterText(c, "ActualEndOfScans"))
            {
                ExecutionMode = (string?)c.Attribute("ActualExecutionMode") is "Row" or "Batch"
                    ? (string?)c.Attribute("ActualExecutionMode") : null,
                CpuTimeMs = CounterText(c, "ActualCPUms"),
                ElapsedTimeMs = CounterText(c, "ActualElapsedms"),
                ActualLogicalReads = CounterText(c, "ActualLogicalReads"),
                ActualPhysicalReads = CounterText(c, "ActualPhysicalReads"),
                ActualReadAheads = CounterText(c, "ActualReadAheads"),
                ActualRebinds = CounterText(c, "ActualRebinds"),
                ActualRewinds = CounterText(c, "ActualRewinds"),
                ActualScans = CounterText(c, "ActualScans")
            }).ToArray()
        };
    }

    private static bool AmbiguousWorkers(XElement[] counters)
    {
        if (counters.Length < 2) return false;
        var keys = new HashSet<(int? Brick, int Thread)>();
        foreach (var counter in counters)
        {
            var brick = Integer(counter, "BrickId");
            if (Integer(counter, "Thread") is not int thread || thread < 0 ||
                (brick is null && counter.Attribute("BrickId") is not null) || !keys.Add((brick, thread)))
                return true;
        }
        return false;
    }

    private static bool? ReachesCardinalityThreshold(double ratio, decimal rows, decimal executions, XElement op)
    {
        if (Math.Abs(ratio - 10) > 1e-13 && Math.Abs(ratio - 0.1) > 1e-15)
            return ratio is >= 10 or <= 0.1;

        // Compare the XML significand and exponent exactly, including estimates near 10^-21.
        // Bound the work for extended XML numeric literals at a cutoff.
        var estimate = ((string?)op.Attribute("EstimateRows")).AsSpan().Trim();
        if (estimate.Length > 128) return null;
        var exponentIndex = estimate.IndexOfAny('e', 'E');
        var exponent = 0;
        if (exponentIndex >= 0)
        {
            if (!int.TryParse(estimate[(exponentIndex + 1)..], NumberStyles.AllowLeadingSign,
                    CultureInfo.InvariantCulture, out exponent) || exponent is < -256 or > 256)
                return null;
            estimate = estimate[..exponentIndex];
        }
        var point = estimate.IndexOf('.');
        var fractionDigits = point < 0 ? 0 : estimate.Length - point - 1;
        var digits = point < 0 ? estimate.ToString() : string.Concat(estimate[..point], estimate[(point + 1)..]);
        if (!BigInteger.TryParse(digits, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var significand))
            return null;
        var actual = new BigInteger(rows);
        var expected = significand * new BigInteger(executions);
        var scale = fractionDigits - exponent;
        if (scale > 0) actual *= BigInteger.Pow(10, scale);
        if (scale < 0) expected *= BigInteger.Pow(10, -scale);
        return actual >= 10 * expected || 10 * actual <= expected;
    }

    private static decimal? Sum(XElement[] counters, string name)
    {
        if (counters.Length == 0) return null;
        decimal sum = 0;
        foreach (var counter in counters)
        {
            var value = Counter(counter, name);
            if (!value.HasValue) return null;
            sum += value.Value;
        }
        return sum;
    }

    private static ulong? Counter(XElement element, string name) =>
        ulong.TryParse(((string?)element.Attribute(name))?.Trim(), NumberStyles.AllowLeadingSign,
            CultureInfo.InvariantCulture, out var value) ? value : null;

    internal static string? CounterText(XElement element, string name) =>
        Counter(element, name)?.ToString(CultureInfo.InvariantCulture);

    private static int? Integer(XElement element, string name) =>
        int.TryParse((string?)element.Attribute(name), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value : null;

    private static double? Number(XElement element, string name) =>
        double.TryParse((string?)element.Attribute(name), NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
            && double.IsFinite(value) && value >= 0 ? value : null;
}
