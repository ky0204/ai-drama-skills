# 各家视频接口要点

适配器的唯一依据。每条写明来源与实测状态；接口变了先改这里，再改 `scripts/providers/`。

读取时间：2026-12。网关文档（minimax、minimax-native、wan、wan-dashscope、
kling-native、kling-cn-native、seedance-max、doubao-seedance-max 八页）。

## 共同点

- 全部是异步任务：提交拿任务 id → 轮询 → 成功后取成片链接（**约 24 小时有效**，要及时下载）。失败任务不计费。
- 参考图只收**公网可下载**的 http(s) 链接：不能要登录、Cookie、Referer，不能防盗链、限流（Wikimedia 这类会失败）。
- 首帧 / 尾帧与参考图（reference_*）**互斥**，同一请求只能选一种。本 skill 只使用参考图。
- 版权角色、明星脸会被上游审核拒绝。

## MiniMax H3

| | 网关（gateway） | 官方（official） |
| --- | --- | --- |
| 提交 | `POST /v1/video/generate` | `POST /v2/video_generation`（base `https://api.minimaxi.com`，海外 `https://api.minimax.io`） |
| 查询 | `GET /v1/video/tasks/{id}` → `task.status` / `task.outputs[0]` | `GET /v2/query/video_generation/{id}` → `task.status` / `task.content.url` |
| 模型 | `minimax-h3`（768P / 2K）、`-highspeed` `-lite`（480P / 768P，4–15 秒）、`-max` `-max-turbo`（5–15 秒） | `MiniMax-H3` 等，大小写同官方 |
| 参考图 | content 里 `image_url` + `role: reference_image`，≤ 9 张；提示词写 `<Picture n>` 或「参考图1」 | 同左 |
| 注意 | 纯文本时 ratio 必须是具体比例；`-lite` 参考生视频也要具体比例；`-max-turbo` 不支持参考图；seed 被忽略 | 同左；`mm_file://` 引用网关不支持 |

实测：网关 probe 通过（2026-12-27）；官方适配器把 base 指到网关原生接口 probe 通过。官方 key 未实测。

## Seedance

| | 网关（gateway） | 官方（official · 火山方舟） |
| --- | --- | --- |
| 提交 | `POST /v2/video/generate` | `POST /api/v3/contents/generations/tasks`（base `https://ark.cn-beijing.volces.com/api/v3`） |
| 查询 | `GET /v2/video/tasks/{id}`，带参考图时先 `preparing` | `GET /api/v3/contents/generations/tasks/{id}` → `status` / `content.video_url` |
| 模型 | `doubao-seedance-2-0-260128-max` 等（按 key 的 `/v1/models` 为准） | `doubao-seedance-2-0-260128` 等（不带 -max） |
| 参考图 | 同上 content 写法，2.0 ≤ 9 张、2.5 ≤ 30 张；提示词写 `@Image1`，**顺序就是编号** | 同左 |
| 注意 | 2.5 / 2.6 带参考素材要传 `omni_reference_task_type: reference`，否则提示词像「编辑」时会被判成视频编辑而失败；`camera_fixed`、`frames` 不支持；`data:` 链接被拒 | 方舟另支持 base64 data URL（未实测） |

实测：网关 probe 通过（2026-12-27）。官方适配器按方舟公开文档写，**没有实测过**，网关上也没有方舟原样格式可借来验证。

## 可灵（新版 API 2.0）

网关的「可灵官方格式接口」与官方逐字一致，两个适配器共用 `providers/kling-common.mjs`。

| | 网关（gateway） | 官方（official） |
| --- | --- | --- |
| base | 自己配置的网关地址（没有默认值） | 国内 `https://api-beijing.klingai.com`，国际 `https://api-singapore.klingai.com` |
| 鉴权 | Bearer 网关 key | Bearer API Key；或 env 里写 `ACCESS_KEY` + `SECRET_KEY`，按 HS256 签 JWT（iss = AK，30 分钟） |
| 文生视频 | `POST /text-to-video/{model}`，`{ prompt, settings: { resolution, duration, aspect_ratio } }` | 同左 |
| 全能参考 | `POST /omni-video/{model}`，`contents: [{type: prompt}, {type: refer_image, url, id}]`，提示词写 `@id` | 同左 |
| 查询 | `GET /tasks?task_ids={id}` → `data[0].status` / `outputs[].url` | 同左 |
| 模型 | 国际站 `kling-4.0` `kling-4.0-flash` `kling-3.0-omni` …；国内站带 `-cn` | 官方原名 |

注意：分辨率必须小写（`1080P` 会被 1201 拒绝）；回调不支持；`element` 主体库不支持。
**全能参考里参考图的 type 写 `refer_image` 是照 Image 4.0 接口推断的，视频接口文档没有写明，待第一次带图提交时确认。**

实测：网关 probe 通过；官方适配器指到网关 probe 通过（2026-12-27）。带参考图的提交未实测。

## 万相（wan3.0）

| | 网关（gateway） | 官方（official · 阿里云百炼） |
| --- | --- | --- |
| 提交 | `POST /v1/video/generate` | `POST /services/aigc/video-generation/video-synthesis`，头 `X-DashScope-Async: enable`（base `https://dashscope.aliyuncs.com/api/v1`） |
| 请求体 | content 数组，同 MiniMax | `{ model, input: { prompt, media: [{ type: reference_image, url }] }, parameters: { resolution, ratio, duration, audio, seed, prompt_extend } }` |
| 查询 | `GET /v1/video/tasks/{id}` | `GET /tasks/{id}` → `output.task_status` / `output.video_url` |
| 模型 | `wan3.0-video` `wan3.0-video-prime` 等（以网关 `/v1/models` 为准） | `wan3.0-video` 等 |
| 参考图 | ≤ 10 张，提示词写「图1」 | 同左 |

注意：`prompt_extend` 默认开，会改写提示词，本 skill 默认关掉（分镜要逐字执行）；分辨率网关小写、百炼大写；回调不支持。

实测：官方适配器指到网关 `/api/v1` probe 通过（2026-12-27）。网关统一格式的 probe 未跑通，待复测。

## 参考图托管 · 火山引擎 TOS

走 TOS 的 S3 兼容端点 `https://tos-s3-<地域>.volces.com`，AWS Signature V4（service `s3`），虚拟主机式地址
`https://<桶>.tos-s3-<地域>.volces.com/<key>`。上传 `PUT`（签名头），下载给模型的是预签名 `GET`（`X-Amz-*` 参数，最长 7 天）。
对象名 `video-gen-refs/<内容 sha256>.<扩展名>`，同一张图只传一次，缓存记在包目录 `.video-gen/refs.json`。

实测（2026-12-27，私有桶 / cn-beijing）：上传成功；签名链接匿名下载 200、内容一致；不带签名 403（私有桶）；
网关 Seedance 素材接口（不计费）拿签名链接建素材 40 秒内 Active，说明字节上游能从 TOS 拉图。其余三家未单独验证。
