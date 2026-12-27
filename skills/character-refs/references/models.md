# 出图模型

四种，在 `config` 里选。主图（锚点）和派生图可以分开设，重出单张可以使用 `gen --model` 临时换。
适配器都在 `scripts/models.mjs`，统一接口：给 `{text, negative, ratio, refs[文件路径], seed}`，返回 PNG 字节。

尺寸三档（四个模型通用，都满足 gpt-image-2 的尺寸规则，也都落在视频模型参考图的交集里）：

| 比例 | 尺寸 | 用在 |
| --- | --- | --- |
| 2:3 | 1056×1584 | 正面全身、侧面、背面 |
| 4:5 | 1152×1440 | 大头照 |
| 1:1 | 1328×1328 | 细节 |

视频模型参考图的交集（H3 / Wan / Seedance）：单边 300–5760 像素、宽高比 0.4–2.5、单张 ≤20MB。检查门就按这个查。

## qwen —— Qwen Image 2.1（自己的 ComfyUI）

- 连接：`COMFY_URL`，有鉴权再给 `COMFY_USER` / `COMFY_PASS`（Basic）。放环境变量，或 `config --qwen-env-file <.env>`
- 工作流：`UNETLoader`（`qwen_image_2.1_int8_convrot.safetensors`）→ `ModelSamplingAuraFlow`（shift 3.1）→
  `KSampler`（euler / simple，20 步，cfg 2.5）；`CLIPLoader`（`qwen3vl_8b_int8_convrot.safetensors`，type `qwen_image`）；
  `VAELoader`（`qwen_image_2.1_vae_bf16.safetensors`）；`EmptySD3LatentImage` 给尺寸
- 锚点使用 `CLIPTextEncode` 文生图；派生图使用 `TextEncodeQwenImageEditPlus`，参考图接 `image1..3`（最多 3 张，本 skill 最多挂 2 张）
- 参考图先 `POST /upload/image`，再 `POST /prompt`，轮询 `/history/<id>`，从 `/view` 取图
- 服务器上模型文件名不一样，改 `config.local.json` 里 `models.qwen` 的 `unet` / `clip` / `vae`
- 实测：每张 25–50 秒，尺寸精确，身份一致性好；角度和取景全靠提示词第一句（见 `prompting.md`）

## codex —— codex 内置出图（GPT）

- 调本机 `codex exec`，参考图通过 `-i` 挂上，提示词从标准输入给；自动找版本最高的 codex，也可 `--codex-bin` 指定
- **不要 API key，但吃 ChatGPT 订阅额度**：Plus 约 25 张触顶（`usage_limit_reached`），几小时后恢复。一部剧角色多时不够，
  使用它出锚点或补救单张，批量派生交给 qwen / openai
- 内置工具不收尺寸参数，比例写进提示词；实测照出了严格的 2:3 和 4:5
- 每张 80–160 秒。登录失效会报 401，`codex logout && codex login`
- **出的是透明背景 PNG**（看图软件显示成白底，实际是透明的黑）。存盘前自动铺成白底，记录里留注——视频模型拿到透明图怎么处理背景说不准
- 实测：角度最准（45° 更接近 45°），细节图材质最好

## openai —— OpenAI Images API（GPT Image 2）

- key：见下面「API 模型的凭据」；旧名 `OPENAI_API_KEY` / `OPENAI_BASE_URL` 照样认。接口地址默认 `https://api.openai.com/v1`，
  兼容 OpenAI 格式的中转使用 `--openai-base-url`
- 网关上别的 GPT Image 模型只要请求格式相同，`--openai-model` 换名字即可
- 锚点走 `POST /images/generations`；派生图走 `POST /images/edits`（multipart，参考图作为 `image[]`）
- 默认 `gpt-image-2`、`quality: high`。gpt-image-2 尺寸任意（两边 16 的倍数、总像素 655,360–8,294,400），
  参考图恒为高保真，不收 `input_fidelity`；没有反向词参数，反向词拼成提示词末尾的 `Avoid: …`
- 换成 `gpt-image-1` 系列会传 `input_fidelity=high`，但它们只支持 1024×1024 / 1024×1536 / 1536×1024，
  本 skill 的尺寸会被接口拒掉——只用 gpt-image-2
- **只使用本地假服务器验过请求格式，没有使用真 key 跑过**。第一次使用先出一张锚点确认

## seedream —— 火山 Seedream（网关 `/v1/images/generations`）

