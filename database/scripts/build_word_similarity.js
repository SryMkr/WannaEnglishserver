const { CACHE_SIZE, getSimilarity, compareStatic } = require("../../services/wordSimilarity");
const { loadCatalog } = require("../../services/wordRecommendationService");

function offer(bucket, candidate) {
    if (bucket.length === CACHE_SIZE && compareStatic(bucket.at(-1), candidate) <= 0) return;
    let low = 0;
    let high = bucket.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (compareStatic(bucket[mid], candidate) <= 0) low = mid + 1;
        else high = mid;
    }
    bucket.splice(low, 0, candidate);
    if (bucket.length > CACHE_SIZE) bucket.pop();
}

function buildPrefixes(entries) {
    const buckets = entries.map(() => Array.from({ length: 6 }, () => []));
    const scratch = new Uint16Array(1 + entries.reduce((longest, word) => Math.max(longest, word.chars.length), 0));
    function offerTarget(sourceIndex, target, candidate) {
        offer(buckets[sourceIndex][0], candidate);
        for (const bank of target.banks) offer(buckets[sourceIndex][bank], candidate);
    }
    // Calculate the symmetric scores once, then rank each direction separately.
    for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
            const a = entries[i];
            const b = entries[j];
            const pair = getSimilarity(a, b, scratch);
            offerTarget(i, b, { id: b.id, ...pair });
            offerTarget(j, a, { id: a.id, ...pair });
        }
    }
    return buckets;
}

async function main() {
    require("dotenv").config({ quiet: true });
    const args = process.argv.slice(2);
    const expected = args.find(arg => arg.startsWith("--database="))?.slice("--database=".length);
    const write = args.includes("--write");
    if (write && expected !== "forgeti_test") throw new Error("Cache writes are limited to forgeti_test");
    if (!expected || !["forgeti", "forgeti_test"].includes(expected) || expected !== process.env.DB_NAME ||
        (expected === "forgeti" && !["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST))) {
        throw new Error("Use --database=forgeti_test or a verified local --database=forgeti");
    }
    const db = require("../../config/db");
    try {
        const [[target]] = await db.query("SELECT DATABASE() AS name");
        if (target.name !== expected) throw new Error("Connected to a different database");
        const { entries, version } = await loadCatalog(db);
        const buckets = buildPrefixes(entries);
        let rowCount = 0;
        let pending = [];
        async function flush() {
            if (pending.length === 0) return;
            await db.query(
                `INSERT INTO word_similarity
                 (data_version, source_word_id, target_bank_code, rank_no, target_word_id,
                  spelling_score, base_score, compound_score, similarity_score, relation)
                 VALUES ? ON DUPLICATE KEY UPDATE data_version = word_similarity.data_version`,
                [pending]
            );
            pending = [];
        }
        for (const [index, entry] of entries.entries()) {
            for (const [bank, rows] of buckets[index].entries()) {
                rowCount += rows.length;
                if (!write) continue;
                for (const [rank, row] of rows.entries()) {
                    pending.push([version, entry.id, bank, rank + 1, row.id, row.o, row.r, row.c, row.s, row.relation]);
                    if (pending.length === 500) await flush();
                }
            }
        }
        await flush();
        console.log(JSON.stringify({ database: expected, words: entries.length, rows: rowCount, version, write }));
    } finally {
        await db.end();
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error("Word similarity cache generation failed:", error.code || error.message);
        process.exitCode = 1;
    });
}

module.exports = { buildPrefixes };
