const db = require("../config/db");
const wechat = require("./wechatController");
const { saveResult, buildWordGroup } = require("../services/wordRecommendationService");

function createHandlers({ database = db, resolveUser = wechat.resolveWechatUserByLoginCode,
    enabled = () => process.env.ENABLE_DYNAMIC_WORD_RECOMMENDATION === "true" } = {}) {
    function authenticated(operation) {
        return async (req, res) => {
            if (!enabled()) return res.status(404).json({ success: false, message: "Not found" });
            const code = req.body?.login_code;
            if (typeof code !== "string" || !code.trim() || code.length > 512) {
                return res.status(401).json({ success: false, message: "WeChat login is required" });
            }
            let user;
            try {
                user = await resolveUser(code);
            } catch (error) {
                console.warn("Word recommendation identity check failed", error.code || error.name);
                return res.status(503).json({ success: false, message: "WeChat login unavailable" });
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
        wordGroup: authenticated(buildWordGroup)
    };
}

module.exports = { ...createHandlers(), createHandlers };