- **地址和模型名都没有默认值，必须自己配置**：地址是网关的 `…/v1`，模型名按网关 `/v1/models` 列出的 Seedream 模型填
- 生图与改图同一个接口：参考图以 base64 data URI 放进 `image` 数组，**不需要对象存储**
- 尺寸给精确像素（本 skill 的三档都在 5.x 允许的 92 万–462 万像素内），强制 `output_format: png`、`watermark: false`
- 带标准内容审核：被拦的图在 `data[0].error` 里返回，报错原样带出，不扣费
- 每张参考图都计费（5.0 pro 第一张免费）
- **只使用本地假服务器验过请求格式，没有使用真 key 跑过**

## nanobanana —— Gemini Nano Banana（网关 `/v1beta/models/<模型>:generateContent`）

- **地址和模型名都没有默认值，必须自己配置**：地址写网关根地址（写成 `…/v1` 也认），模型名按网关列出的 Nano Banana 模型填；
  请求使用 `Authorization: Bearer`，适合兼容 Gemini 格式的网关，Google 官方接口（`x-goog-api-key`）不直接认
- 参考图作为 `inlineData` 放在文字前面，同样不需要对象存储；提示词以 `Generate an image:` 开头
- **不能给精确像素**，只给 `aspectRatio`（2:3 / 4:5 / 1:1）与 `imageSize`（`--nanobanana-size`，默认 2K）。像素由模型定，
  比例门照查；这三个比例网关文档里没实测过，第一次先出一张看
- 3 只出 JPEG：落盘前转成 PNG（macOS 使用自带的 `sips`，其他系统使用 `ffmpeg`；都没有就报错，不会落 JPEG）。
  转换不再损失画质，PNG 约是 JPEG 的 3–5 倍大，2K 图在 20MB 门以内
- 不传 `temperature` / `topP`（3 会返回 400），没有种子参数
- **只使用本地假服务器验过请求格式，没有使用真 key 跑过**

## API 模型的凭据（openai / seedream / nanobanana）

读取顺序：**环境变量 > env 文件 > 配置**。seedream / nanobanana 的地址和模型名没有默认值，缺了 `config --show` 会列进「还缺」。`config --show` 只显示「有 / 缺」与来源，从不显示 key。

| 来源 | 写法 |
| --- | --- |
| 环境变量 | `CHARACTER_REFS_<模型>_API_KEY` / `_BASE_URL`，例 `CHARACTER_REFS_SEEDREAM_API_KEY`；openai 还认 `OPENAI_API_KEY` |
| env 文件 | 默认 `~/.config/character-refs/<模型>.env`（`CHARACTER_REFS_HOME` 改目录），也可 `--<模型>-env-file` 指到别处；内容 `API_KEY=…`、可选 `BASE_URL=…`，`chmod 600` |

```bash
node scripts/character-refs.mjs config --anchor-model seedream --derive-model nanobanana
node scripts/character-refs.mjs config --seedream-base-url https://your-gateway.example/v1 --seedream-model <Seedream 模型名>
node scripts/character-refs.mjs config --nanobanana-base-url https://your-gateway.example --nanobanana-model <Nano Banana 模型名> --nanobanana-size 2K
# 任何一项写 default 恢复默认（地址和模型名的默认是「未设」）
```

## custom:<名字> —— 自定义命令

```bash
node scripts/character-refs.mjs config --custom 'mine=mytool --prompt-file {prompt_file} --neg-file {negative_file} --ref {refs} --size {width}x{height} --out {out}'
node scripts/character-refs.mjs config --model custom:mine
```

占位符（全部自动加引号，未知的原样保留）：

| 占位符 | 值 |
| --- | --- |
| `{prompt}` / `{negative}` | 提示词 / 反向词正文；Windows 命令行会把换行折成空格，需要保留换行时使用下面的文件占位符 |
| `{prompt_file}` / `{negative_file}` | 写好的文本文件路径（长提示词使用这个更稳） |
| `{refs}` | 参考图路径，空格分隔；锚点没有参考图时为空 |
| `{ref1}` `{ref2}` `{ref3}` | 单张参考图，没有就是空字符串 |
| `{out}` | 命令必须把 PNG 写到这里 |
| `{width}` `{height}` `{ratio}` | 尺寸与比例 |
| `{seed}` | 种子 |

同一条模板要能处理有参考图和没有参考图两种情况（锚点没有）。命令退出后 `{out}` 不存在就算失败，报错带上 stderr 前 300 字。

## 换模型

一致性来自同一张锚点，不来自同一个模型。实测组合（沈知微，每种 1 个种子）：

| 锚点 | 派生 | 结果 |
| --- | --- | --- |
| Qwen | GPT | 7/7 一次全对，细节图最好 |
| GPT | Qwen | 可用，Qwen 完全跟随 GPT 锚点的设计（七分袖也照着出） |
| Qwen | Qwen + GPT 混用 | 衔接得上，细节图之间有轻微亮度差 |

推荐：派生默认 qwen（快、不吃额度），出不好的单张使用 `gen <视图> --model codex` 重出。
