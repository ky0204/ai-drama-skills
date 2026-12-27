---
name: video-gen
description: |
  把 novel-storyboard 导出的投产包（H3 或 Seedance，每段一份提示词 + 按序的设定图）真正提交给视频模型，
  取回成片、检查、按段序拼成一条。也能单条提交：一份提示词 + 几张参考图。
  支持四个模型家族：MiniMax H3、Seedance、可灵、万相，每家两套适配器——
  gateway（网关统一接口）与 official（各家官方接口），按家族分别选择，换家族、换接入方式都不用改包。
  先 plan 预览模型、秒数、参考图与预估费用，确认后才提交；每次重出都是新版本，不覆盖；
  提示词或参考图改过，已有成片自动标「过期」。probe 做连通测试，不建任务、不扣费。零依赖（检查与拼接需要 ffmpeg）。
  Use when asked to 生成视频、出视频、提交视频模型、把分镜生成成片、跑 H3 / Seedance / 可灵 / 万相、video generation。
allowed-tools:
  - Bash
  - Read
---

## video-gen

输入 novel-storyboard `export` 的投产包，输出每段一条成片，再拼成一条完整的片子。

`{baseDir}` = 本文件所在目录。脚本 `{baseDir}/scripts/video-gen.mjs`，零依赖，`node` 直接跑。

**这一步花真钱。** 规则只有三条，不许跳：

1. **先 plan，把费用给用户看，用户说可以才 submit --yes。** 不加 `--yes` 的 submit 只打印计划。
2. **同输入不重复提交**：上一版已经成功、提示词与参考图都没改，submit 会跳过；真要重出加 `--force`（出新版本，不覆盖）。
3. **不替用户在版权角色、真人明星上跑生成**——接口也会拒（版权 IP、公众人物都会被上游审核拦下），失败不计费，但不要去试。

### 两套适配器

| 家族 | gateway（网关） | official（官方） |
| --- | --- | --- |
| `minimax` | `/v1/video/generate`，模型 `minimax-h3` 等 | MiniMax `/v2/video_generation`，模型 `MiniMax-H3` |
| `seedance` | `/v2/video/generate`，网关替你传素材 | 火山方舟 `/api/v3/contents/generations/tasks` |
| `kling` | 可灵新版 API 2.0 原样格式 | 可灵官方 `api-beijing.klingai.com`（Bearer，或 AK/SK 签 JWT） |
| `wan` | `/v1/video/generate`，模型 `wan3.0-video` 等 | 阿里云百炼 DashScope `video-synthesis` |

接口细节、各家参考图写法、实测状态见 `{baseDir}/references/api-notes.md`。
**官方适配器按官方格式写好、自测过请求格式，但没有官方 key 实测**（`config --show` 会标出来）；
其中 MiniMax、可灵、百炼三家的官方格式在网关的原生接口上验证过（见 api-notes.md）。

---

### Step 0 — 初次设置（每台机器、每个人一次）

```bash
node {baseDir}/scripts/video-gen.mjs config --show
```

输出末尾写「还缺：……」就让用户在**自己的终端**里运行向导（key 输入不回显，不经过对话）：

```bash
node {baseDir}/scripts/video-gen.mjs init
```

它逐项问：默认家族、网关地址、网关 key（四家可以共用一个）、要不要配官方 key、每家使用网关还是官方、
参考图上传方式与 TOS 桶名 / 地域 / AK / SK。回车保留现有值；发现 key 像是粘贴了两遍会提醒改正。
key 写进凭据目录（默认 `~/.config/video-gen`，权限 600），其余写进 `config.local.json`。
**不要让用户把 key 贴进对话**，也不要替用户运行 init。手写凭据文件照 `{baseDir}/env.example`。

**凭据读取顺序：环境变量 > env 文件 > 默认值。** 团队统一注入凭据时只设环境变量，不必写文件：

| 环境变量 | 作用 |
| --- | --- |
| `VIDEO_GEN_<家族>_<接入方式>_API_KEY` / `_BASE_URL` | 某一家的 key 与地址，例 `VIDEO_GEN_MINIMAX_GATEWAY_API_KEY` |
| `VIDEO_GEN_GATEWAY_API_KEY` | 四家共用一个网关 key |
| `VIDEO_GEN_TOS_ACCESS_KEY` / `_SECRET_KEY` / `_BUCKET` / `_REGION` | TOS（也认火山 SDK 通用的 `TOS_*`） |
| `VIDEO_GEN_HOME` | 凭据目录换到别处 |

`config --show` 对每项凭据只显示「有 / 缺」和来源（哪个环境变量或哪个文件），**从不显示值**；桶名、地域这类非密设置显示值。

改单项设置不必重跑 init：

```bash
node {baseDir}/scripts/video-gen.mjs config --family minimax                               # 默认家族
node {baseDir}/scripts/video-gen.mjs config --for kling --provider official                # 这一家切到官方
node {baseDir}/scripts/video-gen.mjs config --for kling --model kling-4.0-flash            # 这一家的模型
node {baseDir}/scripts/video-gen.mjs config --tos-bucket my-bucket --tos-region cn-beijing # TOS 桶与地域
node {baseDir}/scripts/video-gen.mjs probe --all                                           # 连通测试，不扣费
```

`--model` / `--resolution` / `--base-url` / `--params '{"prompt_extend":true}'` 跟在 `--for` 后面改这一家的设置，
`--edit official` 只改官方那一套、不切换；写 `default` 恢复默认。凭据文件不在默认位置时使用 `--env-file` / `--refs-env-file` 指过去。
**不要把凭据文件内容打印出来**；配置文件和任务记录里不存任何 key。

