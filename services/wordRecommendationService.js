const { evaluateWordResult, updateFamiliarity } = require("./wordFamiliarity");
const { CACHE_SIZE, buildCatalog, chooseRankedWords } = require("./wordSimilarity");
const { getWordBankLevelCode, normalizeWordBank } = require("./wordBankService");
const { formatChinaDate } = require("./timeService");

const GROUP_SIZE = 7;
const STARTER_MAX_LENGTHS = [4, 4, 5, 5, 5, 6, 6];

function fail(statusCode, message, code) {
    throw Object.assign(new Error(message), { statusCode, code });
}

function sessionId(value) {
    const id = typeof value === "number" ? String(value) : value;
    if (typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id) ||
        (typeof value === "number" && !Number.isSafeInteger(value)) || BigInt(id) > 9223372036854775807n) {
        fail(400, "Invalid session_id");
    }
    return id;
}

function bankCode(value) {
    if (typeof value !== "string" || !value.trim() || value.length > 32) fail(400, "Invalid word_bank");
    const normalized = normalizeWordBank(value);
    const code = getWordBankLevelCode(normalized);
    if (normalized && code === null) fail(400, "Unsupported word_bank");
    return code ?? 0;
}

function storedResult(row) {
    return typeof row.familiarity_result === "string" ? JSON.parse(row.familiarity_result) : row.familiarity_result;
}

async function getSession(executor, id, userId, lock = false) {
    const [rows] = await executor.execute(
        `SELECT s.word_id, v.word_form, s.familiarity_result
         FROM user_study_session_summary s
         INNER JOIN vocabulary v ON v.word_id = s.word_id
         WHERE s.session_id = ? AND s.user1_id = ? AND s.play_mode = 'local_practice'
           AND s.user2_id IS NULL AND s.match_room_id IS NULL${lock ? " FOR UPDATE OF s" : ""}`,
        [id, userId]
    );
    if (!rows.length) fail(404, "Independent practice session not found");
    return rows[0];
}

