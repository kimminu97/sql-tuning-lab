[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PublicDirectory,
    [Parameter(Mandatory)][string]$Schema2022,
    [Parameter(Mandatory)][string]$Schema2012,
    [string]$CoreAssembly = (Join-Path $PSScriptRoot '../backend/SqlTuningLab.Core/bin/Debug/net10.0/SqlTuningLab.Core.dll')
)

$ErrorActionPreference = 'Stop'
$namespace = 'http://schemas.microsoft.com/sqlserver/2004/07/showplan'
$statementTypes = 'self::p:StmtSimple or self::p:StmtCond or self::p:StmtCursor or self::p:StmtReceive or self::p:StmtUseDb'
$spillFields = @{
    SpillOccurred = @()
    SpillToTempDb = @('SpillLevel', 'SpilledThreadCount')
    SortSpillDetails = @('GrantedMemoryKb', 'UsedMemoryKb', 'ReadsFromTempDb', 'WritesToTempDb')
    HashSpillDetails = @('GrantedMemoryKb', 'UsedMemoryKb', 'ReadsFromTempDb', 'WritesToTempDb')
    ExchangeSpillDetails = @('WritesToTempDb')
}

function Open-Showplan([string]$path, [string]$schema) {
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 10MB
    $settings.Schemas.XmlResolver = $null
    $null = $settings.Schemas.Add($namespace, (Resolve-Path -LiteralPath $schema).Path)
    $settings.ValidationType = [Xml.ValidationType]::Schema
    $reader = [Xml.XmlReader]::Create((Resolve-Path -LiteralPath $path).Path, $settings)
    try {
        $document = [Xml.XmlDocument]::new()
        $document.XmlResolver = $null
        $document.Load($reader)
        return ,$document
    } finally { $reader.Dispose() }
}

function Number([Xml.XmlElement]$node, [string]$name) {
    if ($node.HasAttribute($name)) { return [decimal]::Parse($node.GetAttribute($name), [Globalization.NumberStyles]::Float,
        [Globalization.CultureInfo]::InvariantCulture) }
    return $null
}

function Review-Rows([Xml.XmlElement]$op, $ns) {
    $worker = @($op.SelectNodes('./p:RunTimeInformation/p:RunTimeCountersPerThread', $ns))
    if (!$worker.Count -or @($worker | Where-Object { !$_.HasAttribute('ActualRows') -or !$_.HasAttribute('ActualExecutions') }).Count) {
        return 'missing-values'
    }
    if ($op.PhysicalOp -eq 'Parallelism' -or $op.SelectSingleNode('./p:Parallelism', $ns)) { return 'exchange' }
    $one = $worker[0]
    if ($worker.Count -ne 1 -or $op.Parallel -notin 'false', '0' -or $one.Thread -ne '0' -or $one.HasAttribute('BrickId')) {
        return 'worker-scope'
    }
    $exec = Number $one ActualExecutions
    if ($exec -eq 0) { return 'zero-executions' }
    if ($op.SelectSingleNode('ancestor::p:Subquery', $ns)) { return 'nested-context' }
    foreach ($branch in @($op) + @($op.SelectNodes('ancestor::p:RelOp', $ns))) {
        if ($branch.ParentNode.LocalName -eq 'NestedLoops' -and $branch.SelectSingleNode('preceding-sibling::p:RelOp', $ns)) {
            return 'nested-context'
        }
    }
    if ((Number $op EstimateRebinds) -gt 0 -or (Number $op EstimateRewinds) -gt 0 -or
        (Number $one ActualRebinds) -gt 0 -or (Number $one ActualRewinds) -gt 0) { return 'rebind' }
    if ($exec -gt 1 -and ($op.ParentNode.LocalName -ne 'QueryPlan' -or (Number $op EstimateRebinds) -ne 0 -or
        (Number $op EstimateRewinds) -ne 0)) { return 'repeated-executions' }
    $scans = Number $one ActualEndOfScans
    if ($null -ne $scans -and $scans -lt $exec) { return 'scan-progress' }
    $estimate = Number $op EstimateRows
    if (!($estimate -gt 0)) { return 'invalid-estimate' }
    if ($op.HasAttribute('EstimateRowsWithoutRowGoal') -and (Number $op EstimateRowsWithoutRowGoal) -ne $estimate) { return 'row-goal' }
    if ($op.EstimatedExecutionMode -and $one.ActualExecutionMode -and $op.EstimatedExecutionMode -ne $one.ActualExecutionMode) {
        return 'execution-mode'
    }
    if ($null -eq $scans) { return 'missing-end-scans' }
    $actual = Number $one ActualRows
    # Cross multiplication gives the threshold decision independently of the displayed IEEE ratio.
    $expectedTotal = $estimate * $exec
    if ($actual -ge 10 * $expectedTotal -or 10 * $actual -le $expectedTotal) { return 'signal' }
    return 'within'
}

