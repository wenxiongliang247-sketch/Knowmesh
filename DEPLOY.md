# 知脉 KNOWMESH · Netlify 全自动更新部署指南

这个部署包实现了你要的 **方案二（全自动定时抓取 + 智谱免费 API 提炼 + 公共文章库）**：

- `index.html`：基于 `知脉2.8.11-最终版.html`，打开时自动拉取 `/.netlify/functions/articles` 中最新入库的 AI 文章并合并到星球与抽屉中（失败或本地打开时自动静默回退到内置文章，不影响离线使用）。
- `netlify/functions/fetch-news.js`：**每 6 小时自动运行一次**（见 `netlify.toml`），从公开 RSS 源抓新文章 → 调智谱免费 API 提炼大白话摘要/要点/小测 → 存入 **Netlify Blobs**。
- `netlify/functions/articles.js`：前端公共只读接口，把最新文章库分发给所有访问者。
- `netlify/functions/ai.js`：统一智谱 API 代理接口，用于画布 AI 点评与导入内容智能提炼。

---

## 部署步骤（约 3 分钟）

1. **获取智谱免费 API Key**
   - 登录智谱开放平台（open.bigmodel.cn）创建一个 API Key。
   - 默认使用免费模型 **`glm-4-flash`**（如需换模型可配置环境变量 `ZHIPU_MODEL`）。

2. **上传到 GitHub 并关联 Netlify**
   - 把 `E:\知脉\知脉-Netlify部署包\` 里的全部文件上传到一个 GitHub 仓库。
   - 在 Netlify 中点击 **Add new site → Import an existing project** 选择该仓库。
   - 构建设置保持默认（`netlify.toml` 已配置好 `publish = "."` 和 `functions = "netlify/functions"`）。

3. **配置环境变量**
   - 在 Netlify 项目后台进入 **Site configuration → Environment variables**，新增：
     - `ZHIPU_API_KEY` = 你的智谱 API Key
     - （可选）`ZHIPU_MODEL` = `glm-4-flash`

4. **安装依赖并重新部署**
   - Netlify 检测到 `package.json` 后会自动安装 `@netlify/blobs`。
   - 部署完成后，`fetch-news` 定时函数每 6 小时自动运行一次，所有访问者打开页面就能看到持续更新的 AI 文章！

5. **自定义资讯源**
   - 打开 `netlify/functions/fetch-news.js`，在顶部的 `RSS_FEEDS` 数组里增减你喜欢的公开 RSS 地址即可。
   - 建议保持每次定时运行提炼 **1～2 篇**，最稳定、不会超时，也节省 API 额度。
