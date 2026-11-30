require('dotenv').config();

const express = require('express');
const cors = require('cors');
const util = require('util');
const path = require('path');
const matchmakingController = require("./controllers/matchmakingController");
const friendRoomController = require("./controllers/friendRoomController");
const customTrainingWordsController = require("./controllers/customTrainingWordsController");
const modeEntryController = require("./controllers/modeEntryController");
const tutorialStateController = require("./controllers/tutorialStateController");
const remoteConfigService = require("./services/remoteConfigService");
const { formatChinaIsoDateTime } = require("./services/timeService");

const app = express();
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "0.0.0.0";
const requestJsonLimit = process.env.REQUEST_JSON_LIMIT || "256kb";
const enableVerboseRequestLogs =
    process.env.ENABLE_VERBOSE_REQUEST_LOGS === "true" ||
    process.env.NODE_ENV !== "production";

app.disable("x-powered-by");
app.use(cors());
app.use(
    "/remote-config/profiler",
    express.raw({
        type: "*/*",
        limit: process.env.PROFILER_UPLOAD_LIMIT || "4mb"
    }),
    require("./routes/profilerUpload")
);
app.use(express.json({ limit: requestJsonLimit }));
app.use(express.urlencoded({ extended: true, limit: requestJsonLimit }));

const audioRoot = path.join(__dirname, "audio");
app.use(
    "/audio",
    express.static(audioRoot, {
        fallthrough: false,
        immutable: true,
        maxAge: "30d"
    })
);

const fontRoot = process.env.FONT_STATIC_ROOT || "/www/wwwroot/Fonts";
app.use(
    "/static/fonts",
    express.static(fontRoot, {
        fallthrough: false,
        immutable: true,
        maxAge: "30d",
        setHeaders: (res, filePath) => {
            if (filePath.endsWith(".otf")) {
                res.type("font/otf");
            } else if (filePath.endsWith(".ttf")) {
                res.type("font/ttf");
            }
        }
    })
);

function summarizePayload(payload) {
    if (payload == null) {
        return "null";
    }

    const inspected = util.inspect(payload, {
        depth: enableVerboseRequestLogs ? 4 : 2,
        breakLength: 120,
        maxArrayLength: enableVerboseRequestLogs ? 50 : 10
    });

    if (enableVerboseRequestLogs || inspected.length <= 500) {
        return inspected;
    }

    return `${inspected.slice(0, 500)}...<truncated>`;
}

app.use((req, res, next) => {
    const startTime = Date.now();
    const payload = req.method === "GET" ? req.query : req.body;
    const privateStudyRequest = /^\/study-session\/(?:word-result|word-group|starter-word-group)\/?$/i.test(req.path);
    const requestUrl = privateStudyRequest ? req.path : req.originalUrl;

	    console.log(
	        `[${formatChinaIsoDateTime()}] -> ${req.method} ${requestUrl} payload=${privateStudyRequest ? "[redacted]" : summarizePayload(payload)}`
	    );

    res.on("finish", () => {
        const duration = Date.now() - startTime;
	        console.log(
	            `[${formatChinaIsoDateTime()}] <- ${req.method} ${requestUrl} status=${res.statusCode} duration=${duration}ms`
	        );
    });

    next();
});

app.use("/basicUserInfo", require("./routes/basicUserInfo"));

// 绑定问卷路由
app.use('/questionnaire', require('./routes/questionnaire'));
app.use("/vocabulary-contribution", require("./routes/vocabularyContribution"));
// 用户游戏数据路由
app.use("/userGameData", require("./routes/userGameData"));
// 设备信息路由
app.use("/device", require("./routes/device"));

app.use("/dailySummary", require("./routes/summary"));
app.use("/progress", require("./routes/progress"));
app.use("/matchmaking", require("./routes/matchmaking"));
app.use("/friend-room", require("./routes/friendRoom"));
app.use("/leaderboard", require("./routes/leaderboard"));
app.use("/custom-training-words", require("./routes/customTrainingWords"));
app.use("/mode-entry", require("./routes/modeEntry"));
app.use("/tutorial-state", require("./routes/tutorialState"));

// 绑定学习会话路由
app.use("/study-session", require("./routes/studySessionRoutes"));
app.use("/action-log", require("./routes/actionLogRoutes"));
app.use("/remote-config", require("./routes/remoteConfig"));
// 绑定微信路由
app.use('/weChat', require('./routes/wechatRoutes'));

app.use((err, req, res, next) => {
	    console.error(
	        `[${formatChinaIsoDateTime()}] !! ${req.method} ${req.originalUrl} unhandled error:`,
	        err
	    );

    if (res.headersSent) {
        return next(err);
    }

    res.status(500).json({ error: "Internal Server Error" });
});

async function startServer() {
    await matchmakingController.initializeMatchmakingSchema();
    await friendRoomController.initializeFriendRoomSchema();
    await customTrainingWordsController.ensureSchema();
    await modeEntryController.ensureSchema();
    await tutorialStateController.ensureSchema();
    await remoteConfigService.ensureSchema();

    app.listen(port, host, () => {
        console.log(`Server running at http://${host}:${port}`);
    });
}

startServer().catch(error => {
    console.error("Server startup failed:", error);
    process.exit(1);
});
