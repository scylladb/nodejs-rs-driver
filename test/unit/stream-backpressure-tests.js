"use strict";

const assert = require("assert");
const proxyquire = require("proxyquire").noCallThru();

class FakeResultSet {
    constructor(rawResult, _encoder, pagingState) {
        this.rows = rawResult.rows;
        this.rowLength = this.rows.length;
        this.rawPageState = pagingState || undefined;
    }
}

const Client = proxyquire("../../lib/client", {
    "./types/result-set": FakeResultSet,
});

const PAGES = 50;
const ROWS_PER_PAGE = 100;

/**
 * Builds a Client whose native paging calls are replaced by a stub.
 * The stub serves PAGES pages with ROWS_PER_PAGE rows each, and counts the fetched pages.
 * @param {number|undefined} failOnPage 1-based number of a later page (2 or more) that fails to fetch.
 * The first page never fails.
 */
function makeClient(failOnPage) {
    const client = new Client({
        contactPoints: ["127.0.0.1"],
        logLevel: "off",
    });
    client.connected = true;
    let fetched = 0;
    let executionOptions;
    // Progress checkpoint: pageRequested(n) resolves when page n is requested.
    const waiters = new Map();
    const requested = (page) => {
        const resolve = waiters.get(page);
        waiters.delete(page);
        if (resolve) resolve();
    };
    const pageRequested = (page) =>
        fetched >= page
            ? Promise.resolve()
            : new Promise((resolve) => waiters.set(page, resolve));

    const makePage = (page) => ({
        rows: Array.from({ length: ROWS_PER_PAGE }, (_, row) => ({
            page,
            row,
        })),
    });

    client.rustyExecute = async (_query, _params, execOptions) => {
        executionOptions = execOptions;
        fetched = 1;
        requested(1);
        const first = new FakeResultSet(makePage(1), null, Buffer.from([1]));
        first.rawNextPageAsync = async () => {
            fetched++;
            requested(fetched);
            if (fetched === failOnPage) {
                throw new Error("page failed");
            }
            return {
                ...makePage(fetched),
                getPagingState: () =>
                    fetched < PAGES ? Buffer.from([1]) : null,
            };
        };
        return first;
    };

    return {
        client,
        fetchedPages: () => fetched,
        pageRequested,
        executionOptions: () => executionOptions,
    };
}

// The stub and the stream use only promises and process.nextTick. All of them run before
// the next macrotask, so after one setImmediate turn no work is pending: the stream is idle.
// Use it to prove that something did NOT happen. If a stub gets a timer or I/O, it is not enough.
const idle = () => new Promise((resolve) => setImmediate(resolve));

describe("Client#stream() backpressure", function () {
    // The consumer never reads. A throttled stream asks for one page only.
    for (const [name, options] of [
        ["unset", {}],
        ["false", { autoPage: false }],
        ["true", { autoPage: true }],
    ]) {
        it(`does not fetch more pages while paused, autoPage ${name}`, async function () {
            const { client, fetchedPages } = makeClient();
            const stream = client.stream("SELECT * FROM t", [], {
                prepare: true,
                ...options,
            });
            await idle();

            assert.strictEqual(fetchedPages(), 1);
            assert.ok(stream.buffer.length <= ROWS_PER_PAGE);
            // The valve holds because the stream is paused by backpressure.
            assert.strictEqual(stream.paused, true);
            assert.strictEqual(
                stream.readableLength,
                stream.readableHighWaterMark,
            );
        });
    }

    it("fetches more pages after the consumer drained the stream, autoPage true", async function () {
        const { client, fetchedPages, pageRequested } = makeClient();
        const stream = client.stream("SELECT * FROM t", [], {
            prepare: true,
            autoPage: true,
        });
        await idle();
        assert.strictEqual(fetchedPages(), 1);

        for (let i = 0; i < ROWS_PER_PAGE; i++) {
            stream.read();
        }
        await pageRequested(2);
        await idle();
        assert.strictEqual(fetchedPages(), 2);
    });

    for (const autoPage of [undefined, false, true]) {
        it(`delivers all rows in order, autoPage ${autoPage}`, async function () {
            const { client } = makeClient();
            const stream = client.stream("SELECT * FROM t", [], {
                prepare: true,
                autoPage,
            });
            const rows = [];
            for await (const row of stream) {
                rows.push(row);
            }

            assert.strictEqual(rows.length, PAGES * ROWS_PER_PAGE);
            rows.forEach((row, index) => {
                assert.strictEqual(
                    row.page,
                    Math.floor(index / ROWS_PER_PAGE) + 1,
                );
                assert.strictEqual(row.row, index % ROWS_PER_PAGE);
            });
        });

        it(`emits one error when a later page fails, autoPage ${autoPage}`, async function () {
            const { client } = makeClient(3);
            const stream = client.stream("SELECT * FROM t", [], {
                prepare: true,
                autoPage,
            });
            const errors = [];
            const failed = new Promise((resolve) =>
                stream.once("error", resolve),
            );
            stream.on("error", (err) => errors.push(err));
            stream.resume();
            await failed;
            await idle();

            assert.strictEqual(errors.length, 1);
            assert.match(errors[0].message, /page failed/);
        });
    }

    // JavaScript callers can put a function where the parameters or the options belong.
    // The function is replaced by undefined, as in Client#eachRow(), so the execution gets no parameters ([]).
    for (const [name, call] of [
        ["parameters", (client, fn) => client.stream("SELECT * FROM t", fn)],
        ["options", (client, fn) => client.stream("SELECT * FROM t", [], fn)],
    ]) {
        it(`ignores a function in the place of the ${name}`, async function () {
            const { client } = makeClient();
            const stubbed = client.rustyExecute;
            let seenParams = "not called";
            client.rustyExecute = (query, params, ...rest) => {
                seenParams = params;
                return stubbed(query, params, ...rest);
            };
            const stream = call(client, function notACallback() {});
            let count = 0;
            for await (const _row of stream) {
                count++;
            }

            assert.deepStrictEqual(seenParams, []);
            assert.strictEqual(count, PAGES * ROWS_PER_PAGE);
        });
    }

    it("reads query options that are inherited from a prototype", async function () {
        class InheritedOptions {
            get prepare() {
                return true;
            }
            get fetchSize() {
                return 7;
            }
        }
        const { client, executionOptions } = makeClient();
        client.stream("SELECT * FROM t", [], new InheritedOptions());

        // The first execution starts synchronously, so no waiting is needed.
        assert.strictEqual(executionOptions().isPrepared(), true);
        assert.strictEqual(executionOptions().getFetchSize(), 7);
    });
});
