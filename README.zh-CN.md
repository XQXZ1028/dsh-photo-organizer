# dsh-photo-organizer

<img src="assets/icon-180.png" width="88" align="right" alt="dsh-photo-organizer 图标">

[English](README.md) · **简体中文**

在对话框里把照片目录丢过来，插件就地开工：本地 VLM 认内容 → 归类 → 搬进子文件夹。
一图一句话，**对话模型只花一次工具调用的 token**（结果就一行字），识图完全在你的机器上跑。

```
你：帮我整理 D:\Photos\2024旅行
它：✅ 已整理 D:\Photos\2024旅行 · 1284 张 · 96.4s · ollama:qwen3-vl:4b-instruct · 识别 1284张 160ms/张
    人物 412 · 风景 388 · 美食 96 · 动物 44 · 建筑 132 · 文档 76 · 活动 88 · 物品 20 · 其他 28
    重复 12(相似 3) → 重复/
    回滚: photo_organize(dir:"D:\Photos\2024旅行", undo:true)
```

## 安装

```bash
dsh plugin --profile <你的profile> add https://github.com/XQXZ1028/dsh-photo-organizer/releases/latest/download/dsh-photo-organizer.tgz
```

以上是 GitHub Release 上的预构建包——与源码树是同一个包，不构建、不弹 `allowBuilds` 授权。
（包发布到 npm 之后，`dsh plugin --profile <你的profile> add dsh-photo-organizer` 同样可用。）

或在 DSH 里让助手装本地目录：`plugin_manager install_bundle target:"<插件目录>"`。装完即刻出现 `photo_organize` 工具，无需重启。

## 先看，再动

默认 `action=move`，会真的搬文件。第一次请说「先预览」：

> 先预览一下 D:\Photos\2024旅行，别动文件

（等价于 `dryRun: true`。）方案满意再去掉这句话。任何一次整理都能一步回滚。

## 能力

- **分类**：人物 / 风景 / 美食 / 动物 / 建筑 / 文档 / 活动 / 物品 / 其他
- **双层去重**：字节级 sha256 相同 → `重复/`；dHash 感知近似（裁切/转码/改名）→ `重复/相似/` 留给你复核，绝不悄悄吞掉连拍。保留像素与体积更大的那张，`copy-of-xxx` 之类副本名会被降权
- **归人**：insightface 检测 + 512 维人脸向量，同一人 ≥3 张自动开 `人物01/`、`人物02/`…；合影进 `合影/`
- **按时间**：`mode: date` → `2024/2024-05/`，EXIF 拍摄时间优先，没有就用文件时间
- **可撤销**：每次写 `_整理记录/<时间>-move.json`，`undo: true` 一步复原（含空目录清理）
- **不重复烧电**：VLM 结果按 `size+mtime` 缓存，同批照片再跑 0.7 s

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `dir` | — | 照片目录（递归扫描 8 层） |
| `mode` | `category` | `category` / `date` / `category+date` |
| `action` | `move` | `move` 就地归类；`copy` 保留原件 |
| `dryRun` | `false` | 只出方案不动文件 |
| `useVlm` | `true` | 关掉只走元数据 + 启发式 |
| `faces` | `false` | 人脸检测/归人（CPU，约 0.1–0.3 s/张） |
| `limit` | — | 只处理前 N 张（先试水） |
| `undo` | `false` | 回滚最近一次整理 |
| `model` | `auto` | 换识别后端，**直接说人话**（见下） |

### 用嘴换模型

`model` 接受用户原话，不用记参数值：

| 你说 | 结果 |
| --- | --- |
| 「用你自己」「当前模型」 | 用**你正在对话的这个模型**读图（走 DSH 的 llm 服务，不装本地 VLM 也能用） |
| 「本地」「ollama」 | 本地 ollama，自动挑最合适的视觉模型 |
| 「本地 7b」「换成 qwen2.5vl:7b」 | 指定模型；没装会回落并在结果里标注 `未装"7b"` |
| 「lmstudio」「vllm」 | OpenAI 兼容端点 |
| 「关掉」「不用 VLM」 | 只走 EXIF + 尺寸 + 文件名启发式，最省时间 |

## 实测（15 张：7 人像 / 4 家具渲染 / 2 文档 / 1 天际线 / 1 公示牌，RTX 4070）

走的是生产代码里同一个 `classify()`：448px 盒式缩略图、温度 0、`num_predict 48`。复现：`node dev/ab.mjs --dir <dir> --truth dev/truth15.json`。

| 模型 | 加载 | 单张（4 并发） | 15 张端到端 | 准确率 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `qwen2.5vl:3b`（3.2 GB） | 0.3 s | 587 ms | 8.8 s | 14/15 = 93% | 最快；把「含头像的简历」误判成人像 |
| **`qwen3-vl:4b-instruct`（3.3 GB）** | 19.7 s | 840 ms | 12.6 s | **15/15 = 100%** | **默认** |
| `mimo-v2.6-heretic:9b-q8_0`（10 GB） | 21.8 s | 3120 ms | 46.8 s | 15/15 = 100% | 准但慢 3.7 倍；thinking 模型延迟抖动 2–19 s |