给别人使用时，让每个人运行自己的 init、使用自己的 key（或单独开的子账号 / 子用户），不要共用同一套 key。

### Step 1 — 参考图（带设定图的段必须先配）

四家接口都只收**公网可下载的链接**，本地 PNG 不能直接传。选一种：

推荐 TOS：init 里选 `tos` 填好桶名、地域与 AK / SK 即可（AK / SK 进 `tos.env`，桶名与地域进配置）。
建议使用只有这个桶读写权限的子用户密钥；桶保持私有，不要开防盗链（Referer 白名单），否则模型拉不到图。
图放在桶里的 `video-gen-refs/` 下（`--tos-prefix` 改）。

| `--refs-mode` | 做法 | 适用 |
| --- | --- | --- |
| `tos`（推荐） | 火山引擎 TOS 私有桶：按内容哈希上传一次，每次提交现签限时链接（默认 24 小时，`--refs-expires` 调） | 桶不用公开；四家都能拉 |
| `base-url` | 把投产包目录同步到 OSS / COS / CDN，`--refs-base-url https://…/包目录` | 最稳，四家都认 |
| `command` | `--refs-command "ossutil cp {file} oss://b/refs/ && echo https://…/$(basename {file})"`，命令最后一行输出链接 | 有上传工具时；同一张图只传一次 |
| `data-url` | 内联 base64 | 只有部分官方接口认；网关 Seedance 明确不认 |

可灵国内站要求链接在中国大陆能下载（阿里云 OSS、腾讯云 COS 等），Google Drive、Dropbox 会失败。

### Step 2 — 预览

```bash
node {baseDir}/scripts/video-gen.mjs plan <投产包目录> [--segments E01-01,E01-02] [--for kling]
```

逐段列出：秒数（向上取整成整数秒）、参考图张数、预估费用（网关按账户 `/v1/models` 的实际单价；官方估不出就明说）、
以及会挡住提交的问题（缺图、缺提示词、秒数超出常见范围、参考图链接没配置、已有同输入成片）。
**把这张表原样给用户看，等用户确认。**

提示词里的参考图写法会自动换成目标家族的：H3 包里的 `<Picture n>`、Seedance 包里的 `@图片n`，
换成 MiniMax `<Picture n>` / Seedance `@Imagen` / 可灵 `@image_n` / 万相 `图n`。
H3 全能参考格式是为 MiniMax H3 写的，交给别的家族能跑，但效果没有对比过，换家族先跑一段看。

### Step 3 — 提交与取回

```bash
node {baseDir}/scripts/video-gen.mjs submit <投产包目录> --yes [--seed 42]
node {baseDir}/scripts/video-gen.mjs poll <投产包目录> --wait          # 一段一般 1–6 分钟，放后台跑
```

成片链接 24 小时有效，poll 拿到就下载。落地：

```
<投产包目录>/E01-01/
├── prompt.md               ← novel-storyboard 导出的
├── ref-1.png …
├── E01-01.v1.task.json     ← 任务记录：家族、接入方式、模型、任务 id、状态、输入指纹
├── E01-01.v1.mp4
└── E01-01.v2.mp4           ← --force 重出，不覆盖 v1
```

单条提交（没有投产包时）：

```bash
node {baseDir}/scripts/video-gen.mjs submit --prompt-file p.md --ref a.png --ref b.png --seconds 8 --out <目录> --id shot1 --yes
```

`--dry-run` 只打印请求体，不发。

### Step 4 — 检查与拼接

```bash
node {baseDir}/scripts/video-gen.mjs status <投产包目录>     # 每段最新版本、状态、过期标记
node {baseDir}/scripts/video-gen.mjs check <投产包目录>      # ffprobe：时长不短于要求、画幅一致、有音轨、没过期；有问题 exit 1
node {baseDir}/scripts/video-gen.mjs concat <投产包目录>     # 按段序拼每段最新的成片 → final.v<N>.mp4
```

**检查门只查得到时长、画幅、音轨、过期。长相、动作、台词口型对不对，必须看片。没看过片不要说「效果很好」。**

### Step 5 — 汇报

一句话：几段提交、几段成片、使用的家族 / 接入方式 / 模型、实际花费（以接口账单为准）、成片与拼接路径。
失败的段把接口原文报错带上（含 request_id），方便找网关或上游排查。

## 边界

- 不写提示词、不出设定图：提示词来自 novel-storyboard，设定图来自 character-refs / novel-art
- 不做剪辑、配乐、字幕；concat 只是按段序首尾相接
- 不管首尾帧接续、样片转正片（Seedance 2.5 draft、可灵 4.5 draft）、视频编辑与延长——接口支持，这里暂时没有接
- 秒数向上取整：分镜 9.5 秒的段生成 10 秒，多出的部分剪辑时修

## 自测

```bash
node {baseDir}/scripts/selftest.mjs
```

351 项断言，不调真实接口、不花额度：8 个适配器的请求体与响应解析、状态归一、估价、参考图链接四种方式（TOS 签名对上 AWS 官方测试向量）、凭据读取顺序、init 向导（管道喂答案）、show 不泄露值、
可灵 JWT、指纹与过期、检查门，以及本地假服务器上 8 个适配器各跑一遍 submit → poll → 下载 → 重出 → 过期，
安装了 ffmpeg 时再跑 check 与 concat。改完脚本先跑这个。

## 自带样例

`{baseDir}/examples/纸船-故事.txt` 是一段原创小故事（雨天巷子里，女孩把没考好的卷子折成纸船放走），
`纸船-package/` 是它第一段的 H3 投产包（全能参考格式，10 秒 3 切）。样例不带设定图，`plan` 会如实报缺图；
自测时现场生成纯色图顶上。
