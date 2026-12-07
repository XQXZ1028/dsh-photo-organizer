# 发布清单 / Publishing checklist

目标仓库：`https://github.com/XQXZ1028/dsh-photo-organizer`，包名 `dsh-photo-organizer@1.0.0`。
下面 6 步，前三步必须按顺序，后面可并行。

## 1. 推送仓库

```powershell
cd D:\Programs\DSH\photo-organizer
git remote add origin https://github.com/XQXZ1028/dsh-photo-organizer.git   # 已配置则跳过
git push -u origin main
```

仓库名必须叫 `dsh-photo-organizer`（与包名一致）。**创建满 1 天**才能被收录，CI 会自动检查。

## 2. 发布 npm

```powershell
npm login
npm publish --dry-run    # 先看 19 个文件清单
npm publish
```

发完不要相信 `+ dsh-photo-organizer@1.0.0` 这行输出，新包名经常要等几分钟才真的可装：

```powershell
curl https://registry.npmjs.org/dsh-photo-organizer | Select-String 'dist-tags' -Context 0,3
```

要求 `latest` 等于 `1.0.0`，且 `dist.tarball` 能下载。国内走 npmmirror 的话，若它仍报 `0.0.0-stage`，等几分钟或让它重抓：
`curl -X PUT https://registry.npmmirror.com/dsh-photo-organizer/sync`

## 3. 干净 profile 验装（模拟陌生用户）

```powershell
dsh plugin --profile verify add dsh-photo-organizer
dsh --profile verify
```

进去对任意目录说一句「整理 D:\某目录，先预览」——能看到 `photo_organize` 工具出现即可。验完删掉这个 profile。这一步能抓出只有别人机器上才会犯的错（没有 ffmpeg 的机器应降级而不是报错）。

## 4. 给仓库打 topic

GitHub 仓库页 → About 齿轮 → Topics 填 `dsh-plugin`（也可加 `dsh`、`photo-organizer`）。CI 会查这个。

## 5. 提 PR 收录

```powershell
git clone https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
cp ../photo-organizer/publish/XQXZ1028__dsh-photo-organizer.yml data/plugins/XQXZ1028__dsh-photo-organizer.yml
npm ci
node scripts/generate-readme.mjs   # 本地跑一遍 CI 的校验，出错会非零退出
git checkout -b add-dsh-photo-organizer
git add data/plugins
git commit -m "Add dsh-photo-organizer"
git push
```

PR 正文一句话即可：

> Adds `dsh-photo-organizer` under Vision & Multimodal. One tool (`photo_organize`) that sorts a photo folder into category subfolders; classification runs through a locally installed VLM (ollama or any OpenAI-compatible endpoint), duplicates are split into exact (`重复/`) and perceptual (`重复/相似/`), and every run writes an undo manifest. Installs with `dsh plugin add dsh-photo-organizer`; npm package published as 1.0.0.

## 收录规则里会被核对的点（已按此写过）

- **描述必须属实**：只说功能，不写"最快/最强"。条目里写的「一个工具」「480px 缩略图」「sha256 与 dHash 两层」都能在代码里指出来——`index.js` 只注册 `photo_organize` 一个工具，`lib/media.js:102` 是 480px 盒式缩放，`lib/dup.js` 是 sha256 + dHash 双通道。
- **category 用 `vision`**（Vision & Multimodal）；分类选偏了维护者会自己改，不会打回。
- **文件名 = `url` 推出的 slug**：`<owner>__dsh-photo-organizer.yml`，写错直接红叉。
- **description.en 单行、以句号结尾**；中文以句号结尾。
- **不要手改两个 README**，它们由 `data/plugins/*.yml` 生成。
- **图标**：可选，且必须 GitHub 图床上的**位图**（png/jpg/webp），`icon.svg` 不被接受——想把那张 64×64 的 SVG 用上，先导出成 `assets/icon-180.png` 推上去，再在条目里加 `icon:` 行。
- **截图**：可选，在仓库里放 `screenshots.json`（`["assets/shot-1.png"]`），市场自动展示；不写会从 README 抽图。

## 已知的、可以不做的

- `engines.dsh` 已写 `>=0.2.2-rc.5`：低于它会被判不兼容（本项目只用了 0.2.x 的稳定 API，没有更早版本的兼容层）。
- 没写 `peerDependencies`：本插件不 import 任何 `@deepseek-ai/*` 包，只用 `ctx` 注入的服务，所以不需要（也就没有预发布版本号落进 peer range 的坑）。
- 没提供 `tarball:`：npm 包已发布时不需要；万一以后不发 npm，再按规则加 GitHub Release 附件。