三者对 7 张人像、4 张家具渲染的判类完全一致——这个类目集对它们不难，差别在文档/极端长宽比这类边缘样本。
默认 `qwen3-vl:4b-instruct`：同为 3.3 GB，多 250 ms/张换 100% 准确率。要更快说「本地3b」，要更准上 `qwen3-vl:8b-instruct`（6.2 GB，约慢一倍）。

### 三种后端

| 后端 | 每次识别 | 8 张端到端 | token 开销 | 场景 |
| --- | --- | --- | --- | --- |
| `ollama` 本地小 VLM | ~0.8 s | 1.8 s | 0 | **默认**，最快最省 |
| 对话模型（`你自己`） | ~1.4 s | 2.9 s | 每张一次带图请求 | 零部署兜底；对话模型换成本地视觉模型后同样可用，但每张多一轮推理 |
| 关掉 VLM | — | 0.65 s | 0 | 只有元数据，准确率明显下降 |

## 速度（RTX 4070 + qwen3-vl:4b-instruct）

| 阶段 | 实测 |
| --- | --- |
| ffmpeg 解码 + dHash + 缩略图 | ~95 ms/张（6 并发，1000×1800 JPEG） |
| VLM 分类（6 并发吞吐） | **~250–330 ms/张** |
| 人脸（可选） | 100–300 ms/张（CPU） |
| 15 张端到端（模型已热） | **4.9 s** |
| 120 张端到端（冷缓存） | ~20–30 s |
| 同批再跑（命中缓存） | 0.7 s |

冷启动一次性成本：首次加载模型 ~20 s（之后 `keep_alive 30m` 常驻）。并发 1→6 线性收益，6→8 饱和：瓶颈在 GPU 前向，不在 ffmpeg。

## 整理后长这样

```
D:\Photos\2024旅行\
├─ 人物\  人物01\  人物02\  合影\
├─ 风景\  美食\  动物\  建筑\  文档\  活动\  物品\  其他\
├─ 重复\  重复\相似\
└─ _整理记录\20261207123456-move.json
```

## 依赖与降级

| 缺什么 | 会发生什么 |
| --- | --- |
| **ffmpeg**（必需，否则无缩略图） | 自动降级为**仅元数据模式**：只按 EXIF/尺寸/文件名分类，不做感知去重、不调 VLM。结果行会写 `提示 未找到 ffmpeg → 仅元数据模式` |
| **本地 VLM**（可选） | 启发式分类，结果行标 `提示 无本地VLM响应` |
| **Python + insightface**（仅 `faces:true`） | 静默跳过人脸阶段，其余照常 |

ffmpeg 按 PATH → 各平台常见安装位自动查找（Windows: WinGet Links / choco / scoop / `C:\ffmpeg`；macOS: Homebrew；Linux: `/usr/bin`、snap、`~/.local/bin`）。可用 `DSH_PHOTO_FFMPEG` / `DSH_PHOTO_PYTHON` 环境变量或配置项覆盖。

人脸模型（可选）：`pip install insightface onnxruntime`，权重放 `~/.insightface/models/buffalo_l/`（`w600k_r50.onnx` 必须有，否则只能检测不能认人）。

## 隐私

- 唯一的网络出口在 `lib/vlm.js`，默认全是 **loopback**（`127.0.0.1:11434` / `:1234` / `:8080` / `:8000` 或你配的 `ollamaUrl`/`openaiUrl`）。
- 发出去的只有 **480px、质量 4 的缩略图（约 20–40 KB）**，不含文件名、路径、EXIF GPS。
- 只有 `model:"你自己"` 会把缩略图送到对话模型（即你的云端 provider）。不接受就把 `vlm` 配成 `off`。
- 落盘只有两处：`<照片目录>/_整理记录/*.json`（回滚清单）和 `%LOCALAPPDATA%\dsh\cache\photo-organizer\*.json`（判类缓存，可删）。

## 配置

```yaml
vlm: auto                 # auto 自动探测 | ollama:<model> | off
model: ''                 # 默认识别后端：auto / agent / 本地7b / off
serveMaxTokens: 512       # 用对话模型读图时单次输出上限（thinking 模型要给够）
ollamaUrl: http://127.0.0.1:11434
openaiUrl: http://127.0.0.1:1234/v1
concurrency: 6            # 探测 + VLM 并发
nearDistance: 6           # 近似重复 dHash 汉明距离阈值（0–64，越小越严）
vlmTimeout: 30000
ffmpeg: auto
python: auto
detSize: 480              # 人脸检测输入边长
faceThreshold: 0.45       # 同一人余弦阈值
faceMinCluster: 3
```

## 说明与限制

- 只动图片扩展名（jpg/jpeg/png/webp/gif/bmp/tif/tiff/heic/heif/avif/jfif），其它文件一个都不碰；已存在的类目目录不会被二次扫描。
- 同名冲突自动加 ` (2)`；跨盘/只读有 copy+unlink 兜底，失败会写进结果行的 `失败 N`。
- 分类靠 3–4B 小模型：大方向可靠，别指望它分辨「火锅」和「烧烤」——边界模糊的会进 `其他`，加 `faces` 或换大模型可以再跑一遍。
- 人脸聚类在 CPU 上跑，几千张的库建议先 `limit` 试水。

## License

MIT
