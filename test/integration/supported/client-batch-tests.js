"use strict";
const assert = require("assert");
const util = require("util");

const helper = require("../../test-helper.js");
const Client = require("../../../lib/client.js");
const types = require("../../../lib/types");
const utils = require("../../../lib/utils.js");
const errors = require("../../../lib/errors.js");
const { isNativeError } = require("util/types");
const vit = helper.vit;

describe("Client @SERVER_API", function () {
    this.timeout(300000);
    describe("#batch(queries, {prepare: 0}, callback)", function () {
        const keyspace = helper.getRandomName("ks");
        const table1 = `${keyspace}.${helper.getRandomName("tblA")}`;
        const table2 = `${keyspace}.${helper.getRandomName("tblB")}`;
        const counterTable = `${keyspace}.${helper.getRandomName("cnt")}`;
        before(function (done) {
            const client = newInstance();
            utils.series(
                [
                    helper.ccmHelper.start(1),
                    helper.toDdlTask(
                        client,
                        helper.createKeyspaceCql(keyspace, 1),
                    ),
                    helper.toDdlTask(client, helper.createTableCql(table1)),
                    helper.toDdlTask(client, helper.createTableCql(table2)),
                    helper.toDdlTask(
                        client,
                        createCounterTableCql(counterTable),
                    ),
                ],
                done,
            );
        });
        after(helper.ccmHelper.remove);
        vit(
            "2.0",
            "should execute a batch of queries with no params",
            function (done) {
                const insertQuery =
                    "INSERT INTO %s (id, text_sample) VALUES (%s, '%s')";
                const selectQuery = "SELECT * FROM %s WHERE id = %s";
                const id1 = types.Uuid.random();
                const id2 = types.Uuid.random();
                const client = newInstance();
                const queries = [
                    util.format(insertQuery, table1, id1, "one"),
                    util.format(insertQuery, table2, id2, "two"),
                ];
                utils.series(
                    [
                        function (next) {
                            client.batch(queries, next);
                        },
                        function assertValue1(next) {
                            client.execute(
                                util.format(selectQuery, table1, id1),
                                function (err, result) {
                                    assert.ifError(err);
                                    assert.ok(result);
                                    assert.ok(result.rows);
                                    assert.strictEqual(
                                        result.rows[0].text_sample,
                                        "one",
                                    );
                                    next();
                                },
                            );
                        },
                        function assertValue2(next) {
                            client.execute(
                                util.format(selectQuery, table2, id2),
                                function (err, result) {
                                    assert.ifError(err);
                                    assert.ok(result);
                                    assert.ok(result.rows);
                                    assert.strictEqual(
                                        result.rows[0].text_sample,
                                        "two",
                                    );
                                    next();
                                },
                            );
                        },
                    ],
                    done,
                );
            },
        );
        vit(
            "2.0",
            "should execute a batch of queries with params",
            function (done) {
                const insertQuery =
                    "INSERT INTO %s (id, double_sample) VALUES (?, ?)";
                const selectQuery = "SELECT * FROM %s WHERE id = %s";
                const id1 = types.Uuid.random();
                const id2 = types.Uuid.random();
                const client = newInstance();
                const queries = [
                    {
                        query: util.format(insertQuery, table1),
                        params: [id1, 1000],
                    },
                    {
                        query: util.format(insertQuery, table2),
                        params: [id2, 2000.2],
                    },
                ];
                utils.series(
                    [
                        function (next) {
                            client.batch(queries, next);
                        },
                        function assertValue1(next) {
                            client.execute(
                                util.format(selectQuery, table1, id1),
                                function (err, result) {
                                    assert.ifError(err);
                                    assert.ok(result);
                                    assert.ok(result.rows);
                                    assert.equal(
                                        result.rows[0].text_sample,
                                        null,
                                    );
                                    assert.equal(
                                        result.rows[0].double_sample,
                                        1000,
                                    );
                                    next();
                                },
                            );
                        },
                        function assertValue2(next) {
                            client.execute(
                                util.format(selectQuery, table2, id2),
                                function (err, result) {
                                    assert.ifError(err);
                                    assert.ok(result);
                                    assert.ok(result.rows);
                                    assert.strictEqual(
                                        result.rows[0].double_sample,
                                        2000.2,
                                    );
                                    next();
                                },
                            );
                        },
                    ],
                    done,
                );
            },
        );
        vit(
            "2.0",
            "should callback with error when there is a ResponseError",
            function (done) {
                const client = newInstance();
                client.batch(["INSERT WILL FAIL"], function (err) {
                    helper.assertErrorWithName(err, "ExecutionError");
                    done();
                });
            },
        );
        vit(
            "2.0",
            "should fail if non-existent profile provided",
            function (done) {
                const client = newInstance();
                client.batch(
                    ["INSERT WILL FAIL"],
                    { executionProfile: "none" },
                    function (err) {
                        assert.ok(err);
                        assert.ok(err instanceof errors.ArgumentError);
                        done();
                    },
                );
            },
        );
        vit("2.0", "should validate that arguments are valid", function () {
            const client = newInstance();
            const badArgumentCalls = [
                [
                    function () {
                        return client.batch();
                    },
                    "ArgumentError",
                ],
                [
                    function () {
                        return client.batch(["SELECT"], {});
                    },
                    "ExecutionError",
                ],
                [
                    function () {
                        return client.batch({}, {});
                    },
                    "ArgumentError",
                ],
            ];

            const promises = badArgumentCalls.map(function (test) {
                let [method, desiredError] = test;
                return method()
                    .then(function () {
                        throw new Error(
                            `Expected rejected promise for method ${method.toString()}`,
                        );
                    })
                    .catch(function (err) {
                        helper.assertErrorWithName(err, desiredError);
                    });
            });
            setImmediate(client.shutdown.bind(client));
            return Promise.all(promises);
        });
        vit("2.0", "should allow parameters without hints", function (done) {
            const client = newInstance();
            const query = `INSERT INTO ${table1} (id, int_sample) VALUES (?, ?)`;
            utils.series(
                [
                    client.connect.bind(client),
                    function (next) {
                        client.batch(
                            [
                                {
                                    query: query,
                                    params: [types.Uuid.random(), null],
                                },
                            ],
                            next,
                        );
                    },
                    function (next) {
                        client.batch(
                            [
                                {
                                    query: query,
                                    params: [types.Uuid.random(), null],
                                },
                            ],
                            {
                                logged: false,
                                consistency: types.consistencies.quorum,
                            },
                            next,
                        );
                    },
                    client.shutdown.bind(client),
                ],
                done,
            );
        });
        vit("2.0", "should use hints when provided", function (done) {
            const client = newInstance({
                encoding: { useBigIntAsLong: false, useBigIntAsVarint: false },
            });
            const id1 = types.Uuid.random();
            const id2 = types.Uuid.random();
            const queries = [
                {
                    query: util.format(
                        "INSERT INTO %s (id, text_sample) VALUES (?, ?)",
                        table1,
                    ),
                    params: [id1, "sample1"],
                },
                {
                    query: util.format(
                        "INSERT INTO %s (id, int_sample, bigint_sample) VALUES (?, ?, ?)",
                        table1,
                    ),
                    params: [id2, -1, -1],
                },
            ];
            const hints = [null, [null, "int", "bigint"]];
            client.batch(
                queries,
                { hints: hints, consistency: types.consistencies.quorum },
                function (err) {
                    assert.ifError(err);
                    const query = util.format(
                        "SELECT * FROM %s where id IN (%s, %s)",
                        table1,
                        id1,
                        id2,
                    );
                    client.execute(
                        query,
                        [],
                        { consistency: types.consistencies.quorum },
                        function (err, result) {
                            assert.ifError(err);
                            assert.ok(result && result.rows);
                            assert.strictEqual(result.rows.length, 2);
                            assert.strictEqual(
                                helper.find(result.rows, (row) =>
                                    row.id.equals(id2),
                                )["int_sample"],
                                -1,
                            );
                            done();
                        },
                    );
                },
            );
        });

        vit(
            "2.0",
            "should callback in err when wrong hints are provided",
            function (done) {
                const client = newInstance();
                const queries = [
                    {
                        query: util.format(
                            "INSERT INTO %s (id, text_sample, double_sample) VALUES (?, ?, ?)",
                            table1,
                        ),
                        params: [types.Uuid.random(), "what", 1],
                    },
                ];
                utils.series(
                    [
                        client.connect.bind(client),
                        function hintsArrayAsObject(next) {
                            client.batch(
                                queries,
                                { hints: {} },
                                function (err) {
                                    // it should not fail, dismissed
                                    next(err);
                                },
                            );
                        },
                        function hintsDifferentAmount(next) {
                            client.batch(
                                queries,
                                { hints: [["uuid"]] },
                                function (err) {
                                    // it should not fail
                                    next(err);
                                },
                            );
                        },
                        function hintsEmptyArray(next) {
                            client.batch(
                                queries,
                                { hints: [[]] },
                                function (err) {
                                    next(err);
                                },
                            );
                        },
                        function hintsArrayWrongSubtype(next) {
                            client.batch(
                                queries,
                                { hints: [{ what: true }] },
                                function (err) {
                                    next(err);
                                },
                            );
                        },
                        function hintsInvalidStrings(next) {
                            client.batch(
                                queries,
                                { hints: [["zzz", "mmmm"]] },
                                function (err) {
                                    helper.assertInstanceOf(err, Error);
                                    helper.assertInstanceOf(err, TypeError);
                                    next();
                                },
                            );
                        },
                    ],
                    done,
                );
            },
        );

        vit("2.1", "should support protocol level timestamp", function (done) {
            const insertQuery =
                "INSERT INTO %s (id, text_sample) VALUES (?, ?)";
            const selectQuery =
                "SELECT id, text_sample, writetime(text_sample) FROM %s WHERE id = %s";
            const id1 = types.Uuid.random();
            const id2 = types.Uuid.random();
            const client = newInstance({
                encoding: { useBigIntAsLong: false, useBigIntAsVarint: false },
            });
            const timestamp = types.Long.fromString("1428311323417123");
            const queries = [
                {
                    query: util.format(insertQuery, table1),
                    params: [id1, "value 1 with timestamp"],
                },
                {
                    query: util.format(insertQuery, table2),
                    params: [id2, "value 2 with timestamp"],
                },
            ];
            const assert1 = function (next) {
                client.execute(
                    util.format(selectQuery, table1, id1),
                    function (err, result) {
                        assert.ifError(err);
                        assert.ok(result);
                        assert.ok(result.first());
                        assert.strictEqual(
                            result.first()["text_sample"],
                            "value 1 with timestamp",
                        );
                        helper.assertInstanceOf(
                            result.first()["writetime(text_sample)"],
                            types.Long,
                        );
                        assert.strictEqual(
                            result.first()["writetime(text_sample)"].toString(),
                            timestamp.toString(),
                        );
                        next();
                    },
                );
            };
            const assert2 = function (next) {
                client.execute(
                    util.format(selectQuery, table2, id2),
                    function (err, result) {
                        assert.ifError(err);
                        assert.ok(result);
                        assert.ok(result.first());
                        assert.strictEqual(
                            result.first()["text_sample"],
                            "value 2 with timestamp",
                        );
                        assert.strictEqual(
                            result.first()["writetime(text_sample)"].toString(),
                            timestamp.toString(),
                        );
                        next();
                    },
                );
            };
            utils.series(
                [
                    function (next) {
                        client.batch(queries, { timestamp: timestamp }, next);
                    },
                    (next) => assert1(next),
                    (next) => assert2(next),
                ],
                done,
            );
        });

        vit("2.1", "should support serial consistency", function (done) {
            const insertQuery =
                "INSERT INTO %s (id, text_sample) VALUES (?, ?)";
            const selectQuery =
                "SELECT id, text_sample, writetime(text_sample) FROM %s WHERE id = %s";
            const id1 = types.Uuid.random();
            const client = newInstance();
            const queries = [
                {
                    query: util.format(insertQuery, table1),
                    params: [id1, "value with serial"],
                },
            ];
            utils.series(
                [
                    client.connect.bind(client),
                    function (next) {
                        client.batch(
                            queries,
                            {
                                serialConsistency:
                                    types.consistencies.localSerial,
                            },
                            next,
                        );
                    },
                    function assertValue(next) {
                        client.execute(
                            util.format(selectQuery, table1, id1),
                            function (err, result) {
                                assert.ifError(err);
                                assert.ok(result);
                                assert.ok(result.first());
                                assert.strictEqual(
                                    result.first()["text_sample"],
                                    "value with serial",
                                );
                                next();
                            },
                        );
                    },
                    client.shutdown.bind(client),
                ],
                done,
            );
        });
        it("should execute a counter batch when counter is true", async function () {
            const client = newInstance();
            const id1 = types.Uuid.random();
            const id2 = types.Uuid.random();
            await client.batch(
                [
                    `UPDATE ${counterTable} SET n = n + 1 WHERE id = ${id1}`,
                    `UPDATE ${counterTable} SET n = n + 2 WHERE id = ${id2}`,
                ],
                { counter: true },
            );
            assert.strictEqual(
                await readCounter(client, counterTable, id1),
                1n,
            );
            assert.strictEqual(
                await readCounter(client, counterTable, id2),
                2n,
            );
            await client.shutdown();
        });
        describe("with traceQuery: true", function () {
            before(function () {
                // The tests look for the batchlog events in the traces of ScyllaDB.
                if (!helper.getServerInfo().isScylla) {
                    this.skip();
                }
            });

            // The server skips the batchlog for a batch of one partition,
            // also when the batch is logged. Thus, each batch writes to 2 partitions.
            async function tracedInsertBatch(client, options) {
                const ids = [types.Uuid.random(), types.Uuid.random()];
                const result = await client.batch(
                    ids.map(
                        (id) =>
                            `INSERT INTO ${table1} (id, text_sample) VALUES (${id}, 'traced')`,
                    ),
                    { ...options, traceQuery: true },
                );
                for (const id of ids) {
                    const rs = await client.execute(
                        `SELECT text_sample FROM ${table1} WHERE id = ${id}`,
                    );
                    assert.strictEqual(rs.first().text_sample, "traced");
                }
                return getPersistedTrace(client, result);
            }

            it("should write a logged batch to the batchlog by default", async function () {
                const client = newInstance();
                const trace = await tracedInsertBatch(client, {});
                assert.ok(
                    hasBatchlogEvent(trace),
                    `No batchlog event in the trace:\n${describeEvents(trace)}`,
                );
                await client.shutdown();
            });
            it("should not write the batch to the batchlog when logged is false", async function () {
                const client = newInstance();
                const trace = await tracedInsertBatch(client, {
                    logged: false,
                });
                assert.ok(
                    !hasBatchlogEvent(trace),
                    `A batchlog event in the trace:\n${describeEvents(trace)}`,
                );
                await client.shutdown();
            });
        });
        describe("with no callback specified", function () {
            vit(
                "2.0",
                "should return a promise when batch completes",
                function () {
                    const insertQuery =
                        "INSERT INTO %s (id, text_sample) VALUES (%s, '%s')";
                    const selectQuery = "SELECT * FROM %s WHERE id = %s";
                    const id1 = types.Uuid.random();
                    const id2 = types.Uuid.random();
                    const client = newInstance();
                    const queries = [
                        util.format(insertQuery, table1, id1, "one"),
                        util.format(insertQuery, table2, id2, "two"),
                    ];

                    return client
                        .batch(queries)
                        .then(function (result) {
                            assert.ok(result);
                            return client.execute(
                                util.format(selectQuery, table1, id1),
                            );
                        })
                        .then(function (result) {
                            assert.ok(result);
                            assert.ok(result.rows);
                            assert.strictEqual(
                                result.rows[0].text_sample,
                                "one",
                            );
                            return client.execute(
                                util.format(selectQuery, table2, id2),
                            );
                        })
                        .then(function (result) {
                            assert.ok(result);
                            assert.ok(result.rows);
                            assert.strictEqual(
                                result.rows[0].text_sample,
                                "two",
                            );
                        });
                },
            );
        });
    });
    describe("#batch(queries, {prepare: 1}, callback)", function () {
        const keyspace = helper.getRandomName("ks");
        const table1Short = helper.getRandomName("tblA");
        const table1 = keyspace + "." + table1Short;
        const table2 = keyspace + "." + helper.getRandomName("tblB");
        const counterTable = `${keyspace}.${helper.getRandomName("cnt")}`;
        before(function (done) {
            const client = newInstance();
            const createTableCql =
                "CREATE TABLE %s (" +
                " id uuid," +
                " time timeuuid," +
                " text_sample text," +
                " int_sample int," +
                " bigint_sample bigint," +
                " float_sample float," +
                " double_sample double," +
                " decimal_sample decimal," +
                " varint_sample decimal," +
                " timestamp_sample timestamp," +
                " PRIMARY KEY (id, time))";
            utils.series(
                [
                    helper.ccmHelper.start(3),
                    helper.toDdlTask(
                        client,
                        helper.createKeyspaceCql(keyspace, 3, false),
                    ),
                    helper.toDdlTask(
                        client,
                        util.format(createTableCql, table1),
                    ),
                    helper.toDdlTask(
                        client,
                        util.format(createTableCql, table2),
                    ),
                    helper.toDdlTask(
                        client,
                        createCounterTableCql(counterTable),
                    ),
                ],
                done,
            );
        });
        after(helper.ccmHelper.remove);
        vit("2.0", "should prepare and send the request", function (done) {
            const client = newInstance();
            const id1 = types.Uuid.random();
            const id2 = types.Uuid.random();
            const consistency = types.consistencies.quorum;
            const queries = [
                {
                    query: util.format(
                        "INSERT INTO %s (id, time, text_sample) VALUES (?, ?, ?)",
                        table1,
                    ),
                    params: [id1, types.TimeUuid.now(), "sample1"],
                },
                {
                    query: util.format(
                        "INSERT INTO %s (id, time, int_sample, varint_sample) VALUES (?, ?, ?, ?)",
                        table2,
                    ),
                    params: [id2, types.TimeUuid.now(), -101, "151"],
                },
            ];
            client.batch(
                queries,
                { prepare: true, consistency: consistency },
                function (err) {
                    assert.ifError(err);
                    const query = "SELECT * FROM %s where id = %s";
                    utils.series(
                        [
                            function (next) {
                                client.execute(
                                    util.format(query, table1, id1),
                                    [],
                                    { consistency: consistency },
                                    function (err, result) {
                                        assert.ifError(err);
                                        const row1 = result.first();
                                        assert.strictEqual(
                                            row1["text_sample"],
                                            "sample1",
                                        );
                                        next();
                                    },
                                );
                            },
                            function (next) {
                                client.execute(
                                    util.format(query, table2, id2),
                                    [],
                                    { consistency: consistency },
                                    function (err, result) {
                                        assert.ifError(err);
                                        const row2 = result.first();
                                        assert.strictEqual(
                                            row2["int_sample"],
                                            -101,
                                        );
                                        assert.strictEqual(
                                            row2["varint_sample"].toString(),
                                            "151",
                                        );
                                        next();
                                    },
                                );
                            },
                        ],
                        done,
                    );
                },
            );
        });
        vit(
            "2.0",
            "should callback in error when the one of the queries contains syntax error",
            function (done) {
                const client = newInstance();
                const queries1 = [
                    {
                        query: util.format(
                            "INSERT INTO %s (id, time, text_sample) VALUES (?, ?, ?)",
                            table2,
                        ),
                        params: [
                            types.Uuid.random(),
                            types.TimeUuid.now(),
                            "sample1",
                        ],
                    },
                    {
                        query: util.format("INSERT WILL FAIL"),
                        params: [
                            types.Uuid.random(),
                            types.TimeUuid.now(),
                            -101,
                            -1,
                        ],
                    },
                ];
                const queries2 = [queries1[1], queries1[1]];
                utils.times(
                    10,
                    function (n, next) {
                        const queries = n % 2 === 0 ? queries1 : queries2;
                        client.batch(
                            queries,
                            { prepare: true },
                            function (err) {
                                helper.assertErrorWithName(err, "PrepareError");
                                next();
                            },
                        );
                    },
                    done,
                );
            },
        );
        vit(
            "2.0",
            "should callback in error when the type does not match",
            function (done) {
                const client = newInstance();
                const queries = [
                    {
                        query: util.format(
                            "INSERT INTO %s (id, time, int_sample) VALUES (?, ?, ?)",
                            table1,
                        ),
                        params: [
                            types.Uuid.random(),
                            types.TimeUuid.now(),
                            { notValid: true },
                        ],
                    },
                ];
                utils.times(
                    10,
                    function (n, next) {
                        client.batch(
                            queries,
                            { prepare: true },
                            function (err) {
                                assert.strictEqual(isNativeError(err), true);
                                helper.assertInstanceOf(err, TypeError);
                                next();
                            },
                        );
                    },
                    done,
                );
            },
        );

        vit(
            "2.0",
            "should handle multiple prepares in parallel",
            function (done) {
                const consistency = types.consistencies.quorum;
                const id1Tbl1 = types.Uuid.random();
                const id1Tbl2 = types.Uuid.random();
                const id2Tbl1 = types.Uuid.random();
                const id2Tbl2 = types.Uuid.random();
                // Avoid using the same queries from test to test, include hardcoded values
                const query1Table1 = util.format(
                    "INSERT INTO %s (id, time, decimal_sample, int_sample) VALUES (?, ?, ?, 201)",
                    table1,
                );
                const query1Table2 = util.format(
                    "INSERT INTO %s (id, time, timestamp_sample, int_sample) VALUES (?, ?, ?, 202)",
                    table2,
                );
                const query2Table1 = util.format(
                    "INSERT INTO %s (id, time, decimal_sample, int_sample) VALUES (?, ?, ?, 301)",
                    table1,
                );
                const query2Table2 = util.format(
                    "INSERT INTO %s (id, time, float_sample, int_sample) VALUES (?, ?, ?, 302)",
                    table2,
                );
                const client = newInstance();
                utils.parallel(
                    [
                        function (next) {
                            utils.timesLimit(
                                120,
                                100,
                                function (n, eachNext) {
                                    const queries = [
                                        {
                                            query: query1Table1,
                                            params: [
                                                id1Tbl1,
                                                types.TimeUuid.now(),
                                                types.BigDecimal.fromNumber(
                                                    new Date().getTime(),
                                                ),
                                            ],
                                        },
                                        {
                                            query: query1Table2,
                                            params: [
                                                id1Tbl2,
                                                types.TimeUuid.now(),
                                                new Date(),
                                            ],
                                        },
                                    ];
                                    client.batch(
                                        queries,
                                        {
                                            prepare: true,
                                            consistency: consistency,
                                        },
                                        eachNext,
                                    );
                                },
                                next,
                            );
                        },
                        function (next) {
                            utils.timesLimit(
                                120,
                                100,
                                function (n, eachNext) {
                                    const queries = [
                                        {
                                            query: query2Table1,
                                            params: [
                                                id2Tbl1,
                                                types.TimeUuid.now(),
                                                types.BigDecimal.fromNumber(
                                                    new Date().getTime(),
                                                ),
                                            ],
                                        },
                                        {
                                            query: query2Table2,
                                            params: [
                                                id2Tbl2,
                                                types.TimeUuid.now(),
                                                new Date().getTime() / 15,
                                            ],
                                        },
                                    ];
                                    client.batch(
                                        queries,
                                        {
                                            prepare: true,
                                            consistency: consistency,
                                        },
                                        eachNext,
                                    );
                                },
                                next,
                            );
                        },
                    ],
                    function (err) {
                        if (err) {
                            return done(err);
                        }
                        // verify results in both tables
                        const q = "SELECT * FROM %s where id IN (%s, %s)";
                        utils.series(
                            [
                                function (next) {
                                    const query = util.format(
                                        q,
                                        table1,
                                        id1Tbl1,
                                        id2Tbl1,
                                    );
                                    client.execute(
                                        query,
                                        [],
                                        { consistency: consistency },
                                        function (err, result) {
                                            assert.ifError(err);
                                            const rows1 = result.rows;
                                            assert.strictEqual(
                                                rows1.length,
                                                240,
                                            );
                                            next();
                                        },
                                    );
                                },
                                function (next) {
                                    const query = util.format(
                                        q,
                                        table2,
                                        id1Tbl2,
                                        id2Tbl2,
                                    );
                                    client.execute(
                                        query,
                                        [],
                                        { consistency: consistency },
                                        function (err, result) {
                                            assert.ifError(err);
                                            const rows2 = result.rows;
                                            assert.strictEqual(
                                                rows2.length,
                                                240,
                                            );
                                            next();
                                        },
                                    );
                                },
                            ],
                            done,
                        );
                    },
                );
            },
        );
        vit("2.0", "should allow named parameters", function (done) {
            const client = newInstance();
            const id1 = types.Uuid.random();
            const id2 = types.Uuid.random();
            const consistency = types.consistencies.quorum;
            const queries = [
                {
                    query: util.format(
                        "INSERT INTO %s (id, time, text_sample) VALUES (:paramId, :time, :text_sample)",
                        table1,
                    ),
                    params: {
                        // eslint-disable-next-line camelcase
                        text_SAMPLE: "named params",
                        paramID: id1,
                        time: types.TimeUuid.now(),
                    },
                },
                {
                    query: util.format(
                        "INSERT INTO %s (id, time, int_sample, varint_sample) VALUES (?, ?, ?, ?)",
                        table2,
                    ),
                    params: [id2, types.TimeUuid.now(), 501, "2010"],
                },
            ];
            client.batch(
                queries,
                { prepare: true, consistency: consistency },
                function (err) {
                    assert.ifError(err);
                    const query = "SELECT * FROM %s where id = %s";
                    utils.series(
                        [
                            function (next) {
                                client.execute(
                                    util.format(query, table1, id1),
                                    [],
                                    { consistency: consistency },
                                    function (err, result) {
                                        assert.ifError(err);
                                        const row1 = result.first();
                                        assert.strictEqual(
                                            row1["text_sample"],
                                            "named params",
                                        );
                                        next();
                                    },
                                );
                            },
                            function (next) {
                                client.execute(
                                    util.format(query, table2, id2),
                                    [],
                                    { consistency: consistency },
                                    function (err, result) {
                                        assert.ifError(err);
                                        const row2 = result.first();
                                        assert.strictEqual(
                                            row2["int_sample"],
                                            501,
                                        );
                                        assert.strictEqual(
                                            row2["varint_sample"].toString(),
                                            "2010",
                                        );
                                        next();
                                    },
                                );
                            },
                        ],
                        done,
                    );
                },
            );
        });

        vit(
            "2.0",
            "should execute batch containing the same query multiple times",
            function (done) {
                const client = newInstance({
                    queryOptions: { consistency: types.consistencies.quorum },
                });
                const id = types.Uuid.random();
                const query = util.format(
                    "INSERT INTO %s (id, time, int_sample) VALUES (?, ?, ?)",
                    table1,
                );
                const queries = [
                    { query: query, params: [id, types.TimeUuid.now(), 1000] },
                    { query: query, params: [id, types.TimeUuid.now(), 2000] },
                ];
                client.batch(queries, { prepare: true }, function (err) {
                    assert.ifError(err);
                    // Check values inserted
                    const selectQuery = util.format(
                        "SELECT int_sample FROM %s WHERE id = ?",
                        table1,
                    );
                    client.execute(selectQuery, [id], function (err, result) {
                        assert.ifError(err);
                        assert.strictEqual(result.rows.length, 2);
                        assert.ok(helper.find(result.rows, "int_sample", 1000));
                        assert.ok(helper.find(result.rows, "int_sample", 2000));
                        done();
                    });
                });
            },
        );

        it("should match each prepared handle with its parameters", async function () {
            const client = newInstance();
            const id = types.Uuid.random();
            // Both statements bind columns of different types in a different order.
            // A swap of handles makes the encoding fail or stores wrong values.
            const queryA = `INSERT INTO ${table1} (id, time, int_sample, text_sample) VALUES (?, ?, ?, ?)`;
            const queryB = `INSERT INTO ${table2} (id, time, text_sample, bigint_sample) VALUES (?, ?, ?, ?)`;
            const queries = [
                { query: queryA, params: [id, types.TimeUuid.now(), 1, "a1"] },
                {
                    query: queryB,
                    params: [id, types.TimeUuid.now(), "b1", 2n],
                },
                { query: queryA, params: [id, types.TimeUuid.now(), 3, "a2"] },
            ];
            await client.batch(queries, { prepare: true });

            const rowsA = (
                await client.execute(
                    `SELECT int_sample, text_sample FROM ${table1} WHERE id = ?`,
                    [id],
                    { prepare: true },
                )
            ).rows;
            assert.deepStrictEqual(
                rowsA.map((r) => [r.int_sample, r.text_sample]),
                [
                    [1, "a1"],
                    [3, "a2"],
                ],
            );
            const rowsB = (
                await client.execute(
                    `SELECT text_sample, bigint_sample FROM ${table2} WHERE id = ?`,
                    [id],
                    { prepare: true },
                )
            ).rows;
            assert.strictEqual(rowsB.length, 1);
            assert.strictEqual(rowsB[0].text_sample, "b1");
            assert.strictEqual(rowsB[0].bigint_sample, 2n);
            await client.shutdown();
        });

        it("should reuse prepared statements across batch and execute calls", async function () {
            const client = newInstance();
            const id = types.Uuid.random();
            const insert = `INSERT INTO ${table1} (id, time, int_sample) VALUES (?, ?, ?)`;
            for (const value of [10, 20]) {
                await client.batch(
                    [
                        {
                            query: insert,
                            params: [id, types.TimeUuid.now(), value],
                        },
                        {
                            query: insert,
                            params: [id, types.TimeUuid.now(), value + 1],
                        },
                    ],
                    { prepare: true },
                );
            }
            await client.execute(insert, [id, types.TimeUuid.now(), 30], {
                prepare: true,
            });
            const result = await client.execute(
                `SELECT int_sample FROM ${table1} WHERE id = ?`,
                [id],
                { prepare: true },
            );
            assert.deepStrictEqual(
                result.rows.map((r) => r.int_sample),
                [10, 11, 20, 21, 30],
            );
            await client.shutdown();
        });

        it("should execute concurrent prepared batches that share handles", async function () {
            const client = newInstance();
            const id = types.Uuid.random();
            const queryA = `INSERT INTO ${table1} (id, time, int_sample, text_sample) VALUES (?, ?, ?, ?)`;
            const queryB = `INSERT INTO ${table2} (id, time, text_sample, bigint_sample) VALUES (?, ?, ?, ?)`;
            const makeBatch = (offset) => [
                {
                    query: queryA,
                    params: [id, types.TimeUuid.now(), offset + 1, "a"],
                },
                {
                    query: queryB,
                    params: [id, types.TimeUuid.now(), "b", BigInt(offset + 2)],
                },
                {
                    query: queryA,
                    params: [id, types.TimeUuid.now(), offset + 3, "a"],
                },
            ];
            const offsets = [0, 10, 20, 30];
            // All batches start before any of them finishes.
            await Promise.all(
                offsets.map((offset) =>
                    client.batch(makeBatch(offset), { prepare: true }),
                ),
            );
            const rowsA = (
                await client.execute(
                    `SELECT int_sample FROM ${table1} WHERE id = ?`,
                    [id],
                    { prepare: true },
                )
            ).rows;
            // Each statement keeps its own parameters, whatever the order of the batches.
            assert.deepStrictEqual(
                rowsA.map((r) => r.int_sample).sort((x, y) => x - y),
                offsets.flatMap((offset) => [offset + 1, offset + 3]),
            );
            const rowsB = (
                await client.execute(
                    `SELECT bigint_sample FROM ${table2} WHERE id = ?`,
                    [id],
                    { prepare: true },
                )
            ).rows;
            assert.deepStrictEqual(
                rowsB
                    .map((r) => r.bigint_sample)
                    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)),
                offsets.map((offset) => BigInt(offset + 2)),
            );
            await client.shutdown();
        });

        it("should execute a prepared batch of the same query after a failed one", async function () {
            const client = newInstance();
            const id = types.Uuid.random();
            const insert = `INSERT INTO ${table1} (id, time, int_sample) VALUES (?, ?, ?)`;
            // The timestamp does not fit in an i64. The native call throws
            // while it holds 2 shared borrows of the same handle.
            await assert.rejects(
                client.batch(
                    [
                        {
                            query: insert,
                            params: [id, types.TimeUuid.now(), 1],
                        },
                        {
                            query: insert,
                            params: [id, types.TimeUuid.now(), 1],
                        },
                    ],
                    { prepare: true, timestamp: 2n ** 70n },
                ),
                /Timestamp cannot overflow i64/,
            );
            // The second statement has too few parameters. The native call
            // returns a promise, and the promise rejects.
            await assert.rejects(
                client.batch(
                    [
                        {
                            query: insert,
                            params: [id, types.TimeUuid.now(), 1],
                        },
                        { query: insert, params: [id] },
                    ],
                    { prepare: true },
                ),
                /wrong column count/,
            );
            // The same handle must still work in a batch and in a single execution.
            await client.batch(
                [
                    {
                        query: insert,
                        params: [id, types.TimeUuid.now(), 2],
                    },
                    {
                        query: insert,
                        params: [id, types.TimeUuid.now(), 3],
                    },
                ],
                { prepare: true },
            );
            await client.execute(insert, [id, types.TimeUuid.now(), 4], {
                prepare: true,
            });
            const result = await client.execute(
                `SELECT int_sample FROM ${table1} WHERE id = ?`,
                [id],
                { prepare: true },
            );
            assert.deepStrictEqual(
                result.rows.map((r) => r.int_sample).sort(),
                [2, 3, 4],
            );
            await client.shutdown();
        });

        it("should execute a prepared counter batch when counter is true", async function () {
            const client = newInstance({
                queryOptions: { consistency: types.consistencies.quorum },
            });
            const id = types.Uuid.random();
            const update = `UPDATE ${counterTable} SET n = n + ? WHERE id = ?`;
            await client.batch(
                [
                    { query: update, params: [1n, id] },
                    { query: update, params: [2n, id] },
                ],
                { prepare: true, counter: true },
            );
            assert.strictEqual(await readCounter(client, counterTable, id), 3n);
            await client.shutdown();
        });

        it("should not use keyspace if set on options for lower protocol versions", function () {
            const client = newInstance({});
            const insertQuery =
                "INSERT INTO %s (id, time, double_sample) VALUES (?, ?, ?)";
            const id = types.Uuid.random();
            const ts1 = types.TimeUuid.now();
            const ts2 = types.TimeUuid.now();
            const queries = [
                {
                    query: util.format(insertQuery, table1Short),
                    params: [id, ts1, 1000],
                },
                {
                    query: util.format(insertQuery, table1Short),
                    params: [id, ts2, 2000],
                },
            ];
            return client
                .batch(queries, { prepare: true, keyspace: keyspace })
                .then(() => {
                    throw new Error("should have failed");
                })
                .catch(function (err) {
                    helper.assertErrorWithName(err, "PrepareError");
                });
        });
    });
});

