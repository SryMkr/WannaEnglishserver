# 动态选词测试与上线说明

首版只对登录后独立练习（`local_practice`）开放。默认关闭，完成增量迁移后才为测试服务设置 `ENABLE_DYNAMIC_WORD_RECOMMENDATION=true`。旧取词、Session 创建及结束接口维持原协议，取词响应增加 `word_id`。

Unity Editor 本地 `develop` 使用 `http://127.0.0.1:3001`，可以发送 `editor_test: true`。后端仅在 `NODE_ENV=development`、`HOST=127.0.0.1`、MySQL 连接本机 `3306/forgeti_test`，且显式设置 `WORD_RECOMMENDATION_EDITOR_USER_ID` 时接受本机直连。服务端使用配置好的测试账户（默认 Editor 调试账户为 `1002`），忽略请求指定的用户 ID。微信测试和正式服务不配置该变量。

## 接口

微信端两条接口的 JSON 请求各使用一枚新的微信 `login_code`，重试也要获取新码。服务端根据该码取用户，不信任提交的用户 ID。对局必须已经通过现有 `/study-session/create` 拿到 `session_id`，支持使用十进制字符串传输 ID。

- `POST /study-session/word-result`：发送 `login_code`、`session_id`、`scoring_version: 1`、`end_reason`、`cells`。`end_reason` 取 `spelling_complete`、`player_health_zero`、`opponent_health_zero`、`abandoned` 或 `error`。`cells` 按目标词字母顺序，每格一项。返回 `{ success, result }`；重复请求返回该局第一次提交的结果。
- `POST /study-session/word-group`：发送 `login_code`、`previous_session_id`（上一组实际末词的对局 ID）、`word_bank`（现有词库名称、别名或 `random`）。返回 `{ success, reference_word, words }`，`words` 按顺序包含七项，每项含 `word_id`、`word`、`source`、`similarity`、`recommendation_score` 和 `relation`。先取长期自选词及当日解锁词，各按保存顺序；然后从所选词库补齐。`PREVIOUS_SESSION_PENDING` 是可重试的 `409`；退出或异常结算不能作为组尾。

每格的例子如下。`letter` 和 `owner` 指结算瞬间状态，空格两者均为 `null`。`first_action` 只记录该玩家在这一格的首次放字或质疑，没操作填 `null`。质疑的 `letter` 是被质疑的字母，成功后若清空后的第一次落位是玩家本人，则记录 `player_refill`，否则填 `null`。记录致命动作时，必须先更新证据再触发结算。

```json
{
  "letter": "w",
  "owner": "player",
  "had_challenge_opportunity": false,
  "first_action": { "type": "challenge", "letter": "o", "player_refill": "w" }
}
```

Unity 应在移动到下一词前等待本词的新版结果提交确认，短暂失败可用新登录码重试；最后一词提交后再请求下一组。返回的组只采纳一次，按顺序消费，不在组内重新取推荐。客户端负责提供真实末局和格子事实，后端验证身份、归属及字母并重算得分，不能用本功能作为可信的竞技判分。

## 迁移与验证

1. 确认测试库为 `forgeti_test`，核对两张表、字段、索引及记录数量。经确认后单独执行 `word_recommendation_migration.sql`。DDL 只加两列和 `word_similarity`，不改历史值；`INSTANT` 不重写旧行，但需短暂取得元数据锁。若不能加列，保留开关关闭并检查，不改用会重建表的 DDL。
2. 使用 `node database/scripts/build_word_similarity.js --database=forgeti_test` 只读预估缓存大小；经确认才追加 `--write`，以每批 500 行写入。脚本不会清理旧版本。词库标注、归属或计算方式变化需重新生成；版本不匹配时走精确计算。
3. 重跑迁移确认幂等；复查两张旧表的行数、旧进度和新增索引。运行 `node --test test/wordRecommendation.test.js`，再用新登录码跑测试 HTTPS 接口，核对实际写入、重试、下一组承接和旧版取词/统计。
4. 回退只关闭 `ENABLE_DYNAMIC_WORD_RECOMMENDATION`，保留增量字段、历史结算和已学词过滤；不删列、不清理词对缓存，不把测试数据同步到正式库。
