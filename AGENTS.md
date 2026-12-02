# StageLink 维护约定

- 共享协议及校验位于 packages/contracts。HTTP 与 WebSocket 入口调用同一套授权和状态规则。
- 所有状态转换、请求结果和业务事件在 SQLite 事务内提交，事务结束后再通知浏览器。
- 页面使用中文。说明与注释解释具体业务语义；测试数据标注为虚构。
- 根目录使用 npm ci、npm run lint、npm run build、npm test、npm run test:e2e、npm run test:smoke。Playwright 和 smoke 使用构建后的页面。
- 本地开发用 npm run dev，启动单进程构建版用 npm start。新增数据库版本时追加迁移，保留旧库升级路径。
