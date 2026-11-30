const assert = require("node:assert/strict");
const { test } = require("node:test");
const express = require("express");
const { createHandlers, resolveEditorUser } = require("../controllers/wordRecommendationController");
const { evaluateWordResult, updateFamiliarity } = require("../services/wordFamiliarity");
const { buildCatalog, chooseRankedWords, getSimilarity } = require("../services/wordSimilarity");
const { buildStarterWordGroup } = require("../services/wordRecommendationService");
const { buildPrefixes } = require("../database/scripts/build_word_similarity");

const independent = (id, word, banks = [1]) => ({
    word_id: id, word_form: word, word_type: "independent", language_level_codes: banks
});
const challenge = (letter, player_refill) => ({ type: "challenge", letter, player_refill });
const place = letter => ({ type: "place", letter });
const cell = (letter, owner, first_action = null, had_challenge_opportunity = false) =>
    ({ letter, owner, first_action, had_challenge_opportunity });
const payload = (cells, end_reason = "spelling_complete") => ({ scoring_version: 1, end_reason, cells });

test("editor identity is fixed and only available to direct local development requests", () => {
    const env = { NODE_ENV: "development", HOST: "127.0.0.1", DB_HOST: "localhost",
        DB_PORT: "3306", DB_NAME: "forgeti_test", WORD_RECOMMENDATION_EDITOR_USER_ID: "1002" };
    const req = { socket: { remoteAddress: "127.0.0.1", localPort: 3000 }, hostname: "127.0.0.1",
        get: () => undefined, body: { user_id: 123 } };
    const localMainEnv = { ...env, DB_NAME: "forgeti", WORD_RECOMMENDATION_EDITOR_LOCAL_MAIN: "true" };
    assert.deepEqual(resolveEditorUser(req, env), { user_id: 1002 });
    assert.deepEqual(resolveEditorUser(req, localMainEnv), { user_id: 1002 });
    assert.equal(resolveEditorUser(req, { ...localMainEnv, WORD_RECOMMENDATION_EDITOR_LOCAL_MAIN: undefined }), null);
    assert.equal(resolveEditorUser({ ...req, socket: { ...req.socket, localPort: 3001 } }, localMainEnv), null);
    for (const overrides of [
        { NODE_ENV: "production" }, { NODE_ENV: undefined }, { HOST: "0.0.0.0" },
        { DB_HOST: "server" }, { DB_PORT: "3307" }, { DB_NAME: "other" },
        { WORD_RECOMMENDATION_EDITOR_USER_ID: "" }
    ]) {
        assert.equal(resolveEditorUser(req, { ...env, ...overrides }), null);
        assert.equal(resolveEditorUser(req, { ...localMainEnv, ...overrides }), null);
    }
    for (const overrides of [
        { hostname: "example.test" }, { socket: { ...req.socket, remoteAddress: "192.168.1.2" } },
        { get: name => name === "origin" ? "http://example.test" : undefined },
        { get: name => name === "x-forwarded-for" ? "127.0.0.1" : undefined }
    ]) {
        assert.equal(resolveEditorUser({ ...req, ...overrides }, env), null);
        assert.equal(resolveEditorUser({ ...req, ...overrides }, localMainEnv), null);
    }
});

test("scores each completed cell once and distinguishes a challenge opportunity", () => {
    const result = evaluateWordResult("abcdefghi", payload([
        cell("a", "player", place("A")),
        cell("b", "opponent", place("x")),
        cell("c", "opponent", challenge("c")),
        cell("d", "player", challenge("x", "d")),
        cell("e", "opponent", challenge("x", "y")),
        cell("f", "opponent", challenge("x")),
        cell("g", "opponent", null, true),
        cell("h", "opponent"),
        cell("i", "player", place("i"))
    ]));
    assert.deepEqual(result.cell_scores, [1, -1, -1, 2, 0, 1, 1, 0.5, 1]);
    assert.equal(result.q, (1 + 4.5 / 9) / 2);
    assert.equal(result.counts_as_study, true);
});

