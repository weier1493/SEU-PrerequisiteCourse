# SEU 选课辅助排课器 (SEU-PrerequisiteCourse)

轻量化、可复现、纯前端运行的东南大学选课排课辅助工具：**静态 Web 可视化排课器 + Tampermonkey 两阶段只读油猴桥接脚本**。全校本科生（各学院 / 年级 / 校区）共用同一适配器开箱即用，同时将「高校采集适配器」与「排课核心引擎」解耦，方便后续跨学期维护或适配其他高校。

> **安全与合规承诺**：本工具严格执行**纯本地、纯只读**边界——绝不触发任何选课、抢课、退选或提交接口，不上传一卡通号、密码或登录 `token` 至任何外部服务器。

---

## 双入口使用方式（任选其一）

### 入口一：在线版（推荐，免配置本地文件权限）

1. 在 Edge / Chrome 安装 **Tampermonkey（篡改猴）**，并在扩展详情中开启 **「允许用户脚本」**（旧版浏览器在扩展主页开启「开发者模式」）；
2. 点击直链一键安装油猴脚本：  
   👉 **[安装 seu-xuanke-bridge.user.js](https://github.com/weier1493/SEU-PrerequisiteCourse/releases/latest/download/seu-xuanke-bridge.user.js)**
3. 正常登录东南大学选课系统（`https://newxk.urp.seu.edu.cn/`），在顶部蓝条把想拉取的栏目各点开看一眼第 1 页（无需翻页）；
4. 打开在线排课器（或直接点击选课页右下角浮窗的「打开在线排课器」）：  
   👉 **https://weier1493.github.io/SEU-PrerequisiteCourse/**

### 入口二：GitHub Release 离线单文件版（纯本地双击即用）

1. 前往 **[Releases 最新版本](https://github.com/weier1493/SEU-PrerequisiteCourse/releases/latest)** 下载 `seu-xuanke-*.zip` 并解压；
2. 在浏览器扩展管理 → Tampermonkey 详情中同时开启 **「允许用户脚本」** 和 **「允许访问文件网址」**；
3. 将 `seu-xuanke-bridge.user.js` 拖入浏览器安装；
4. 登录选课页并点开目标栏目第 1 页，直接双击本地的 `xuanke-planner.html`（请保留文件名不要重命名）即可开始排课。

---

## 核心特性

1. **两阶段无损拉取与本地实时筛选（切方案不丢课）**
   - **第 1 阶段**：拉取/刷新「已选 + 必修 + 限选」定下主课骨架，直接读取未截断的原始 `teachingPlace` 教室与时间字段；再次刷新会自动保留多套方案、自定义互斥组与已拉取的第 2 阶段课程，并提示教师/时间/余量变动。
   - **第 2 阶段**：建议**每次勾选一类栏目**（如先拉体育 → 选定上表 → 再拉任选/通选），完整缓存目标栏教学班到本地并在前端实时重算冲突与偏好；切换「方案 A / B」或调整筛选条件即时生效，无需重复拉取。
2. **精准解析与多维筛选**
   - 共享零依赖 `src/core` 核心引擎，支持连续周（`1-16周`）、分段周（`1-8周` / `9-16周`）、离散周（`1-2周,9周,13周`、`1-4,6-8,10-16周`）与单双周。
   - 原生解析东大性别限额字段（`SFXZXB / NSKRL / NVSKRL`），支持性别筛选（不限 / 男 / 女）、避早八、避晚课、隐藏满员。
   - 自动识别同课程号平行班与跨课程号互斥组（中/全英文平行课、“四史”限选），并支持自定义互斥组。
3. **纯交互式多方案排课与备忘清单**
   - 1–16 周逐周切换、默认完整展示 1–13 节（含晚课空槽直接高亮）、可点击的无冲突空槽联动、多套方案（方案 A / B）本地持久化并支持随 JSON 快照完整备份/恢复。
   - 导出 UTF-8 BOM CSV（Excel 双击不乱码）及一键复制「课程号 + 教学班号」选课备忘单。

---

## 本地开发与构建

```bash
# 安装依赖
pnpm install

# 启动本地开发服务器
pnpm dev

# 类型检查与单元测试
pnpm typecheck
pnpm test

# 全量构建（GitHub Pages 静态站 + 单文件离线 HTML + 油猴单文件脚本）
pnpm build
```

## 校准新学期或适配其他高校

- **接口字段变动校准**：在选课页点击右下角油猴浮窗的 **「3. 复制脱敏接口样本」**（已自动脱敏学号、姓名与 Token），提交 Issue 或对照更新 [seu-newxk.ts](src/userscript/adapters/seu-newxk.ts) 即可。
- **扩展其他高校**：实现 [PortalAdapter](src/userscript/adapters/types.ts) 接口并在 [src/userscript/index.ts](src/userscript/index.ts) 注册，排课引擎与 Web 前端无需改动。

## License

[MIT](LICENSE)
