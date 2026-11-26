const { createHash } = require("node:crypto");

const CACHE_SIZE = 20;
const RELATION_PRIORITY = { none: 0, spelling: 1, shared_base: 2, compound_component: 3 };

function parseList(value) {
    try {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function normalize(value) {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function buildCatalog(rows) {
    const forms = new Set(rows.map(row => normalize(row.word_form)));
    const entries = rows.map(row => {
        const word = normalize(row.word_form);
        const structure = parseList(row.structure);
        const roots = structure.filter(item => item?.role === "root");
        const base = normalize(roots[0]?.part);
        const rootId = Number(roots[0]?.refID);
        const affix = structure.some(item => ["prefix", "suffix"].includes(item?.role) && normalize(item.part));
        const derived = row.word_type === "morphology" && roots.length === 1 && affix &&
            forms.has(base) && base !== word && Number.isInteger(rootId) && rootId > 0;
        const compound = row.word_type === "compound";
        const words = structure.filter(item => item?.role === "word").map(item => normalize(item.part)).filter(Boolean);
        return {
            id: Number(row.word_id), word, chars: Array.from(word), compound,
            base: derived ? base : null,
            rootId: derived ? rootId : null,
            parts: compound ? (words.length >= 2 ? [...new Set(words)].sort() : []) : [word],
            banks: [...new Set(parseList(row.language_level_codes).map(Number).filter(code => code >= 1 && code <= 5 && Number.isInteger(code)))].sort()
        };
    }).filter(row => row.word).sort((a, b) => a.id - b.id);
    const version = createHash("sha256")
        .update(JSON.stringify(["similarity-v1", entries]))
        .digest("hex");
    return { entries, byId: new Map(entries.map(entry => [entry.id, entry])), version };
}

function distance(a, b, scratch) {
    const row = scratch ?? new Uint16Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) row[j] = j;
    for (let i = 1; i <= a.length; i++) {
        let diagonal = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const above = row[j];
            row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + (a[i - 1] !== b[j - 1]));
            diagonal = above;
        }
    }
    return row[b.length];
}

function getSimilarity(a, b, scratch) {
    const total = a.chars.length + b.chars.length;
    const longest = Math.max(a.chars.length, b.chars.length);
    const spellingNumerator = longest - distance(a.chars, b.chars, scratch);
    const sharedBase = a.base === b.word ? a.base : b.base === a.word ? b.base
        : a.base && a.base === b.base && a.rootId === b.rootId ? a.base : null;
    const baseNumerator = sharedBase ? 2 * Array.from(sharedBase).length : 0;
    let componentNumerator = 0;
    if (a.compound || b.compound) {
        for (const part of a.parts) {
            if (b.parts.includes(part)) componentNumerator += 2 * Array.from(part).length;
        }
    }
    const o = spellingNumerator / longest;
    const r = Math.min(baseNumerator, total) / total;
    const c = Math.min(componentNumerator, total) / total;
    // Compare fractions before rounding; marked morphology wins an exact tie.
    const labelled = [
        [spellingNumerator * total, "spelling"],
        [Math.min(baseNumerator, total) * longest, "shared_base"],
        [Math.min(componentNumerator, total) * longest, "compound_component"]
    ];
    let best = 0;
    let relation = "none";
    for (const [scaled, name] of labelled) {
        if (scaled > 0 && scaled >= best) [best, relation] = [scaled, name];
    }
    return { o, r, c, s: Math.max(o, r, c), relation };
}

function compareStatic(a, b) {
    return b.s - a.s || RELATION_PRIORITY[b.relation] - RELATION_PRIORITY[a.relation] || a.id - b.id;
}

function compareDynamic(a, b) {
    return b.score - a.score || b.s - a.s || a.id - b.id;
}

function chooseRankedWords({ anchor, candidates, excluded, familiarity, cache = [], count, random = Math.random }) {
    if (!count) return [];
    const eligible = new Map(candidates.filter(word => !excluded.has(word.id)).map(word => [word.id, word]));
    const seen = new Set();
    const ranked = [];
    function score(pair) {
        seen.add(pair.id);
        if (!eligible.has(pair.id)) return;
        const value = familiarity.get(pair.id) ?? 0;
        ranked.push({ ...pair, score: pair.s * (1 - value) });
    }

    for (const pair of cache) score(pair);
    ranked.sort(compareDynamic);
    // Equality cannot stop the scan because an uncached word may win the tie.
    if (!(cache.length === CACHE_SIZE && ranked[count - 1]?.score > cache.at(-1).s)) {
        for (const word of eligible.values()) {
            if (!seen.has(word.id)) score({ id: word.id, ...getSimilarity(anchor, word) });
        }
        ranked.sort(compareDynamic);
    }
    const chosen = ranked.filter(pair => pair.score > 0).slice(0, count);
    const chosenIds = new Set(chosen.map(pair => pair.id));
    const remaining = [...eligible.keys()].filter(id => !chosenIds.has(id));
    while (chosen.length < count && remaining.length > 0) {
        const index = Math.floor(random() * remaining.length);
        const id = remaining[index];
        remaining[index] = remaining.at(-1);
        remaining.pop();
        chosen.push({ id, ...getSimilarity(anchor, eligible.get(id)), score: 0, fallback: true });
    }
    return chosen;
}

module.exports = { CACHE_SIZE, buildCatalog, getSimilarity, compareStatic, chooseRankedWords };
