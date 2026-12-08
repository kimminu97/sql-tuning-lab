[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SchemaDirectory,
    [string]$PublicDirectory,
    [string]$CoreAssembly = (Join-Path $PSScriptRoot '../backend/SqlTuningLab.Core/bin/Debug/net10.0/SqlTuningLab.Core.dll')
)

$ErrorActionPreference = 'Stop'
$namespace = 'http://schemas.microsoft.com/sqlserver/2004/07/showplan'
$schemas = @{ 11 = '2012'; 13 = '2016sp1'; 14 = '2017'; 15 = '2019'; 16 = '2022'; 17 = '2022' }
$core = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $CoreAssembly).Path)
$parse = $core.GetType('SqlTuningLab.Core.ExecutionPlans.ShowplanParser').GetMethod(
    'Parse', [type[]]@([IO.MemoryStream], [Threading.CancellationToken]))

function Read-Document([string]$Path, [string]$Schema) {
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 10MB
    if ($Schema) {
        $settings.Schemas.XmlResolver = $null
        $null = $settings.Schemas.Add($namespace, $Schema)
        $settings.ValidationType = [Xml.ValidationType]::Schema
    }
    $reader = [Xml.XmlReader]::Create($Path, $settings)
    try {
        $doc = [Xml.XmlDocument]::new()
        $doc.XmlResolver = $null
        $doc.Load($reader)
        return ,$doc
    } finally { $reader.Dispose() }
}

function Assert-Exact($Expected, $Actual, [string]$Check) {
    if ((@($Expected) -join [char]10) -cne (@($Actual) -join [char]10)) {
        throw "Showplan independent comparison failed: $Check"
    }
}

function Field([Xml.XmlElement]$Element, [string]$Name) {
    if ($Element.HasAttribute($Name)) { return $Element.GetAttribute($Name) }
    return $null
}

$fixture = Get-Item -LiteralPath (Join-Path $PSScriptRoot '../backend/SqlTuningLab.Tests/Fixtures/Showplan/final-scope-2022.sqlplan')
$files = @($fixture)
if ($PublicDirectory) { $files += Get-ChildItem -LiteralPath $PublicDirectory -File -Filter '*.sqlplan' }

