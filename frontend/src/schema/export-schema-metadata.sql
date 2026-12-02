-- SQL Server 2016+. Run manually in the intended user database.
-- Optional name filters. NULL includes all visible user tables.
DECLARE @SchemaName sysname = NULL;
DECLARE @TableName sysname = NULL;

SELECT
    N'sql-tuning-lab-schema' AS [format],
    1 AS [schemaVersion],
    CONVERT(varchar(33), SYSUTCDATETIME(), 126) + 'Z' AS [capturedAt],
    N'catalog' AS [sourceKind],
    JSON_QUERY((
        SELECT CONVERT(nvarchar(128), SERVERPROPERTY('ProductVersion')) AS [productVersion],
            TRY_CONVERT(int, SERVERPROPERTY('ProductMajorVersion')) AS [productMajorVersion],
            TRY_CONVERT(int, SERVERPROPERTY('EngineEdition')) AS [engineEdition]
        FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER
    )) AS [serverEnvironment],
    JSON_QUERY((
        SELECT d.name AS [name], d.collation_name AS [collation], d.compatibility_level AS [compatibilityLevel],
            (SELECT TRY_CONVERT(bit, TRY_CONVERT(int, config.[value]))
             FROM sys.database_scoped_configurations AS config
             WHERE config.name = N'OPTIONAL_PARAMETER_OPTIMIZATION') AS [oppo]
        FROM sys.databases AS d
        WHERE d.database_id = DB_ID()
        FOR JSON PATH, INCLUDE_NULL_VALUES
    )) AS [databases],
    JSON_QUERY((
        SELECT DB_NAME() AS [database], s.name AS [schema], t.name AS [name], N'table' AS [kind], t.object_id AS [objectId],
            CASE WHEN t.is_memory_optimized = 1 THEN N'unsupported' ELSE N'provided' END AS [state],
            CAST(NULL AS bit) AS [indexesComplete],
            JSON_QUERY((
                SELECT c.name AS [name], c.column_id AS [columnId], c.is_nullable AS [nullable],
                    c.is_identity AS [identity], c.is_computed AS [computed], c.collation_name AS [collation],
                    cc.[definition] AS [expression], dc.[definition] AS [default], N'catalog' AS [nullEvidence],
                    JSON_QUERY((
                        SELECT declaredType.name AS [name], baseType.name AS [systemName],
                            CONVERT(bit, CASE WHEN c.user_type_id <> c.system_type_id THEN 1 ELSE 0 END) AS [alias],
                            c.max_length AS [maxLength], c.[precision] AS [precision], c.[scale] AS [scale]
                        FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER
                    )) AS [type]
                FROM sys.columns AS c
                JOIN sys.types AS declaredType ON c.user_type_id = declaredType.user_type_id
                LEFT JOIN sys.types AS baseType ON c.system_type_id = baseType.system_type_id
                    AND baseType.user_type_id = baseType.system_type_id
                LEFT JOIN sys.computed_columns AS cc ON c.object_id = cc.object_id AND c.column_id = cc.column_id
                LEFT JOIN sys.default_constraints AS dc ON c.default_object_id = dc.object_id
                WHERE c.object_id = t.object_id
                ORDER BY c.column_id
                FOR JSON PATH, INCLUDE_NULL_VALUES
            )) AS [columns],
            JSON_QUERY((
                SELECT i.name AS [name], i.index_id AS [indexId],
                    CASE i.[type] WHEN 0 THEN N'heap' WHEN 1 THEN N'clustered' WHEN 2 THEN N'nonclustered'
                        WHEN 3 THEN N'xml' WHEN 4 THEN N'spatial' WHEN 5 THEN N'columnstore'
                        WHEN 6 THEN N'columnstore' WHEN 7 THEN N'hash' ELSE N'other' END AS [kind],
                    i.is_unique AS [unique], i.is_primary_key AS [primaryKey], i.is_unique_constraint AS [uniqueConstraint],
                    i.has_filter AS [filtered], i.filter_definition AS [filter], i.is_disabled AS [disabled],
                    i.is_hypothetical AS [hypothetical], ds.name AS [partition],
                    JSON_QUERY((
                        SELECT c.name AS [name], ic.key_ordinal AS [keyOrdinal],
                            CASE WHEN ic.key_ordinal > 0 THEN ic.is_descending_key END AS [descending],
                            CASE WHEN i.[type] IN (1,2) THEN ic.is_included_column ELSE CONVERT(bit, 0) END AS [included],
                            ic.partition_ordinal AS [partitionOrdinal]
                        FROM sys.index_columns AS ic
                        JOIN sys.columns AS c ON ic.object_id = c.object_id AND ic.column_id = c.column_id
                        WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
                        ORDER BY ic.key_ordinal, ic.index_column_id
                        FOR JSON PATH, INCLUDE_NULL_VALUES
                    )) AS [columns]
                FROM sys.indexes AS i
                LEFT JOIN sys.data_spaces AS ds ON i.data_space_id = ds.data_space_id AND ds.[type] = N'PS'
                WHERE i.object_id = t.object_id
                ORDER BY i.index_id
                FOR JSON PATH, INCLUDE_NULL_VALUES
            )) AS [indexes],
            JSON_QUERY((
                SELECT metadata.[name], metadata.[kind], JSON_QUERY(metadata.[columns]) AS [columns],
                    metadata.[definition], metadata.[disabled], metadata.[notTrusted], metadata.[indexId]
                FROM (
                SELECT k.name AS [name], CASE WHEN k.[type] = N'PK' THEN N'primary-key' ELSE N'unique' END AS [kind],
                    N'[' + COALESCE(STUFF((
                        SELECT N',' + N'"' + STRING_ESCAPE(c.name, 'json') + N'"'
                        FROM sys.index_columns AS ic
                        JOIN sys.columns AS c ON ic.object_id = c.object_id AND ic.column_id = c.column_id
                        WHERE ic.object_id = k.parent_object_id AND ic.index_id = k.unique_index_id AND ic.key_ordinal > 0
                        ORDER BY ic.key_ordinal
                        FOR XML PATH(N''), TYPE
                    ).value('.', 'nvarchar(max)'), 1, 1, N''), N'') + N']' AS [columns],
                    CAST(NULL AS nvarchar(max)) AS [definition], CAST(NULL AS bit) AS [disabled],
                    CAST(NULL AS bit) AS [notTrusted], k.unique_index_id AS [indexId]
                FROM sys.key_constraints AS k
                WHERE k.parent_object_id = t.object_id
                UNION ALL
                SELECT ch.name, N'check', N'[]', ch.[definition], ch.is_disabled, ch.is_not_trusted, CAST(NULL AS int)
                FROM sys.check_constraints AS ch
                WHERE ch.parent_object_id = t.object_id
                ) AS metadata
                FOR JSON PATH, INCLUDE_NULL_VALUES
            )) AS [constraints]
        FROM sys.tables AS t
        JOIN sys.schemas AS s ON t.schema_id = s.schema_id
        WHERE t.is_ms_shipped = 0
            AND (@SchemaName IS NULL OR s.name = @SchemaName)
            AND (@TableName IS NULL OR t.name = @TableName)
        ORDER BY s.name, t.name
        FOR JSON PATH, INCLUDE_NULL_VALUES
    )) AS [objects],
    JSON_QUERY((
        SELECT N'partial' AS [objects], N'provided' AS [columns], N'partial' AS [indexes],
            N'partial' AS [constraints], CONVERT(bit, 1) AS [accessMayBeLimited]
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
    )) AS [coverage]
FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER;