/**
 * @returns {Client}
 */
function newInstance(options) {
    return new Client(utils.deepExtend({}, helper.baseOptions, options));
}

function createCounterTableCql(table) {
    return `CREATE TABLE ${table} (id uuid PRIMARY KEY, n counter)`;
}

/**
 * @returns {Promise<bigint>} The counter of the row with the given id.
 */
async function readCounter(client, table, id) {
    const rs = await client.execute(
        `SELECT n FROM ${table} WHERE id = ?`,
        [id],
        { prepare: true },
    );
    return rs.first().n;
}

/**
 * Gets the trace of a traced request, after the server stores its session.
 * @returns {Promise<QueryTrace>}
 */
async function getPersistedTrace(client, result) {
    const traceId = result.info.traceId;
    assert.ok(traceId instanceof types.Uuid);
    await helper.wait.until(async () => {
        const rs = await client.execute(
            "SELECT duration FROM system_traces.sessions WHERE session_id = ?",
            [traceId],
            { consistency: types.consistencies.one },
        );
        const row = rs.first();
        return row && typeof row["duration"] === "number";
    });
    return client.metadata.getTrace(traceId);
}

function hasBatchlogEvent(trace) {
    return trace.events.some((event) => /batchlog/i.test(event.activity));
}

function describeEvents(trace) {
    return trace.events.map((event) => event.activity).join("\n");
}
