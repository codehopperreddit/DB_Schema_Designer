// Words that can't be used as a name without quotes in PostgreSQL, MySQL or SQLite.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ReservedWords = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    return new Set(`
        accessible add all alter analyse analyze and any array as asc asensitive asymmetric
        authorization autoincrement before between bigint binary bit blob boolean both by call cascade
        case cast change char character check coalesce collate collation column commit concurrently
        condition constraint continue convert create cross cube cume_dist current_catalog current_date
        current_role current_schema current_time current_timestamp current_user cursor database
        databases day_hour day_microsecond day_minute day_second dec decimal declare default deferrable
        delayed delete dense_rank desc describe deterministic distinct distinctrow div do double drop
        dual each else elseif empty enclosed end escape escaped except exists exit explain external
        extract false fetch first_value float float4 float8 for force foreign freeze from full fulltext
        function generated get grant greatest group grouping groups having high_priority
        hour_microsecond hour_minute hour_second if ignore ilike in index infile initially inner inout
        insensitive insert int int1 int2 int3 int4 int8 integer intersect interval into io_after_gtids
        io_before_gtids is isnull iterate join json_array json_arrayagg json_object json_objectagg
        json_table key keys kill lag last_value lateral lead leading least leave left library like limit
        linear lines load localtime localtimestamp lock long longblob longtext loop low_priority manual
        master_bind master_ssl_verify_server_cert match maxvalue mediumblob mediumint mediumtext
        middleint minute_microsecond minute_second mod modifies national natural nchar
        no_write_to_binlog none normalize not nothing notnull nth_value ntile null nullif numeric of
        offset on only optimize optimizer_costs option optionally or order out outer outfile over
        overlaps overlay parallel partition percent_rank placing position precision primary procedure
        purge qualify range rank read read_write reads real recursive references regexp release rename
        repeat replace require resignal restrict return returning revoke right rlike row row_number rows
        schema schemas second_microsecond select sensitive separator session_user set setof show signal
        similar smallint some spatial specific sql sql_big_result sql_calc_found_rows sql_small_result
        sqlexception sqlstate sqlwarning ssl starting stored straight_join substring symmetric system
        system_user table tablesample terminated then time timestamp tinyblob tinyint tinytext to
        trailing transaction treat trigger trim true undo union unique unlock unsigned update usage use
        user using utc_date utc_time utc_timestamp values varbinary varchar varcharacter variadic
        varying verbose virtual when where while window with write xmlattributes xmlconcat xmlelement
        xmlexists xmlforest xmlnamespaces xmlparse xmlpi xmlroot xmlserialize xmltable xor year_month
        zerofill
    `.trim().split(/\s+/));
});
