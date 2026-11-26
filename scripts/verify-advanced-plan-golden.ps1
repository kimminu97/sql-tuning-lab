[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PublicDirectory,
    [Parameter(Mandatory)][string]$Schema2022,
    [Parameter(Mandatory)][string]$Schema2012,
    [string]$CoreAssembly = (Join-Path $PSScriptRoot '../backend/SqlTuningLab.Core/bin/Debug/net10.0/SqlTuningLab.Core.dll')
)

$ErrorActionPreference = 'Stop'
$namespace = 'http://schemas.microsoft.com/sqlserver/2004/07/showplan'
function Open-ValidatedPlan([string]$path, [string]$schema) {
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 10MB
    $settings.Schemas.XmlResolver = $null
    $null = $settings.Schemas.Add($namespace, (Resolve-Path -LiteralPath $schema).Path)
    $settings.ValidationType = [Xml.ValidationType]::Schema
    $reader = [Xml.XmlReader]::Create($path, $settings)
    try {
        $document = [Xml.XmlDocument]::new()
        $document.XmlResolver = $null
        $document.Load($reader)
        return ,$document
    } finally { $reader.Dispose() }
}

function Compare-Records($expected, $actual, [string]$case, [string]$category) {
    $left = @($expected | Sort-Object)
    $right = @($actual | Sort-Object)
    if ($left.Count -ne $right.Count -or ($left -join [char]10) -cne ($right -join [char]10)) {
        if ($category -in 'QueryPlan time fields', 'estimated operator costs', 'privacy-safe runtime fields') {
            Compare-Object $left $right -CaseSensitive | Select-Object -First 8 | Out-Host
        }
        throw "Independent record comparison failed for $case / $category."
    }
}

function Record-Key($fields) {
    ($fields | ForEach-Object { if ($null -eq $_ -or ($_ -is [string] -and $_ -eq '')) { '<missing>' } else { [string]$_ } }) -join '|'
}

$core = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $CoreAssembly).Path)
$parser = $core.GetType('SqlTuningLab.Core.ExecutionPlans.ShowplanParser').GetMethod(
    'Parse', [type[]]@([IO.MemoryStream], [Threading.CancellationToken]))
$publicNames = 'utf16-Compare1_Plan1_Slow', 'utf16-Compare1_Plan2_Fast', 'utf16-parallel-skew', 'key_lookup_plan',
    'row_goal_plan', 'excellent-parallel-spill', 'exec_stored_procedure_plan', 'pspo-example',
    'outer_reference_function_self_join_plan', 'missing-join-predicate'
$fixtureDirectory = Join-Path $PSScriptRoot '../backend/SqlTuningLab.Tests/Fixtures/Showplan'
$paths = @(foreach ($name in $publicNames) { Join-Path $PublicDirectory "$name.sqlplan" })
$paths += Join-Path $fixtureDirectory 'advanced-before-2022.sqlplan'
$paths += Join-Path $fixtureDirectory 'advanced-after-2022.sqlplan'
$paths += Join-Path $fixtureDirectory 'diagnostics-2012.sqlplan'
$paths += Join-Path $fixtureDirectory 'diagnostics-2022.sqlplan'
$paths += Join-Path $fixtureDirectory 'bottleneck-2022.sqlplan'
$paths += Join-Path $fixtureDirectory 'index-candidates-2022.sqlplan'
$workerNames = 'Thread', 'BrickId', 'ActualExecutionMode', 'ActualCPUms', 'ActualElapsedms', 'ActualLogicalReads',
    'ActualPhysicalReads', 'ActualReadAheads', 'ActualRows', 'ActualRowsRead', 'ActualExecutions',
    'ActualEndOfScans', 'ActualRebinds', 'ActualRewinds'
$workerProperties = 'Thread', 'BrickId', 'ExecutionMode', 'CpuTimeMs', 'ElapsedTimeMs', 'ActualLogicalReads',
    'ActualPhysicalReads', 'ActualReadAheads', 'ActualRows', 'ActualRowsRead', 'ActualExecutions',
    'ActualEndOfScans', 'ActualRebinds', 'ActualRewinds'

