const db = require("../config/db");
const wechat = require("./wechatController");
const { saveResult, buildWordGroup, buildStarterWordGroup } = require("../services/wordRecommendationService");

function resolveEditorUser(req, env = process.env) {
    const id = Number(env.WORD_RECOMMENDATION_EDITOR_USER_ID);
    const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
    const localMain = env.DB_NAME === "forgeti" &&
        env.WORD_RECOMMENDATION_EDITOR_LOCAL_MAIN === "true" && req.socket.localPort === 3000;
    if (env.NODE_ENV !== "development" || env.HOST !== "127.0.0.1" ||
        !["localhost", "127.0.0.1", "::1"].includes(env.DB_HOST) ||
        Number(env.DB_PORT) !== 3306 || (env.DB_NAME !== "forgeti_test" && !localMain) ||
        !loopback.includes(req.socket.remoteAddress) || req.hostname !== "127.0.0.1" ||
        req.get("origin") || req.get("x-forwarded-for") || !Number.isSafeInteger(id) || id <= 0) {
        return null;
    }
    return { user_id: id };
}

function createHandlers({ database = db, resolveUser = wechat.resolveWechatUserByLoginCode,
    enabled = () => process.env.ENABLE_DYNAMIC_WORD_RECOMMENDATION === "true" } = {}) {
    function authenticated(operation) {
        return async (req, res) => {
            if (!enabled()) return res.status(404).json({ success: false, message: "Not found" });
            const code = req.body?.login_code;
            let user;
            if (req.body?.editor_test === true) {
                user = resolveEditorUser(req);
                if (!user) return res.status(401).json({ success: false, message: "Editor test login is not enabled" });
            } else {
                if (typeof code !== "string" || !code.trim() || code.length > 512) {
                    return res.status(401).json({ success: false, message: "WeChat login is required" });
                }
                try {
                    user = await resolveUser(code);
                } catch (error) {
                    console.warn("Word recommendation identity check failed", error.code || error.name);
                    return res.status(503).json({ success: false, message: "WeChat login unavailable" });
                }
            }
            if (!user?.user_id) return res.status(401).json({ success: false, message: "Invalid WeChat login" });

            try {
                const result = await operation(database, user.user_id, req.body);
                return res.json({ success: true, ...result });
            } catch (error) {
                if (error.statusCode) {
                    return res.status(error.statusCode).json({ success: false, message: error.message, code: error.code });
                }
                console.error("Word recommendation request failed", error.code || error.name);
                return res.status(500).json({ success: false, message: "Server error" });
            }
        };
    }

    return {
        wordResult: authenticated(async (...args) => ({ result: await saveResult(...args) })),
        wordGroup: authenticated(buildWordGroup),
        starterWordGroup: authenticated(buildStarterWordGroup)
    };
}

module.exports = { ...createHandlers(), createHandlers, resolveEditorUser };
