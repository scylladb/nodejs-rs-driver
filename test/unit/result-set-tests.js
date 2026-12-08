"use strict";

const { assert } = require("chai");
const utils = require("../../lib/utils");
const types = require("../../lib/types");
const helper = require("../test-helper");
const resultsWrapper = require("../../lib/types/results-wrapper");
const { ResultSet } = types;

describe("ResultSet", function () {
    describe("#first()", function () {
        it("should return the first row", function () {
            const result = new ResultSet({ rows: [400, 420] }, null);
            assert.strictEqual(result.first(), 400);
        });

        it("should return null when rows is not defined", function () {
            const result = new ResultSet({}, null);
            assert.strictEqual(result.first(), null);
        });
    });

    describe("#[@@iterator]()", function () {
        it("should return the rows iterator", function () {
            const result = new ResultSet({ rows: [100, 200, 300] });
            // Equivalent of for..of result
            const iterator = result[Symbol.iterator]();
            let item = iterator.next();
            assert.strictEqual(item.done, false);
            assert.strictEqual(item.value, 100);
            item = iterator.next();
            assert.strictEqual(item.done, false);
            assert.strictEqual(item.value, 200);
            item = iterator.next();
            assert.strictEqual(item.done, false);
            assert.strictEqual(item.value, 300);
            assert.strictEqual(iterator.next().done, true);
        });

        it("should return an empty iterator when rows is not defined", function () {
            const result = new ResultSet({}, null);
            // Equivalent of for..of result
            const iterator = result[Symbol.iterator]();
            const item = iterator.next();
            assert.ok(item);
            assert.strictEqual(item.done, true);
            assert.strictEqual(item.value, undefined);
        });
    });

    if (Symbol.asyncIterator !== undefined) {
        describe("#[@@asyncIterator]()", function () {
            it("should return the first page when pageState is not set", async () => {
                const rows = [100, 200, 300];
                const rs = new ResultSet({ rows });
                const result = await helper.asyncIteratorToArray(rs);
                assert.deepStrictEqual(result, rows);
            });

            it("should reject when rawNextPageAsync is not set", async () => {
                const rs = new ResultSet({
                    rows: [100],
                    meta: { pageState: utils.allocBuffer(1) },
                });
                const iterator = rs[Symbol.asyncIterator]();
                const item = await iterator.next();
                assert.deepEqual(item, { value: 100, done: false });
                await helper.assertThrowsAsync(
                    iterator.next(),
                    null,
                    "Property rawNextPageAsync",
                );
            });
        });

        describe("#[@@asyncIterator]() with empty pages", () => {
            // The stub pages stand in for native results. Their rows are plain values.
            const originalGetRows = resultsWrapper.getRowsFromResultsWrapper;

            before(() => {
                resultsWrapper.getRowsFromResultsWrapper = (page) => page.rows;
            });

            after(() => {
                resultsWrapper.getRowsFromResultsWrapper = originalGetRows;
            });

            // Builds a ResultSet whose first page is `first`.
            // `pages` maps a paging state to the page that it fetches.
            function createResultSet(first, pages, fetched = []) {
                const rs = new ResultSet({
                    rows: first.rows,
                    meta: first.next
                        ? { pageState: Buffer.from(first.next) }
                        : undefined,
                });
                rs.rawNextPageAsync = async (pageState) => {
                    const key = pageState.toString();
                    fetched.push(key);
                    const page = pages[key];
                    return {
                        rows: page.rows,
                        getPagingState: () =>
                            page.next ? Buffer.from(page.next) : null,
                    };
                };
                return rs;
            }

            it("should stop at an empty first page that has a paging state", async () => {
                const fetched = [];
                const rs = createResultSet(
                    { rows: [], next: "p1" },
                    { p1: { rows: [1, 2], next: null } },
                    fetched,
                );
                // BUG (issue 680): rows of the next page are lost.
                assert.deepStrictEqual(
                    await helper.asyncIteratorToArray(rs),
                    [],
                );
                assert.deepStrictEqual(fetched, []);
            });

            it("should stop at an empty middle page that has a paging state", async () => {
                const rs = createResultSet(
                    { rows: [0], next: "p1" },
                    {
                        p1: { rows: [], next: "p2" },
                        p2: { rows: [1, 2], next: null },
                    },
                );
                // BUG (issue 680): rows of the last page are lost.
                assert.deepStrictEqual(
                    await helper.asyncIteratorToArray(rs),
                    [0],
                );
            });

            it("should stop at the first of several empty pages", async () => {
                const rs = createResultSet(
                    { rows: [0], next: "p1" },
                    {
                        p1: { rows: [], next: "p2" },
                        p2: { rows: [], next: "p3" },
                        p3: { rows: [1], next: null },
                    },
                );
                // BUG (issue 680): rows of the last page are lost.
                assert.deepStrictEqual(
                    await helper.asyncIteratorToArray(rs),
                    [0],
                );
            });

            it("should return the rows before an empty last page", async () => {
                const rs = createResultSet(
                    { rows: [0], next: "p1" },
                    {
                        p1: { rows: [1], next: "p2" },
                        p2: { rows: [], next: null },
                    },
                );
                assert.deepStrictEqual(
                    await helper.asyncIteratorToArray(rs),
                    [0, 1],
                );
            });

            it("should end without an error when rawNextPageAsync is not set on an empty first page", async () => {
                const rs = new ResultSet({
                    rows: [],
                    meta: { pageState: Buffer.from("p1") },
                });
                // BUG (issue 680): the iterator ignores the paging state.
                assert.deepStrictEqual(
                    await helper.asyncIteratorToArray(rs),
                    [],
                );
            });

            it("should not fetch when an empty first page has no paging state", async () => {
                const fetched = [];
                const rs = createResultSet({ rows: [] }, {}, fetched);
                assert.deepStrictEqual(
                    await helper.asyncIteratorToArray(rs),
                    [],
                );
                assert.deepStrictEqual(fetched, []);
            });
        });

        describe("#isPaged()", () => {
            it("should return false when page state is not defined", () => {
                const rs = new ResultSet({ rows: [100] });
                assert.strictEqual(rs.isPaged(), false);
            });

            it("should return false when page state is undefined", () => {
                const rs = new ResultSet({
                    rows: [100],
                    meta: { pageState: undefined },
                });
                assert.strictEqual(rs.isPaged(), false);
            });

            it("should return true when page state is set", () => {
                const rs = new ResultSet({
                    rows: [100],
                    meta: { pageState: utils.allocBuffer(1) },
                });
                assert.strictEqual(rs.isPaged(), true);
            });
        });
    }
});