function Convert-CostRecord([string]$record) {
    $fields = $record.Split('|')
    Record-Key @($fields[0]; foreach ($field in $fields[1..2]) {
        if ($field -ne '<missing>') { [double]::Parse($field, [Globalization.CultureInfo]::InvariantCulture).ToString('R', [Globalization.CultureInfo]::InvariantCulture) }
        else { $null }
    })
}
$memoryFields = 'SerialRequiredMemory', 'SerialDesiredMemory', 'RequiredMemory', 'DesiredMemory', 'RequestedMemory',
    'GrantedMemory', 'MaxUsedMemory', 'GrantWaitTime', 'MaxQueryMemory', 'LastRequestedMemory'
$lookupFields = 'ActualExecutions', 'ActualRows', 'ActualRowsRead', 'ActualLogicalReads', 'ActualPhysicalReads', 'ActualReadAheads'
$warningValues = @{ 'Excessive Grant' = 'excessive-grant'; 'Used More Than Granted' = 'used-more-than-granted'; 'Grant Increase' = 'grant-increase' }

foreach ($path in $paths) {
    $absolute = (Resolve-Path -LiteralPath $path).Path
    $name = [IO.Path]::GetFileNameWithoutExtension($absolute)
    $xml = Open-ValidatedPlan $absolute $(if ($name -eq 'diagnostics-2012') { $Schema2012 } else { $Schema2022 })
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('p', $namespace)
    $stream = [IO.MemoryStream]::new([IO.File]::ReadAllBytes($absolute), $false)
    try { $read = $parser.Invoke($null, @($stream, [Threading.CancellationToken]::None)) }
    finally { $stream.Dispose() }
    $items = @($read.Statements | ForEach-Object Diagnostics)

    # Public captures supply the recorded fields. Synthetic frontend cases define independent expected ranks.
    $xmlPlans = @($xml.SelectNodes('//p:QueryPlan', $ns))
    $readPlans = @($read.Statements | ForEach-Object QueryPlans)
    Compare-Records @($xmlPlans | ForEach-Object {
        $profile = $_.GetAttribute('ExclusiveProfileTimeActive')
        if ($profile -in '1','true') { $profile = 'True' }
        elseif ($profile -in '0','false') { $profile = 'False' }
        $timing = $_.SelectSingleNode('p:QueryTimeStats', $ns)
        Record-Key @($profile, $_.GetAttribute('DegreeOfParallelism'),
            $(if ($timing) { $timing.GetAttribute('CpuTime') }), $(if ($timing) { $timing.GetAttribute('ElapsedTime') }))
    }) @($readPlans | ForEach-Object {
        Record-Key @($_.ExclusiveProfileTimeActive, $_.DegreeOfParallelism, $_.TimeStats.CpuTimeMs, $_.TimeStats.ElapsedTimeMs)
    }) $name 'QueryPlan time fields'


    # Compare original scoped group and column order without printing identifying XML data.
    $missingGroups = 0
    $missingSuggestions = 0
    for ($p = 0; $p -lt $xmlPlans.Count; $p++) {
        $expectedGroups = @($xmlPlans[$p].SelectNodes('p:MissingIndexes/p:MissingIndexGroup', $ns))
        $actualGroups = @($readPlans[$p].MissingIndexGroups | Where-Object { $null -ne $_ })
        if ($actualGroups.Count -ne $expectedGroups.Count) { throw "Missing Index group count mismatch: $name." }
        $scoped = @($read.Statements | ForEach-Object MissingIndexes | Where-Object { $_.Review.PlanKey -eq $readPlans[$p].PlanKey })
        $cursor = 0
        for ($g = 0; $g -lt $expectedGroups.Count; $g++) {
            $expected = $expectedGroups[$g]
            $actual = $actualGroups[$g]
            $rows = @($expected.SelectNodes('p:MissingIndex', $ns))
            if ($rows.Count -ne $actual.SuggestionCount -or
                $actual.Impact -ne [double]::Parse($expected.GetAttribute('Impact'), [Globalization.CultureInfo]::InvariantCulture)) {
                throw "Missing Index group records differ: $name."
            }
            for ($i = 0; $i -lt $rows.Count; $i++) {
                $source = $rows[$i]
                $item = $scoped[$cursor++]
                if ($item.Review.GroupKey -cne $actual.GroupKey -or $item.Review.SuggestionIndex -ne $i + 1 -or
                    $source.GetAttribute('Database') -cne $item.Database -or $source.GetAttribute('Schema') -cne $item.Schema -or
                    $source.GetAttribute('Table') -cne $item.Table) { throw "Missing Index source scope mismatch: $name." }
                $roles = @($source.SelectNodes('p:ColumnGroup', $ns))
                if ($roles.Count -ne $item.Review.ColumnGroups.Count) { throw "Missing Index role count mismatch: $name." }
                for ($j = 0; $j -lt $roles.Count; $j++) {
                    $expectedRole = $roles[$j]
                    $parsedRole = $item.Review.ColumnGroups[$j]
                    $columns = @($expectedRole.SelectNodes('p:Column', $ns))
                    if ($expectedRole.GetAttribute('Usage') -cne $parsedRole.Usage -or $columns.Count -ne $parsedRole.Columns.Count) {
                        throw "Missing Index role mismatch: $name."
                    }
                    for ($c = 0; $c -lt $columns.Count; $c++) {
                        if ($columns[$c].GetAttribute('Name') -cne $parsedRole.Columns[$c].Name -or
                            [int]$columns[$c].GetAttribute('ColumnId') -ne $parsedRole.Columns[$c].ColumnId) {
                            throw "Missing Index column or order mismatch: $name."
                        }
                    }
                }
            }
            $missingGroups++
        }
        if ($scoped.Count -ne $cursor) { throw "Missing Index proposal count mismatch: $name." }
        $missingSuggestions += $cursor
    }
    Write-Host "Missing Index fields verified: $name ($missingGroups groups, $missingSuggestions proposals)"

    $xmlOps = @($xml.SelectNodes('//p:QueryPlan//p:RelOp', $ns))
    $readOps = @($read.Statements | ForEach-Object Operators)
    Compare-Records @($xmlOps | ForEach-Object {
        Record-Key @($_.GetAttribute('NodeId'), $_.GetAttribute('EstimateCPU'), $_.GetAttribute('EstimateIO')) # XSD double lexical forms normalized below
    } | ForEach-Object { Convert-CostRecord $_ }) @($readOps | ForEach-Object {
        Record-Key @($_.NodeId, $(if ($null -ne $_.EstimateCpu) { $_.EstimateCpu.ToString('R', [Globalization.CultureInfo]::InvariantCulture) }),
            $(if ($null -ne $_.EstimateIo) { $_.EstimateIo.ToString('R', [Globalization.CultureInfo]::InvariantCulture) }))
    } | ForEach-Object { Convert-CostRecord $_ }) $name 'estimated operator costs'

    $xmlWorkers = @($xml.SelectNodes('//p:RelOp/p:RunTimeInformation/p:RunTimeCountersPerThread', $ns))
    $actualWorkers = @($readOps | ForEach-Object WorkerCounters)
    Compare-Records @($xmlWorkers | ForEach-Object {
        $worker = $_
        Record-Key @($worker.ParentNode.ParentNode.GetAttribute('NodeId'); $workerNames | ForEach-Object { $worker.GetAttribute($_) })
    }) @($readOps | ForEach-Object {
        $op = $_
        foreach ($worker in $op.WorkerCounters) { Record-Key @($op.NodeId; $workerProperties | ForEach-Object { $worker.$_ }) }
    }) $name 'privacy-safe runtime fields'
    Write-Host "Bottleneck fields verified: $name ($($xmlPlans.Count) plans, $($xmlOps.Count) operators, $($actualWorkers.Count) workers)"


    $grants = @($xml.SelectNodes('//p:QueryPlan/p:MemoryGrantInfo', $ns))
    $expected = @($grants | ForEach-Object { $node = $_; Record-Key @($memoryFields | ForEach-Object { $node.GetAttribute($_) }) })
    $actual = @($items | Where-Object EvidenceType -eq 'memory-grant' | ForEach-Object {
        $metric = $_.MemoryGrant.RecordedMetrics
        Record-Key @($memoryFields | ForEach-Object { $metric[$_] })
    })
    Compare-Records $expected $actual $name 'memory metrics'
    $memoryWarnings = @($xml.SelectNodes('//p:Warnings/p:MemoryGrantWarning', $ns))
    $expected = @($memoryWarnings | ForEach-Object { $warningValues[$_.GetAttribute('GrantWarningKind')] })
    $actual = @($items | Where-Object { $_.RuleId -eq 'PLAN004' -and $_.EvidenceType -eq 'xml-warning' } |
        ForEach-Object { $_.MemoryGrant.WarningKind })
    Compare-Records $expected $actual $name 'memory warnings'

    $keyNodes = @($xml.SelectNodes("//p:RelOp[@LogicalOp='Key Lookup' or @PhysicalOp='Key Lookup' or (@PhysicalOp='Clustered Index Seek' and p:IndexScan[@Lookup='1' or @Lookup='true'])]", $ns))
    $ridNodes = @($xml.SelectNodes("//p:RelOp[@LogicalOp='RID Lookup' or @PhysicalOp='RID Lookup']", $ns))
    foreach ($kind in @('Key Lookup', 'RID Lookup')) {
        $source = if ($kind -eq 'Key Lookup') { $keyNodes } else { $ridNodes }
        $expected = @($source | ForEach-Object {
            $worker = $_.SelectNodes('p:RunTimeInformation/p:RunTimeCountersPerThread', $ns)
            if ($_.GetAttribute('Parallel') -cin @('0', 'false') -and $worker.Count -eq 1 -and
                $worker[0].GetAttribute('Thread') -eq '0' -and !$worker[0].HasAttribute('BrickId')) {
                Record-Key @($lookupFields | ForEach-Object { $worker[0].GetAttribute($_) })
            } else { Record-Key @($null, $null, $null, $null, $null, $null) }
        })
        $actual = @($items | Where-Object { $_.Lookup -and $_.Lookup.Kind -eq $kind } | ForEach-Object {
            $lookup = $_.Lookup
            Record-Key @($lookup.Executions, $lookup.Rows, $lookup.RowsRead, $lookup.LogicalReads, $lookup.PhysicalReads, $lookup.ReadAheads)
        })
        Compare-Records $expected $actual $name $kind
    }

    $usages = @($xml.SelectNodes('//p:QueryPlan/p:OptimizerStatsUsage', $ns))
    $statWarnings = @($xml.SelectNodes('//p:Warnings/p:ColumnsWithNoStatistics | //p:Warnings/p:ColumnsWithStaleStatistics', $ns))
    $expected = @($statWarnings | ForEach-Object { Record-Key @($_.LocalName, $_.SelectNodes('p:ColumnReference', $ns).Count) })
    $actual = @($items | Where-Object { $_.Statistics -and $_.Statistics.WarningKind } | ForEach-Object {
        Record-Key @($_.Statistics.WarningKind, $_.Statistics.ColumnCount)
    })
    Compare-Records $expected $actual $name 'statistics warnings'
    $expected = @($usages | ForEach-Object {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $records = @(foreach ($entry in $_.SelectNodes('p:StatisticsInfo', $ns)) {
            $identity = @('Database','Schema','Table','Statistics' | ForEach-Object { $entry.GetAttribute($_) })
            $values = @('ModificationCount','SamplingPercent','LastUpdate' | ForEach-Object { $entry.GetAttribute($_) })
            if ($identity -contains '' -or $seen.Add((ConvertTo-Json -Compress -InputObject ($identity + $values)))) {
                Record-Key @($values[0], ([double]::Parse($values[1], [Globalization.CultureInfo]::InvariantCulture)).ToString([Globalization.CultureInfo]::InvariantCulture), $values[2])
            }
        })
        $records.Count
        $records | Sort-Object
    })
    $actual = @($items | Where-Object EvidenceType -eq 'statistics-usage' | ForEach-Object {
        $_.Statistics.Records.Count
        foreach ($record in $_.Statistics.Records) {
            Record-Key @($record.ModificationCount, $record.SamplingPercent, $record.LastUpdate)
        }
    })
    Compare-Records $expected $actual $name 'statistics use'

    [pscustomobject]@{ Case = $name; Grants = $grants.Count; MemoryWarnings = $memoryWarnings.Count;
        KeyLookups = $keyNodes.Count; RidLookups = $ridNodes.Count; StatsPlans = $usages.Count; StatsWarnings = $statWarnings.Count;
        Feedback = @($grants | Where-Object { $_.HasAttribute('IsMemoryGrantFeedbackAdjusted') }).Count;
        Plans = $xml.SelectNodes('//p:QueryPlan', $ns).Count; RelOps = $xml.SelectNodes('//p:RelOp', $ns).Count;
        MemoryNegativeWarnings = $xml.SelectNodes('//p:Warnings[not(p:MemoryGrantWarning)]', $ns).Count;
        StatsNegativeWarnings = $xml.SelectNodes('//p:Warnings[not(p:ColumnsWithNoStatistics or p:ColumnsWithStaleStatistics)]', $ns).Count }
}
