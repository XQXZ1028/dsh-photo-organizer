# 发布清单 / Publishing checklist

> **当前状态（2026-12-09）**：已提 PR [awesome-dsh-plugin#21961](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/21961)，
> `Submission gate` 与 `check` 两项 CI 全绿（`mergeable_state: clean`），等维护者评审合并。

仓库：`https://github.com/XQXZ1028/dsh-photo-organizer`　包名：`dsh-photo-organizer@1.0.0`

**npm 不是必需的。** 收录与安装都不依赖 npm：不发 npm 只少一个下载量数字。当前走 **GitHub Release 预构建 tarball** 路线，用户装的是成品包，不需要构建授权、不需要 npm 账号。

---

## A. 发版（每次改代码后做一次）

```powershell
cd D:\Programs\DSH\photo-organizer
$v = (Get-Content package.json -Raw | ConvertFrom-Json).version   # 记得先改版本号
git add -A
git commit -m "release v$v"
git push                # 若远端比你新：git fetch origin; git reset --mixed origin/main; git add -A; git commit
git tag "v$v"
git push --tags
```

推 tag 后 `.github/workflows/release.yml` 自动 `npm pack`、把资产改名成 **`dsh-photo-organizer.tgz`**（不带版本号）、挂到 Release 上。等 Actions 跑完（约 1 分钟）检查：

```powershell
curl.exe -sIL -o NUL -w "%{http_code}`n" https://github.com/XQXZ1028/dsh-photo-organizer/releases/latest/download/dsh-photo-organizer.tgz
```

要 `200` 或 `302`。**资产名必须保持不带版本号**，`latest/download/` 只解析 `latest`、文件名照字面取——带版本号资产名的链接会在你下次发版时静默 404。

没等 Actions、想手工发也行：GitHub 仓库页 → Releases → Draft a new release → tag `v1.0.0` → 把本地 `dist\dsh-photo-organizer.tgz` 拖上去。

## B. 手工出一份 tarball（离线 / 想先验）

```powershell
cd D:\Programs\DSH\photo-organizer
Remove-Item *.tgz -ErrorAction SilentlyContinue
npm pack                                  # 产出 dsh-photo-organizer-1.0.0.tgz
New-Item -ItemType Directory -Force dist | Out-Null
Move-Item dsh-photo-organizer-*.tgz dist\dsh-photo-organizer.tgz -Force
tar -tzf dist\dsh-photo-organizer.tgz | Select-Object -First 3   # 应看到 package/…
```

自测安装（已实测通过，297 ms，无 `allowBuilds` 提示）：

```powershell
dsh plugin --profile tgztest add "D:\Programs\DSH\photo-organizer\dist\dsh-photo-organizer.tgz"
dsh --profile tgztest        # 看到 photo_organize 工具即成功
Remove-Item C:\Users\ABC\.dsh\profiles\tgztest -Recurse -Force
```

## C. 收录 PR（仓库满 1 天才能过 CI）

```powershell
git clone https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
cp ../photo-organizer/publish/XQXZ1028__dsh-photo-organizer.yml data/plugins/XQXZ1028__dsh-photo-organizer.yml
npm ci
node scripts/generate-readme.mjs   # 本地跑一遍 CI 的同一套校验
git checkout -b add-dsh-photo-organizer
git add data/plugins
git commit -m "Add dsh-photo-organizer"
git push
```

PR 正文：

> Adds `dsh-photo-organizer` under Vision & Multimodal. One tool (`photo_organize`) that sorts a photo folder into category subfolders; classification runs through a locally installed VLM (ollama or any OpenAI-compatible endpoint), duplicates are split into exact (`重复/`) and perceptual (`重复/相似/`), and every run writes an undo manifest. Ships a prebuilt tarball in Releases (no npm, no build step); installed with `dsh plugin add <tarball url>`.

另外两件小事：仓库 About → Topics 填 `dsh-plugin`；`.gitignore` 之前用网页上传时漏掉了，本次提交补上。

## D. npm：为什么它决定「能不能被搜到」

**2026-12-09 实测 `dshmarket.com/index.json`（GUI 市场真正读的那份，7918 条）：**

- `source.type` 分布 = **`npm: 7918`**，没有第二种来源；每条恰好 1 个 version，`name` 就是 npm 包名
- 全部 7918 条都带 `metadata.category`（来自列表 yaml），说明 feed 是「**已收录 ∩ 已发 npm**」
- 搜索 `dsh-photo-organizer` → **不存在**

所以：**只上列表 ≠ 出现在 DSH 内市场搜索里**。列表给的是网站详情页与 README 行；GUI 的搜索框只认 npm 包。tarball 在这套格式里没有位置。

想被搜到就发一次 npm（名字 `dsh-photo-organizer` 在 npmjs 上**仍是 404，未被占用**）：

1. 备好的入口是仓库根的 `publish.ps1` + `.npmrc`（registry 已锁定 `registry.npmjs.org`，只对本仓库生效，不动全局配置）：
   ```powershell
   $env:NPM_TOKEN = 'npm_...'      # Automation token，不是 Classic
   pwsh ./publish.ps1 -DryRun      # 先看会发哪 21 个文件
   pwsh ./publish.ps1              # 真发
   ```
2. 注册被拦（"检测到网络环境不对"）是 npm 对机房 IP / 代理 IP 的风控：关代理、用手机热点注册。
3. 首次发布自动占用包名；`publishConfig.access = public` 已写好，不会误发成私有。
4. 发布后最多 24 小时（nightly cron `02:23 UTC` 全量 probe）出现在 `index.json`；条目里**不用**手写 npm 字段，registry 映射自动采集。

## 收录规则里会被核对的点（已按此写过）

- **描述必须属实**：只说功能。条目里的「一个工具」「480px 缩略图」「sha256 与 dHash 两层」都能指到代码——`index.js` 只注册 `photo_organize` 一个工具，`lib/media.js:102` 是 480px 盒式缩放，`lib/dup.js` 是 sha256 + dHash 双通道。
- **category 用 `vision`**；选偏了维护者会自己改，不打回。
- **文件名 = `url` 推出的 slug**：`XQXZ1028__dsh-photo-organizer.yml`。
- **description.en 单行、句号结尾**；含 `: ` 必须加引号（当前已加）。
- **`tarball:` 必须是 GitHub Release 托管的 `https` `.tgz`**——现在是 `releases/latest/download/dsh-photo-organizer.tgz`。
- **不要手改两个 README**，它们由 `data/plugins/*.yml` 生成。
- **图标**可选，必须是 GitHub 图床上的**位图**（png/jpg/webp），`icon.svg` 不收；要用就先导出 `assets/icon-180.png` 再在条目里加 `icon:`。
- **截图**可选：在仓库根放 `screenshots.json` 列出 1–8 张图路径。

## 已知的、可以不做的

- `engines.dsh >=0.2.2-rc.5`：低于它判不兼容。
- 没写 `peerDependencies`：本插件不 import 任何 `@deepseek-ai/*`，只用 `ctx` 服务。
- 没发 npm：条目照常工作，只是没有下载量数字。