test("settlement branches and averaging", () => {
    const empty = [cell(null, null)];
    for (const reason of ["abandoned", "error", "opponent_health_zero"]) {
        assert.equal(evaluateWordResult("a", payload(empty, reason)).q, null);
    }
    assert.equal(evaluateWordResult("a", payload(empty, "abandoned")).can_anchor_group, false);
    assert.equal(evaluateWordResult("a", payload([cell("a", "opponent")])).q, null);
    const loss = evaluateWordResult("a", payload(empty, "player_health_zero"));
    assert.equal(loss.q, 0);
    assert.equal(loss.counts_as_study, false);
    assert.equal(updateFamiliarity(0.6, loss.q), 0.3);
    assert.equal(updateFamiliarity(null, 0.8), 0.8);
    assert.equal(updateFamiliarity(0, 0.8), 0.4);
    const completeOnDeath = evaluateWordResult("a", payload([cell("a", "player", challenge("x", "a"))], "player_health_zero"));
    assert.equal(completeOnDeath.q, 1);
    assert.equal(completeOnDeath.counts_as_study, true);
    assert.throws(() => evaluateWordResult("a", payload(empty)), /incomplete/);
    assert.throws(() => evaluateWordResult("a", payload([cell("a", "player")])), /Missing player action/);
});

test("uses known bases and complete compound components, not substrings", () => {
    const catalog = buildCatalog([
        independent(1, "word"),
        independent(2, "work"),
        { ...independent(3, "worker"), word_type: "morphology", structure: [
            { role: "root", part: "work", refID: 12 }, { role: "suffix", part: "er" }
        ] },
        { ...independent(4, "homework"), word_type: "compound", structure: [
            { role: "word", part: "home" }, { role: "word", part: "work" }
        ] },
        independent(5, "workplace")
    ]);
    const pair = (a, b) => getSimilarity(catalog.byId.get(a), catalog.byId.get(b));
    assert.deepEqual(pair(1, 2), { o: 0.75, r: 0, c: 0, s: 0.75, relation: "spelling" });
    assert.deepEqual(pair(2, 3), { o: 2 / 3, r: 0.8, c: 0, s: 0.8, relation: "shared_base" });
    assert.deepEqual(pair(3, 2), pair(2, 3));
    assert.deepEqual(pair(2, 4), { o: 0.5, r: 0, c: 2 / 3, s: 2 / 3, relation: "compound_component" });
    assert.equal(pair(2, 5).c, 0);
});

test("static rank 21 can win dynamically; a lexicographic tie is deterministic", () => {
    const { entries } = buildCatalog([
        independent(1, "abc"),
        ...Array.from({ length: 21 }, (_, index) => independent(index + 2, `abc${String.fromCharCode(97 + index)}`))
    ]);
    const cache = buildPrefixes(entries)[0][1];
    assert.deepEqual(cache.map(row => row.id), Array.from({ length: 20 }, (_, i) => i + 2));
    const options = {
        anchor: entries[0], candidates: entries, excluded: new Set([1]), cache, count: 1,
        familiarity: new Map(cache.map(row => [row.id, 1]))
    };
    assert.equal(chooseRankedWords(options)[0].id, 22);
    assert.equal(chooseRankedWords({ ...options, cache: [] })[0].id, 22);
    assert.equal(chooseRankedWords({ ...options, familiarity: new Map() })[0].id, 2);
});

test("applies the same candidate ranking to players differently and fills zero scores without duplicates", () => {
    const { entries } = buildCatalog([independent(1, "work"), independent(2, "worker"), independent(3, "word")]);
    const options = { anchor: entries[0], candidates: entries, excluded: new Set([1]), count: 2, random: () => 0 };
    const ranked = familiarity => chooseRankedWords({ ...options, familiarity });
    assert.deepEqual(ranked(new Map()).map(row => row.id), [3, 2]);
    assert.deepEqual(ranked(new Map([[3, 0.8]])).map(row => row.id), [2, 3]);
    const fallback = ranked(new Map([[2, 1], [3, 1]]));
    assert.deepEqual(fallback.map(row => row.id), [2, 3]);
    assert.ok(fallback.every(row => row.fallback && row.score === 0));
});