foreach ($file in $files) {
    $doc = Read-Document $file.FullName
    $ns = [Xml.XmlNamespaceManager]::new($doc.NameTable)
    $ns.AddNamespace('p', $namespace)
    $build = $doc.DocumentElement.GetAttribute('Build')
    $major = if ($build -match '^(\d+)\.') { [int]$Matches[1] } else { 0 }
    $schema = $schemas[$major]
    $validated = $false
    if ($schema) {
        $schemaPath = (Resolve-Path -LiteralPath (Join-Path $SchemaDirectory "showplan-sql$schema.xsd")).Path
        try {
            $null = Read-Document $file.FullName $schemaPath
            $validated = $true
        } catch [Xml.Schema.XmlSchemaValidationException] {
            if ($file.FullName -eq $fixture.FullName) { throw }
        }
    }

    $result = $null
    $stream = [IO.MemoryStream]::new([IO.File]::ReadAllBytes($file.FullName))
    try { $result = $parse.Invoke($null, @($stream, [Threading.CancellationToken]::None)) }
    finally { $stream.Dispose() }

    $batches = @($doc.SelectNodes('/p:ShowPlanXML/p:BatchSequence/p:Batch', $ns))
    $operators = @($doc.SelectNodes('//p:RelOp[ancestor::p:QueryPlan]', $ns))
    $plans = @($doc.SelectNodes('//p:QueryPlan[parent::p:StmtSimple or parent::p:Condition or parent::p:Operation]', $ns))
    $statements = @($doc.SelectNodes('//p:Statements/*[self::p:StmtSimple or self::p:StmtCond or self::p:StmtCursor or self::p:StmtReceive or self::p:StmtUseDb]', $ns))
    Assert-Exact $batches.Count $result.Batches.Count "$($file.Name)/batches"
    Assert-Exact $statements.Count $result.Statements.Count "$($file.Name)/statements"
    Assert-Exact $plans.Count @($result.Statements.QueryPlans).Count "$($file.Name)/plans"
    Assert-Exact $operators.Count @($result.Statements.Operators).Count "$($file.Name)/operators"

    for ($si = 0; $si -lt $statements.Count; $si++) {
        $statement = $statements[$si]
        $actual = $result.Statements[$si]
        Assert-Exact $statement.LocalName $actual.ElementType "$($file.Name)/statement kind"
        Assert-Exact (Field $statement 'StatementId') $actual.XmlStatementId "$($file.Name)/statement ID"
        $ownedPlans = @($statement.SelectNodes('./p:QueryPlan | ./p:Condition/p:QueryPlan | ./p:CursorPlan/p:Operation/p:QueryPlan | ./p:ReceivePlan/p:Operation/p:QueryPlan', $ns))
        Assert-Exact $ownedPlans.Count $actual.QueryPlans.Count "$($file.Name)/statement plan ownership"
        for ($pi = 0; $pi -lt $ownedPlans.Count; $pi++) {
            $plan = $ownedPlans[$pi]
            $actualPlan = $actual.QueryPlans[$pi]
            $ops = @($plan.SelectNodes('.//p:RelOp', $ns))
            $actualOps = @($actual.Operators | Where-Object PlanKey -CEQ $actualPlan.PlanKey)
            Assert-Exact ($ops | ForEach-Object { Field $_ 'NodeId' }) ($actualOps | ForEach-Object NodeId) "$($file.Name)/RelOp ownership"
            Assert-Exact $plan.SelectNodes('./p:MissingIndexes/p:MissingIndexGroup', $ns).Count $actualPlan.MissingIndexGroups.Count "$($file.Name)/missing index groups"
            for ($oi = 0; $oi -lt $ops.Count; $oi++) {
                $workers = @($ops[$oi].SelectNodes('./p:RunTimeInformation/p:RunTimeCountersPerThread', $ns))
                $actualWorkers = $actualOps[$oi].WorkerCounters
                Assert-Exact $workers.Count $actualWorkers.Count "$($file.Name)/worker count"
                $fields = 'Thread', 'BrickId', 'ActualRows', 'ActualRowsRead', 'ActualExecutions', 'ActualEndOfScans',
                    'ActualScans', 'ActualRebinds', 'ActualRewinds', 'ActualLogicalReads', 'ActualPhysicalReads', 'ActualReadAheads'
                foreach ($field in $fields) {
                    Assert-Exact ($workers | ForEach-Object { Field $_ $field }) ($actualWorkers | ForEach-Object { $_.$field }) "$($file.Name)/$field"
                }
                foreach ($field in 'ActualCPUms', 'ActualElapsedms', 'ActualExecutionMode') {
                    $property = @{ ActualCPUms = 'CpuTimeMs'; ActualElapsedms = 'ElapsedTimeMs'; ActualExecutionMode = 'ExecutionMode' }[$field]
                    Assert-Exact ($workers | ForEach-Object { Field $_ $field }) ($actualWorkers | ForEach-Object { $_.$property }) "$($file.Name)/$field"
                }
            }
        }
    }

    $runtime = @($doc.SelectNodes('//p:RunTimeCountersPerThread', $ns))
    $warnings = @($doc.SelectNodes('//p:Warnings/*', $ns) | Group-Object LocalName | Sort-Object Name)
    [pscustomobject]@{
        Name = $file.Name
        Build = $build
        Schema = $schema
        SchemaValid = $validated
        Sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
        Batches = $batches.Count
        Statements = $statements.Count
        QueryPlans = $plans.Count
        RelOps = $operators.Count
        Workers = $runtime.Count
        WorkerModes = @($runtime | ForEach-Object { Field $_ 'ActualExecutionMode' } | Where-Object { $_ } | Sort-Object -Unique)
        WarningKinds = @($warnings | ForEach-Object { "$($_.Name):$($_.Count)" })
        MissingIndexGroups = $doc.SelectNodes('//p:MissingIndexGroup', $ns).Count
    }
}