function Assert-EqualSet($expected, $actual, [string]$label) {
    if ((@($expected | Sort-Object) -join "`n") -cne (@($actual | Sort-Object) -join "`n")) {
        $diff = Compare-Object @($expected) @($actual) -CaseSensitive | Select-Object -First 8
        throw "$label mismatch: $($diff | ConvertTo-Json -Compress)"
    }
}

function Sum-Recorded($workers, [string]$name) {
    if (!$workers.Count) { return $null }
    $sum = [decimal]0
    foreach ($worker in $workers) {
        if (!$worker.HasAttribute($name)) { return $null }
        $sum += Number $worker $name
    }
    return $sum.ToString([Globalization.CultureInfo]::InvariantCulture)
}

function Read-Warnings([Xml.XmlElement]$owner, [string]$scope, $ns) {
    foreach ($warning in $owner.SelectNodes('./p:Warnings/p:PlanAffectingConvert', $ns)) {
        "PLAN001|$scope|xml-warning|$($warning.ConvertIssue)"
    }
    foreach ($warnings in $owner.SelectNodes('./p:Warnings', $ns)) {
        $records = @(
            foreach ($record in $warnings.ChildNodes) {
                if ($record.NamespaceURI -ne $namespace -or !$spillFields.ContainsKey($record.LocalName)) { continue }
                $fields = foreach ($attribute in $spillFields[$record.LocalName] | Sort-Object) {
                    if ($record.HasAttribute($attribute)) { "$attribute=$($record.GetAttribute($attribute))" }
                }
                "$($record.LocalName):$($fields -join ',')"
            }
        )
        if ($records.Count) { "PLAN002|$scope|xml-warning|$($records -join ';')" }
    }
}

function Describe-Diagnostic($item) {
    if ($item.IsPerformanceMeasured) { throw 'A diagnosis incorrectly claims measured impact.' }
    $evidence = switch ($item.RuleId) {
        PLAN001 { if ($item.ConvertIssue) { $item.ConvertIssue } else { $item.ScalarSource } }
        PLAN002 {
            $records = foreach ($record in $item.SpillRecords) {
                "$($record.Kind):$(($record.Counters.Keys | Sort-Object | ForEach-Object { "$_=$($record.Counters[$_])" }) -join ',')"
            }
            $records -join ';'
        }
        PLAN003 { "$($item.Cardinality.ActualRows)" }
    }
    "$($item.RuleId)|$($item.StatementKey)|$($item.PlanKey)|$($item.OperatorKey)|$($item.EvidenceType)|$evidence"
}

$core = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $CoreAssembly).Path)
$parser = $core.GetType('SqlTuningLab.Core.ExecutionPlans.ShowplanParser').GetMethod(
    'Parse', [type[]]@([IO.MemoryStream], [Threading.CancellationToken]))
$files = 'utf16-Compare1_Plan1_Slow', 'utf16-Compare1_Plan2_Fast', 'utf16-parallel-skew', 'key_lookup_plan',
    'row_goal_plan', 'excellent-parallel-spill', 'exec_stored_procedure_plan', 'pspo-example',
    'outer_reference_function_self_join_plan', 'missing-join-predicate'
$inputs = @(foreach ($name in $files) {
    @{ name = $name; path = Join-Path $PublicDirectory "$name.sqlplan"; kind = 'public'; schema = $Schema2022 }
})
$fixtureDirectory = Join-Path $PSScriptRoot '../backend/SqlTuningLab.Tests/Fixtures/Showplan'
$inputs += @{ name = 'diagnostics-2012'; path = Join-Path $fixtureDirectory 'diagnostics-2012.sqlplan'; kind = 'synthetic'; schema = $Schema2012 }
$inputs += @{ name = 'diagnostics-2022'; path = Join-Path $fixtureDirectory 'diagnostics-2022.sqlplan'; kind = 'synthetic'; schema = $Schema2022 }

