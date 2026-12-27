# video-gen

> 本 skill 是在 shuohao-skills（Apache License 2.0）基础上二次开发新增的，不是原作者的作品；仓库其余部分版权归原作者。

把 novel-storyboard 导出的投产包提交给视频模型（MiniMax H3、Seedance、可灵、万相），取回成片、检查、按段序拼接。
每个模型家族两套适配器：网关统一接口（gateway）与各家官方接口（official），按家族分别选择。

第一次使用运行 `node scripts/video-gen.mjs init` 按提示填写凭据（也可只设环境变量，字段见 [env.example](env.example)）。

使用方法见 [SKILL.md](SKILL.md)，接口要点与实测状态见 [references/api-notes.md](references/api-notes.md)。

```bash
node scripts/selftest.mjs     # 不调真实接口、不花额度
```
