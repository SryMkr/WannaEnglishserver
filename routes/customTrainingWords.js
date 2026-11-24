const express = require("express");
const router = express.Router();
const controller = require("../controllers/customTrainingWordsController");

router.get("/", controller.getCustomTrainingWords);
router.put("/", controller.saveCustomTrainingWords);
router.post("/today", controller.getTodayCustomTrainingWords);
router.put("/today", controller.saveTodayCustomTrainingWords);
router.post("/today/reward", controller.claimTodayCustomTrainingReward);

module.exports = router;