function fixtureDatabase() {
    const sessions = new Map([
        ["40", { word_id: 1, word_form: "work", familiarity_result: null }],
        ["41", { word_id: 2, word_form: "worker", familiarity_result: null }],
        ["42", { word_id: 2, word_form: "worker", familiarity_result: null }]
    ]);
    const progress = new Map([[2, { word_id: 2, word_proficiency: 0.6, familiarity_sample_count: 1, study_count: 3 }]]);
    const vocabulary = ["work", "worker", "homework", "word", "world", "house", "paper", "book", "day", "never"]
        .map((word, index) => independent(index + 1, word, index === 9 ? [2] : [1]));
    let pending = Promise.resolve();
    let updates = 0;
    async function execute(query, args = []) {
        if (query.includes("SELECT 1 FROM user_study_session_summary")) {
            return [Number(args[0]) === 7 ? [{ existing: 1 }] : []];
        }
        if (query.includes("FROM user_study_session_summary")) {
            const session = Number(args[1]) === 7 ? sessions.get(args[0]) : null;
            return [session ? [session] : []];
        }
        if (query.includes("INSERT INTO user_word_progress")) {
            if (!progress.has(args[1])) {
                progress.set(args[1], { word_id: args[1], word_proficiency: 0, familiarity_sample_count: 0, study_count: 0 });
            }
            return [[]];
        }
        if (query.includes("SELECT word_proficiency")) {
            return [progress.has(args[1]) ? [progress.get(args[1])] : []];
        }
        if (query.includes("UPDATE user_word_progress")) {
            const item = progress.get(args[4]);
            item.word_proficiency = args[0];
            item.familiarity_sample_count++;
            item.study_count += args[1];
            updates++;
            return [[]];
        }
        if (query.includes("UPDATE user_study_session_summary")) {
            sessions.get(args[1]).familiarity_result = JSON.parse(args[0]);
            return [[]];
        }
        if (query.includes("FROM vocabulary")) return [vocabulary];
        if (query.includes("user_custom_training_today_word")) return [[{ word_id: 8 }, { word_id: 9 }]];
        if (query.includes("user_custom_training_word")) return [[{ word_id: 1 }, { word_id: 8 }]];
        if (query.includes("familiarity_sample_count > 0")) return [[...progress.values()].filter(item => item.familiarity_sample_count > 0)];
        if (query.includes("FROM word_similarity")) return [[]];
        throw new Error(`Unexpected SQL: ${query}`);
    }
    return {
        get updates() { return updates; },
        addSession(id, wordId, word) {
            sessions.set(id, { word_id: wordId, word_form: word, familiarity_result: null });
        },
        execute,
        async getConnection() {
            const predecessor = pending;
            let release;
            pending = new Promise(resolve => { release = resolve; });
            await predecessor;
            return {
                execute,
                async beginTransaction() {},
                async commit() {},
                async rollback() {},
                release
            };
        }
    };
}