async function saveResult(db, userId, payload) {
    const id = sessionId(payload.session_id);
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const row = await getSession(connection, id, userId, true);
        const existing = storedResult(row);
        if (existing) {
            await connection.commit();
            return existing;
        }

        const result = evaluateWordResult(row.word_form, payload);
        const keys = [userId, row.word_id];
        if (result.q !== null) {
            // Ensure a row exists before locking it, including concurrently observed new words.
            await connection.execute(
                `INSERT INTO user_word_progress (user_id, word_id, word_proficiency, study_count)
                 VALUES (?, ?, 0, 0) ON DUPLICATE KEY UPDATE word_id = user_word_progress.word_id`,
                keys
            );
        }
        const [progress] = await connection.execute(
            `SELECT word_proficiency, familiarity_sample_count FROM user_word_progress
             WHERE user_id = ? AND word_id = ?${result.q !== null ? " FOR UPDATE" : ""}`,
            keys
        );
        const observed = Number(progress[0]?.familiarity_sample_count || 0);
        const previous = observed ? Number(progress[0].word_proficiency) : null;
        result.familiarity_before = previous;
        result.familiarity_after = updateFamiliarity(previous, result.q);
        result.familiarity_sample_count = observed + (result.q !== null ? 1 : 0);

        if (result.q !== null) {
            await connection.execute(
                `UPDATE user_word_progress
                 SET word_proficiency = ?, familiarity_sample_count = familiarity_sample_count + 1,
                     study_count = study_count + ?, last_studied_at = IF(?, CURRENT_TIMESTAMP, last_studied_at)
                 WHERE user_id = ? AND word_id = ?`,
                [result.familiarity_after, Number(result.counts_as_study), result.counts_as_study, ...keys]
            );
        }
        await connection.execute(
            "UPDATE user_study_session_summary SET familiarity_result = ? WHERE session_id = ?",
            [JSON.stringify(result), id]
        );
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function loadCatalog(db) {
    const [rows] = await db.execute(
        `SELECT v.word_id, v.word_form, v.word_type, v.structure, vlr.language_level_codes
         FROM vocabulary v LEFT JOIN vocabulary_level_relation vlr ON vlr.word_id = v.word_id
         ORDER BY v.word_id`
    );
    return buildCatalog(rows);
}

async function loadPriorityWords(db, userId) {
    const [[longTerm], [today]] = await Promise.all([
        db.execute(
            `SELECT word_id FROM user_custom_training_word
             WHERE user_id = ? ORDER BY sort_order, word_id LIMIT 5`,
            [userId]
        ),
        db.execute(
            `SELECT word_id FROM user_custom_training_today_word
             WHERE user_id = ? AND china_date = ? ORDER BY sort_order, word_id LIMIT 6`,
            [userId, formatChinaDate()]
        )
    ]);
    return [...longTerm, ...today];
}

async function loadFamiliarity(db, userId) {
    const [rows] = await db.execute(
        "SELECT word_id, word_proficiency FROM user_word_progress WHERE user_id = ? AND familiarity_sample_count > 0",
        [userId]
    );
    return new Map(rows.map(row => [
        Number(row.word_id),
        Math.min(1, Math.max(0, Number(row.word_proficiency)))
    ]));
}

async function loadCache(db, version, anchor, bank) {
    try {
        const [rows] = await db.execute(
            `SELECT target_word_id AS id, rank_no, spelling_score AS o, base_score AS r,
                    compound_score AS c, similarity_score AS s, relation
             FROM word_similarity WHERE data_version = ? AND source_word_id = ? AND target_bank_code = ?
             ORDER BY rank_no LIMIT ${CACHE_SIZE}`,
            [version, anchor.id, bank]
        );
        // An interrupted cache fill is usable only once the entire ordered prefix exists.
        return rows.length === CACHE_SIZE && rows.every((row, index) => row.rank_no === index + 1) ? rows : [];
    } catch (error) {
        if (error.code === "ER_NO_SUCH_TABLE") return [];
        throw error;
    }
}

async function buildStarterWordGroup(db, userId, payload, random = Math.random) {
    const bank = bankCode(payload.word_bank);
    const [catalog, priorityRows, familiarity] = await Promise.all([
        loadCatalog(db),
        loadPriorityWords(db, userId),
        loadFamiliarity(db, userId)
    ]);
    const bankCandidates = catalog.entries.filter(entry =>
        (!bank || entry.banks.includes(bank)) && /^[a-z]+$/.test(entry.word)
    );
    const shortAnchors = bankCandidates.filter(entry => entry.word.length >= 3 &&
        entry.word.length <= STARTER_MAX_LENGTHS[0]);
    const anchorPool = shortAnchors.length ? shortAnchors
        : bankCandidates.filter(entry => entry.word.length >= 3 && entry.word.length <= 6);
    const fallbackAnchorPool = anchorPool.length ? anchorPool : bankCandidates
        .filter(entry => entry.word.length === Math.min(...bankCandidates.map(item => item.word.length)));
    if (!fallbackAnchorPool.length) fail(409, "No eligible words in this bank", "INSUFFICIENT_WORDS");

    const words = [];
    const selected = new Set();
    const excluded = new Set();
    function add(entry, source) {
        selected.add(entry.word);
        excluded.add(entry.id);
        words.push({ word_id: entry.id, word: entry.word, source });
    }
    const anchor = fallbackAnchorPool[Math.floor(random() * fallbackAnchorPool.length)];
    add(anchor, "random");

    for (const { word_id: id } of priorityRows) {
        const entry = catalog.byId.get(Number(id));
        if (entry && !selected.has(entry.word)) add(entry, "custom");
        if (words.length === GROUP_SIZE) return { eligible: true, words };
    }

    const cache = await loadCache(db, catalog.version, anchor, bank);
    while (words.length < GROUP_SIZE) {
        const limit = STARTER_MAX_LENGTHS[words.length];
        const remaining = bankCandidates.filter(entry => !selected.has(entry.word));
        let candidates = remaining.filter(entry => entry.word.length >= 3 && entry.word.length <= limit);
        if (!candidates.length && limit < 6)
            candidates = remaining.filter(entry => entry.word.length >= 3 && entry.word.length <= 6);
        if (!candidates.length && remaining.length) {
            const shortestLength = Math.min(...remaining.map(entry => entry.word.length));
            candidates = remaining.filter(entry => entry.word.length === shortestLength);
        }
        const [recommended] = chooseRankedWords({
            anchor, candidates, excluded, familiarity, cache, count: 1, random
        });
        if (!recommended) fail(409, "Not enough distinct words in this bank", "INSUFFICIENT_WORDS");
        add(catalog.byId.get(recommended.id), recommended.fallback ? "random" : "recommended");
        words[words.length - 1] = {
            ...words[words.length - 1],
            relation: recommended.relation,
            similarity: recommended.s,
            recommendation_score: recommended.score
        };
    }
    return { eligible: true, reference_word: { word_id: anchor.id, word: anchor.word }, words };
}

async function buildWordGroup(db, userId, payload, random = Math.random) {
    const id = sessionId(payload.previous_session_id);
    const bank = bankCode(payload.word_bank);
    const session = await getSession(db, id, userId);
    const previous = storedResult(session);
    if (!previous) fail(409, "Previous session is not settled", "PREVIOUS_SESSION_PENDING");
    if (!previous.can_anchor_group) fail(409, "Previous session did not complete", "PREVIOUS_SESSION_NOT_COMPLETED");

    const [catalog, priorityRows, familiarity] = await Promise.all([
        loadCatalog(db),
        loadPriorityWords(db, userId),
        loadFamiliarity(db, userId)
    ]);
    const anchor = catalog.byId.get(Number(session.word_id));
    if (!anchor) fail(409, "Previous word is unavailable");
    const excluded = new Set([anchor.id]);
    const priority = [];
    for (const { word_id: wordId } of priorityRows) {
        const id = Number(wordId);
        if (excluded.has(id) || !catalog.byId.has(id)) continue;
        excluded.add(id);
        priority.push({ id, source: "custom", relation: null, score: null });
        if (priority.length === GROUP_SIZE) break;
    }
    const count = GROUP_SIZE - priority.length;
    const candidates = bank ? catalog.entries.filter(entry => entry.banks.includes(bank)) : catalog.entries;
    const cache = count ? await loadCache(db, catalog.version, anchor, bank) : [];
    const recommended = chooseRankedWords({ anchor, candidates, excluded, familiarity, cache, count, random });
    if (priority.length + recommended.length < GROUP_SIZE) fail(409, "Not enough distinct words in this bank", "INSUFFICIENT_WORDS");
    return {
        reference_word: { word_id: anchor.id, word: anchor.word },
        words: [...priority, ...recommended.map(pair => ({
            ...pair, source: pair.fallback ? "random" : "recommended"
        }))].map(({ id, source, relation, score, s }) => ({
            word_id: id, word: catalog.byId.get(id).word, source, relation,
            similarity: s ?? null, recommendation_score: score
        }))
    };
}

module.exports = { saveResult, buildWordGroup, buildStarterWordGroup, loadCatalog };
