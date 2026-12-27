# ai-drama-skills

**从一个故事到一条成片的 AI 漫剧 / 短剧制作 skill 集合**

给 Claude Code、Codex 等 Agent 使用的一组 skill，覆盖改编大纲、角色与场景设定、剧本、开场站位、分镜，一直到**真出角色参考图、真提交视频模型拿成片**。每个 skill 都是一个自包含的目录，脚本只使用 Node 标准库，没有 npm 依赖。

> 本仓库基于 [eternityspring/shuohao-skills](https://github.com/eternityspring/shuohao-skills)（Apache License 2.0）二次开发，见文末[致谢与许可证](#致谢与许可证)。

## 能做什么

不一定要有小说。一句故事提示词、一段自己写的剧情都可以作为起点：

```mermaid
flowchart TD
    story[小说 / 故事提示词] --> outline[novel-outline · 改编大纲]
    outline --> characters[novel-characters · 角色设定]
    outline --> art[novel-art · 场景与道具设定]
    outline --> script[novel-script · 剧本]
    characters -. 角色描述 .-> refs[character-refs · 角色参考图]
    art --> staging[novel-staging · 开场站位]
    script --> staging
    staging --> storyboard[novel-storyboard · 分镜与视频提示词]
    refs -. 参考图 .-> storyboard
    storyboard -->|投产包| videogen[video-gen · 生成视频]
    videogen --> film[成片]
```

| Skill | 做什么 | 要 API key 吗 |
| --- | --- | --- |
| [novel-outline](skills/novel-outline) | 改编大纲：人物表、爽点表、分集梗概、资产清单 | 不要 |
| [novel-characters](skills/novel-characters) | 角色设定：人物画像、形象提示词、音色提示词 | 不要 |
| [novel-art](skills/novel-art) | 场景与道具设定：一致性锚点、光照变体、白底提示词 | 不要 |
| [novel-script](skills/novel-script) | 剧本：场次 + 节拍流，台词结构化，逐集时长检查 | 不要 |
| [novel-staging](skills/novel-staging) | 开场站位：谁站在哪、朝哪，可以拖动调整的俯视图 | 不要 |
| [novel-storyboard](skills/novel-storyboard) | 分镜：段 → 切 → 分镜图提示词，导出 MiniMax H3 / Seedance 投产包 | 不要 |
| [character-refs](skills/character-refs) | **真出**角色参考图：一张正面锚点 + 大头照、侧面、背面、细节图 | 要（出图模型） |
| [video-gen](skills/video-gen) | **真生成**视频：把投产包提交给视频模型，取回、检查、拼接 | 要（视频模型） |

前六个只产出提示词和结构化数据，使用 Agent 当前会话的额度。最后两个会调用你配置的图片、视频模型，**按量计费**。

## 本仓库新增和改动的部分

- **video-gen（新增）**：支持 MiniMax H3、Seedance、可灵、万相四个模型家族。每家有两套适配器：「网关统一接口」和「各家官方接口」，可以按家族分别选择。
  - 先 `plan` 预览秒数、参考图和预估费用，确认后才提交。
  - 每次重出都是新版本，不覆盖旧成片；提示词或参考图改过，旧成片自动标为「过期」。
  - 参考图可以自动上传到火山引擎 TOS 私有桶，生成预签名链接给模型。
  - `init` 向导配置凭据；`probe` 做连通测试，不建任务、不扣费。
- **character-refs（扩展）**：
  - 新增 Seedream、Nano Banana 两个出图适配器，与原有的 Qwen Image、codex、GPT Image、自定义命令并列。
  - 模型返回 JPEG 时自动转成 PNG（macOS 使用 `sips`，其他系统使用 `ffmpeg`），检查门照常工作。
  - API 凭据统一按「环境变量 → env 文件 → 配置」的顺序读取。

## 安装

```bash
git clone https://github.com/ky0204/ai-drama-skills.git
cd ai-drama-skills
./scripts/install.sh            # 自动检测 Claude Code / Codex，以软链接方式安装全部 skill
```

```bash
./scripts/install.sh video-gen  # 只安装某一个
./scripts/install.sh --uninstall
```

使用软链接安装，所以 `git pull` 之后立刻生效。其他 Agent 可以直接把 `skills/<名字>` 目录复制或链接到自己的 skill 目录。

## 配置模型（只有出图和出视频需要）

**密钥不进仓库，也不要贴进对话。** 它们写在仓库之外的 env 文件里（权限 600），或者放在环境变量里；`config --show` 只显示「有 / 缺」和来源，不显示值。

### 出图：character-refs

```bash
node skills/character-refs/scripts/character-refs.mjs config --show   # 看还缺什么
```

可选模型：`qwen`（自己的 ComfyUI）、`codex`（本机 codex 内置出图）、`openai`（GPT Image）、`seedream`、`nanobanana`、`custom:<名字>`。Seedream 和 Nano Banana 的**接口地址和模型名没有默认值**，需要自己填：

```bash
node skills/character-refs/scripts/character-refs.mjs config --anchor-model seedream \
  --seedream-base-url https://your-gateway.example/v1 --seedream-model <模型名>
```

key 写进 `~/.config/character-refs/<模型>.env`（`API_KEY=…`），或者设置环境变量 `CHARACTER_REFS_<模型>_API_KEY`。详见 [models.md](skills/character-refs/references/models.md)。

### 出视频：video-gen

```bash
node skills/video-gen/scripts/video-gen.mjs init          # 交互式向导：家族、地址、key、参考图托管方式
node skills/video-gen/scripts/video-gen.mjs config --show
node skills/video-gen/scripts/video-gen.mjs probe --all   # 连通测试，不扣费
```

- **网关接口**：地址必填，没有默认值。四家可以共用一个 key：`VIDEO_GEN_GATEWAY_BASE_URL` + `VIDEO_GEN_GATEWAY_API_KEY`。
- **官方接口**：默认指向各家官方地址，只要填 key。
- **参考图**：模型只认公网链接。推荐使用火山 TOS 私有桶，执行 `config --refs-mode tos --tos-bucket <桶> --tos-region <地域>`，AK / SK 写进 `tos.env`。

所有字段见 [env.example](skills/video-gen/env.example)。

## 一条最短的路径

想先做一个 20 秒左右的短片试试：

1. 对 Agent 说清楚故事、时长、画幅和台词语言，让它按 novel-script 的格式写一场戏，再用 novel-storyboard 切分镜。
2. 使用 character-refs 给每个角色出参考图，确认锚点后补齐大头照、侧面、背面。
3. 运行 `novel-storyboard export`，导出投产包（提示词 + 按顺序排好的参考图）。
   - **想用 Seedance 就加 `--protocol seedance`**，默认导出的是 MiniMax H3 格式的提示词。
4. 依次运行 `video-gen plan <投产包>` → `submit --yes` → `poll --wait` → `check` → `concat`。

> 使用你自己原创或有授权的角色。知名 IP 角色很容易触发视频模型的版权审核，导致提交失败。

## 前置条件

| | 说明 |
| --- | --- |
| Node | ≥ 18；只使用标准库，不需要 `npm install` |
| Agent | 能读 `SKILL.md`、能执行 Node 脚本的 Agent，例如 Claude Code、Codex |
| ffmpeg | video-gen 的 `check` / `concat` 需要；非 macOS 上 character-refs 转换 JPEG 也需要 |
| 模型账号 | 只有 character-refs 和 video-gen 需要，见上文 |

只在 macOS + Node 24 上验证过。

## 自测

每个 skill 都带 `selftest.mjs`，不调用真实模型、不花额度：

```bash
for f in skills/*/scripts/selftest.mjs; do node "$f"; done
```

改完脚本先跑一遍。

## 致谢与许可证

- 本仓库基于 **烁皓（[@eternityspring](https://github.com/eternityspring)）** 的 [shuohao-skills](https://github.com/eternityspring/shuohao-skills) 二次开发。novel-outline、novel-characters、novel-art、novel-script、novel-staging、novel-storyboard、character-refs 的原始设计与实现都来自原项目。
- 本仓库的改动：新增 `skills/video-gen/`；扩展 `skills/character-refs/`（Seedream、Nano Banana、JPEG 转换、凭据读取）；重写 README，移除原项目的赞助与推广内容。
- 按 [Apache License 2.0](LICENSE) 发布，原作者署名见 [NOTICE](NOTICE)。