test("starter slots draw from the selected bank and expand their length limits", async () => {
    const vocabulary = ["cat", "play", "CAT", "bye", "apple", "train", "world", "planet",
        "forest", "orange", "extra-long", "sun", "elephant", "wonderful", "explanation", "at", "bat"]
        .map((word, i) => independent(i + 1, word, i === 11 ? [2] : [1]));
    let includePriority = false;
    const db = {
        async execute(sql) {
            if (sql.includes("SELECT 1 FROM user_study_session_summary")) return [[]];
            if (sql.includes("FROM vocabulary")) return [vocabulary];
            if (sql.includes("user_custom_training_today_word")) return [includePriority ? [{ word_id: 13 }, { word_id: 3 }] : []];
            if (sql.includes("user_custom_training_word")) return [includePriority ? [{ word_id: 14 }, { word_id: 1 }] : []];
            if (sql.includes("familiarity_sample_count > 0")) return [[]];
            if (sql.includes("FROM word_similarity")) return [[]];
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };
    async function words(random = () => 0) {
        return (await buildStarterWordGroup(db, 7, { word_bank: "primary" }, random)).words;
    }
    const starter = await words();
    assert.equal(starter[0].word, "cat");
    assert.equal(starter[0].source, "random");
    assert.ok(starter[0].word.length <= 4);
    const anchor = buildCatalog(vocabulary).byId.get(starter[0].word_id);
    const firstCandidatePool = buildCatalog(vocabulary).entries.filter(entry =>
        entry.banks.includes(1) && entry.word.length >= 3 && entry.word.length <= 4 &&
        entry.word !== starter[0].word
    );
    const expected = chooseRankedWords({
        anchor,
        candidates: firstCandidatePool,
        excluded: new Set([starter[0].word_id]),
        familiarity: new Map(),
        count: 1,
        random: () => 0.999
    })[0];
    assert.equal(starter[1].word_id, expected.id);
    assert.equal(starter[1].source, "recommended");
    assert.ok(starter.slice(1).every((row, index) =>
        row.word.length >= 3 && row.word.length <= [4, 5, 5, 5, 6, 6][index]));
    includePriority = true;
    assert.deepEqual((await words()).map(row => row.word).slice(0, 3), ["cat", "wonderful", "elephant"]);
    includePriority = false;
    vocabulary.splice(0, vocabulary.length, ...["melon", "planet", "elephant", "beautiful", "at", "impossible",
        "excellent", "non-word"].map((word, i) => independent(i + 1, word)));
    const expanded = await words();
    assert.equal(expanded.length, 7);
    assert.ok(expanded[0].word.length <= 6);
    assert.equal(new Set(expanded.map(row => row.word)).size, 7);
    vocabulary.pop();
    vocabulary.pop();
    await assert.rejects(words(), { code: "INSUFFICIENT_WORDS" });
});

test("HTTP contract: auth, exactly-once settlement, two anchored groups, and bank filtering", async t => {
    const database = fixtureDatabase();
    let active = false;
    const handlers = createHandlers({
        database, enabled: () => active,
        resolveUser: async code => code === "fixture" ? { user_id: 7 } : code === "other" ? { user_id: 8 } : null
    });
    const app = express();
    app.use(express.json());
    app.post("/study-session/word-result", handlers.wordResult);
    app.post("/study-session/word-group", handlers.wordGroup);
    app.post("/study-session/starter-word-group", handlers.starterWordGroup);
    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.close(resolve)));
    await new Promise(resolve => server.once("listening", resolve));
    async function post(path, body) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/study-session/${path}`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    }
    const group = { login_code: "fixture", previous_session_id: "40", word_bank: "primary" };
    assert.equal((await post("word-group", group)).status, 404);
    assert.equal((await post("starter-word-group", group)).status, 404);
    active = true;
    assert.equal((await post("starter-word-group", { word_bank: "primary" })).status, 401);
    for (const login_code of ["fixture", "other"]) {
        const starter = await post("starter-word-group", { ...group, login_code });
        assert.equal(starter.status, 200);
        assert.equal(starter.body.eligible, true);
        assert.equal(starter.body.words[0].source, "random");
        assert.ok(starter.body.words[0].word.length <= 4);
        assert.ok(starter.body.words.slice(1).some(row => row.source === "recommended"));
        assert.equal(new Set(starter.body.words.map(row => row.word)).size, 7);
        assert.ok(starter.body.words.every(row => row.word !== "never"));
    }
    assert.equal((await post("word-group", { ...group, login_code: "invalid" })).status, 401);
    assert.equal((await post("word-group", { ...group, login_code: "other" })).status, 404);
    assert.equal((await post("word-group", group)).body.code, "PREVIOUS_SESSION_PENDING");
    assert.equal((await post("word-group", { ...group, word_bank: "IELTS" })).status, 400);

    const loss = { login_code: "fixture", session_id: 41, ...payload(
        Array.from({ length: 6 }, () => cell(null, null)), "player_health_zero"
    ) };
    const results = await Promise.all([post("word-result", loss), post("word-result", loss)]);
    assert.equal(results[0].status, 200);
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].body.result.familiarity_after, 0.3);
    assert.equal(database.updates, 1);

    const board = [..."work"].map(letter => cell(letter, "player", place(letter)));
    const settled = await post("word-result", { login_code: "fixture", session_id: 40, ...payload(board) });
    assert.equal(settled.body.result.familiarity_after, 1);
    const first = await post("word-group", group);
    assert.equal(first.status, 200);
    assert.equal(first.body.reference_word.word, "work");
    assert.deepEqual(first.body.words.slice(0, 2).map(row => row.word_id), [8, 9]);
    assert.equal(new Set(first.body.words.map(row => row.word_id)).size, 7);
    assert.ok(first.body.words.every(row => ![1, 10].includes(row.word_id)));

    const noUpdate = await post("word-result", { ...loss, session_id: 42, end_reason: "opponent_health_zero" });
    assert.equal(noUpdate.body.result.familiarity_after, 0.3);
    const last = first.body.words.at(-1);
    database.addSession("43", last.word_id, last.word);
    const lastBoard = [...last.word].map(letter => cell(letter, "opponent"));
    assert.equal((await post("word-result", { ...loss, session_id: "43", ...payload(lastBoard) })).status, 200);
    const next = await post("word-group", { ...group, previous_session_id: "43" });
    assert.equal(next.status, 200);
    assert.equal(next.body.reference_word.word, last.word);
    assert.ok(next.body.words.every(row => row.word_id !== last.word_id));
    assert.equal(database.updates, 2);
});