$results = foreach ($inputFile in $inputs) {
    $xml = Open-Showplan $inputFile.path $inputFile.schema
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('p', $namespace)
    $bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $inputFile.path).Path)
    $stream = [IO.MemoryStream]::new($bytes)
    try { $actual = $parser.Invoke($null, @($stream, [Threading.CancellationToken]::None)) } finally { $stream.Dispose() }

    $holds = [ordered]@{}
    $positions = @{}
    $rowEvidence = @{}
    $expectedKeys = [Collections.Generic.List[string]]::new()
    $statementKeys = [Collections.Generic.List[string]]::new()
    $scopeTotals = [Collections.Generic.List[object]]::new()
    $batchIndex = 0
    $runtimeWorkers = 0
    $scopeCount = 0
    $scopesWith = @{ PLAN001 = 0; PLAN002 = 0 }
    $signalCount = 0
    $expected = @(foreach ($batch in $xml.SelectNodes('/p:ShowPlanXML/p:BatchSequence/p:Batch', $ns)) {
        $batchIndex++
        $statementIndex = 0
        foreach ($statement in $batch.SelectNodes(".//p:Statements/*[($statementTypes) and not(ancestor::p:InternalInfo)]", $ns)) {
            $statementIndex++
            $statementKey = "b$batchIndex/s$statementIndex"
            $statementKeys.Add($statementKey)
            $planIndex = 0
            foreach ($query in $statement.SelectNodes('.//p:QueryPlan[not(ancestor::p:InternalInfo)]', $ns)) {
                $owner = $query.SelectSingleNode("ancestor::*[$statementTypes][1]", $ns)
                if (![object]::ReferenceEquals($owner, $statement)) { continue }
                $planIndex++
                $planKey = "$statementKey/p$planIndex"
                $queryEntries = @(Read-Warnings $query "$statementKey|$planKey|" $ns)
                $scopeCount++
                foreach ($rule in 'PLAN001','PLAN002') { if ($queryEntries -like "$rule|*") { $scopesWith[$rule]++ } }
                $relIndex = 0
                $queryEntries += @(foreach ($op in $query.SelectNodes('.//p:RelOp[not(ancestor::p:InternalInfo)]', $ns)) {
                    if (![object]::ReferenceEquals($op.SelectSingleNode('ancestor::p:QueryPlan[1]', $ns), $query)) { continue }
                    $relIndex++
                    $opKey = "$planKey/o$relIndex"
                    $scopeCount++
                    $expectedKeys.Add($opKey)
                    $positions[$opKey] = $op
                    $scope = "$statementKey|$planKey|$opKey"
                    $entries = @(Read-Warnings $op $scope $ns)
                    $entries += @(foreach ($scalar in $op.SelectNodes('.//p:ScalarOperator/p:Convert[not(ancestor::p:InternalInfo)]', $ns)) {
                        if ([object]::ReferenceEquals($scalar.SelectSingleNode('ancestor::p:RelOp[1]', $ns), $op) -and
                            $scalar.Implicit -in 'true','1') { "PLAN001|$scope|scalar-expression|convert-attribute" }
                    })
                    foreach ($rule in 'PLAN001','PLAN002') { if ($entries -like "$rule|*") { $scopesWith[$rule]++ } }
                    $runtimeWorkers += $op.SelectNodes('./p:RunTimeInformation/p:RunTimeCountersPerThread', $ns).Count
                    $row = Review-Rows $op $ns
                    if ($row -eq 'signal') {
                        $signalCount++
                        $worker = $op.SelectSingleNode('./p:RunTimeInformation/p:RunTimeCountersPerThread', $ns)
                        $entries += "PLAN003|$scope|runtime-cardinality|$($worker.ActualRows)"
                        $rowEvidence[$opKey] = @{
                            estimate = Number $op EstimateRows
                            average = (Number $worker ActualRows) / (Number $worker ActualExecutions)
                        }
                    } elseif ($row -ne 'within') { $holds[$opKey] = $row }
                    $entries
                })
                $scopeTotals.Add([pscustomobject]@{
                    planKey = $planKey; operators = $relIndex
                    PLAN001 = @($queryEntries -like 'PLAN001|*').Count
                    PLAN002 = @($queryEntries -like 'PLAN002|*').Count
                    PLAN003 = @($queryEntries -like 'PLAN003|*').Count
                })
                $queryEntries
            }
        }
    })
    $findings = @($actual.Statements | ForEach-Object Diagnostics)
    $operators = @($actual.Statements | ForEach-Object Operators)
    Assert-EqualSet $statementKeys @($actual.Statements.StatementKey) ($inputFile.name + ' Statement identity')
    Assert-EqualSet @($scopeTotals.planKey) @($actual.Statements | ForEach-Object QueryPlans | ForEach-Object PlanKey) ($inputFile.name + ' QueryPlan identity')
    Assert-EqualSet $expectedKeys @($operators.OperatorKey) ($inputFile.name + ' RelOp identity')
    # PLAN004~006 have independent expectations in verify-advanced-plan-golden.ps1.
    $legacyFindings = @($findings | Where-Object RuleId -in @('PLAN001','PLAN002','PLAN003'))
    Assert-EqualSet @($expected) @($legacyFindings | ForEach-Object { Describe-Diagnostic $_ }) ($inputFile.name + ' evidence')
    Assert-EqualSet @($holds.Keys | ForEach-Object { "$_|$($holds[$_])" }) @($operators | Where-Object CardinalityHoldReason |
        ForEach-Object { "$($_.OperatorKey)|$($_.CardinalityHoldReason)" }) ($inputFile.name + ' holds')
    if (@($findings.DiagnosticId | Sort-Object -Unique).Count -ne $findings.Count) { throw 'Duplicate diagnosis ID' }
    if (($runtimeWorkers -gt 0) -ne ($actual.PlanInformation.RuntimeStatus -eq 'present')) { throw 'Runtime status mismatch' }
    foreach ($op in $operators) {
        $xmlOp = $positions[$op.OperatorKey]
        $workers = @($xmlOp.SelectNodes('./p:RunTimeInformation/p:RunTimeCountersPerThread', $ns))
        if ($workers.Count -ne $op.CounterCount) { throw "Worker count mismatch at $($op.OperatorKey)" }
        foreach ($field in 'ActualRows','ActualExecutions','ActualRowsRead','ActualEndOfScans') {
            if ((Sum-Recorded $workers $field) -cne $op.$field) { throw "Counter $field mismatch at $($op.OperatorKey)" }
        }
    }
    foreach ($diagnosis in $findings | Where-Object RuleId -eq 'PLAN003') {
        $numbers = $rowEvidence[$diagnosis.OperatorKey]
        $expectedRatio = $numbers.average / $numbers.estimate
        $observed = $diagnosis.Cardinality
        if ([double]$numbers.estimate -ne $observed.EstimatedRowsPerExecution -or
            [Math]::Abs([double]$numbers.average - $observed.ActualRowsPerExecution) -gt 1e-10 -or
            [Math]::Abs([double]$expectedRatio - $observed.ActualToEstimatedRatio) -gt 1e-10) {
            throw "Row evidence mismatch at $($diagnosis.OperatorKey)"
        }
    }
    [pscustomobject]@{
        caseId = $inputFile.name; source = $inputFile.kind; build = $xml.DocumentElement.GetAttribute('Build')
        version = $xml.DocumentElement.GetAttribute('Version'); statements = $actual.Statements.Count
        operators = $operators.Count; runtimeWorkers = $runtimeWorkers; scopes = $scopeTotals
        convertWarning = @($expected -like 'PLAN001|*|xml-warning|*').Count
        convertExpression = @($expected -like 'PLAN001|*|scalar-expression|*').Count
        spill = @($expected -like 'PLAN002|*').Count; cardinality = $signalCount
        negative001 = $scopeCount - $scopesWith.PLAN001; negative002 = $scopeCount - $scopesWith.PLAN002
        negative003 = $operators.Count - $signalCount - $holds.Count; held003 = $holds.Count
    }
}
$comparison = $core.GetType('SqlTuningLab.Core.ExecutionPlans.PlanComparisonInput')
$read = $comparison.GetMethod('Read')
$publicPair = @($inputs | Where-Object name -in $files[0], $files[1])
$sourceTexts = @(
    foreach ($entry in $publicPair) {
        $xml = Open-Showplan $entry.path $Schema2022
        $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('p', $namespace)
        $stmt = $xml.SelectNodes('/p:ShowPlanXML/p:BatchSequence/p:Batch/p:Statements/p:StmtSimple', $ns)
        if ($stmt.Count -ne 1) { throw 'The public pair needs a new Statement expectation.' }
        $stmt[0].GetAttribute('StatementText')
    }
)
if ($sourceTexts.Count -ne 2 -or !$sourceTexts[0] -or !$sourceTexts[1] -or $sourceTexts[0] -ceq $sourceTexts[1]) {
    throw 'Expected two different, nonempty Statement texts in the public comparison pair.'
}
$comparisonInputs = @(
    foreach ($entry in $publicPair) {
        $stream = [IO.MemoryStream]::new([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $entry.path).Path))
        try { $read.Invoke($null, @($stream, [Threading.CancellationToken]::None, $null)) } finally { $stream.Dispose() }
    }
)
$matches = $comparisonInputs[0].CompareWith($comparisonInputs[1]).StatementMatches
if ($matches.Count -ne 1 -or $matches[0].BeforeStatementKey -ne 'b1/s1' -or $matches[0].AfterStatementKey -or
    $matches[0].Status -ne 'unlinked' -or $matches[0].Reason -ne 'different-text') {
    throw 'The public comparison pair was unexpectedly linked.'
}
Write-Verbose 'Microsoft Slow/Fast public pair: Statement texts independently differ and require user selection.'
$results | ConvertTo-Json -Depth 8
