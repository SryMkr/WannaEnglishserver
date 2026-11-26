const RULE_VERSION = 1;
const END_REASONS = new Set([
    "spelling_complete", "player_health_zero", "opponent_health_zero", "abandoned", "error"
]);

function invalid(message) {
    return Object.assign(new Error(message), { statusCode: 400 });
}

function character(value, nullable = false) {
    if (nullable && value === null) return null;
    if (typeof value !== "string" || Array.from(value).length !== 1) {
        throw invalid("Expected one board character");
    }
    return value.toLowerCase();
}

function normalizeCell(cell, expected) {
    if (!cell || typeof cell !== "object" || Array.isArray(cell)) throw invalid("Invalid board cell");
    const letter = character(cell.letter, true);
    const { owner, had_challenge_opportunity: hadOpportunity, first_action: action } = cell;
    if (letter === null ? owner !== null : !["player", "opponent"].includes(owner)) {
        throw invalid("Invalid board cell owner");
    }
    if (typeof hadOpportunity !== "boolean") throw invalid("Missing challenge opportunity");

    let firstAction = null;
    if (action !== null) {
        if (!action || !["place", "challenge"].includes(action.type)) throw invalid("Invalid cell action");
        const actionLetter = character(action.letter);
        firstAction = { type: action.type, letter: actionLetter };
        if (action.type === "challenge" && actionLetter !== expected) {
            firstAction.player_refill = character(action.player_refill ?? null, true);
        } else if (action.player_refill != null) {
            throw invalid("Unexpected refill");
        }
    }
    if (owner === "player" && !firstAction) throw invalid("Missing player action");
    return { letter, owner, had_challenge_opportunity: hadOpportunity, first_action: firstAction };
}

function scoreCell(cell, expected) {
    const action = cell.first_action;
    if (action?.type === "place") return action.letter === expected ? 1 : -1;
    if (action?.type === "challenge") {
        if (action.letter === expected) return -1;
        if (action.player_refill === null) return 1;
        return action.player_refill === expected ? 2 : 0;
    }
    return cell.had_challenge_opportunity ? 1 : 0.5;
}

function evaluateWordResult(word, payload) {
    const { scoring_version: version, end_reason: reason, cells } = payload;
    if (version !== RULE_VERSION) throw invalid("Unsupported scoring_version");
    if (!END_REASONS.has(reason)) throw invalid("Invalid end_reason");
    const expected = Array.from(word.trim().toLowerCase());
    if (!Array.isArray(cells) || !expected.length || cells.length !== expected.length) {
        throw invalid("Board size does not match the word");
    }

    const board = cells.map((cell, index) => normalizeCell(cell, expected[index]));
    const complete = board.every((cell, index) => cell.letter === expected[index]);
    const playerActed = board.some(cell => cell.first_action !== null);
    if (reason === "spelling_complete" && !complete) throw invalid("Board spelling is incomplete");

    const terminal = reason !== "abandoned" && reason !== "error";
    const cellScores = terminal && complete ? board.map((cell, index) => scoreCell(cell, expected[index])) : null;
    const masteredAttempt = terminal && complete && playerActed;
    const q = masteredAttempt
        ? Math.min(1, Math.max(0, (1 + cellScores.reduce((sum, score) => sum + score, 0) / board.length) / 2))
        : !complete && reason === "player_health_zero" ? 0 : null;

    return {
        scoring_version: version,
        end_reason: reason,
        board_complete: complete,
        player_acted: playerActed,
        cells: board,
        cell_scores: cellScores,
        q,
        counts_as_study: masteredAttempt,
        can_anchor_group: terminal
    };
}

function updateFamiliarity(previous, q) {
    return q === null ? previous : previous === null ? q : (previous + q) / 2;
}

module.exports = { evaluateWordResult, updateFamiliarity };
