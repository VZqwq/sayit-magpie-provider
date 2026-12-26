[English](README.md) | *简体中文* | [繁体中文](README_zhtw.md)

# 说吧! Magpie 供应商插件

一个给 [说吧!](https://github.com/henjicc/say-it)（SayIt）用的本地供应商插件，把听写识别和文本润色接到本机 Magpie 网关。语音识别走 WorkBuddy 转写，对话润色走 DeepSeek V4.1 Flash 并关闭思考。

## 功能

- **实时语音识别**（`magpie-transcribe`）：接收说吧传入的 16 kHz 单声道 PCM16 音频，在停顿处或最多 8 秒切成有界片段，每 600 ms 把当前片段发给 Magpie `/v1/audio/transcriptions`（模型 `workbuddy/workbuddy-transcribe`）做增量识别，已确认文本累积起来并持续发 `partial` 事件，停止听写时补 0.3 秒尾部静音刷新剩余片段。长篇听写时内存和请求体积保持有界，不会越说越大。
- **对话补全**（`magpie-ds-v4.1-flash`）：把说吧的大模型请求转发给 Magpie `/v1/chat/completions`，模型用 `workbuddy/deepseek-v4.1-flash`，请求带 `reasoning_effort: none` 关闭思考，返回正文、推理文本、用量与结束原因。
- **没额度自动回退**：主模型 `workbuddy/deepseek-v4.1-flash` 报没额度、余额不足、限流或服务端错误时，自动改用 `workbuddy-ai/deepseek-v4.1-flash-sg` 重试一次。
- **不需要 API Key**（`authKind: none`）：插件只申请 `localNetwork` 权限访问 `http://127.0.0.1:3425`，音频和文本只留在本机。
- **登录过期有明确提示**：Magpie 返回 HTTP 401 或 WorkBuddy 会话失效时，插件会提示「Magpie 的 WorkBuddy 账号未登录或登录已过期，请打开 Magpie → Providers → WorkBuddy 重新登录后再试」，而不是只报一个 HTTP 状态码。
- **中途掉线保留已识别文本**：录音途中登录过期时停止增量重试并保留最后一次成功的 partial，停止时把这段文字作为最终结果交给说吧，仍可走 SG 回退润色（掉线之后说的话会丢失，因为 SG 只是对话模型）。
- **零运行时依赖**：只有 `connector/index.js` 一个模块，只用说吧 Plugin API v5 宿主桥（`host.http`、`host.base64`、`host.emit`、`setTimeout`）。

## 前置条件

- 支持 Plugin API v5 的说吧（SayIt），Windows、macOS、Linux 均可。
- 本机 Magpie 运行在 `http://127.0.0.1:3425`，且有可用的 WorkBuddy 账号能调用 `workbuddy/workbuddy-transcribe` 和 `workbuddy/deepseek-v4.1-flash`。

## 用法

1. 把 `manifest.json`、`sayit-package.json` 和 `connector/` 复制到说吧数据目录的 `plugins/magpie-local/`（例如 `D:\say-it\SayItData\plugins\magpie-local\`），重启说吧。供应商会显示为 **Magpie 本机网关**。
2. 在说吧听写设置里，把语音识别模型选为 **Magpie · WorkBuddy 语音转写**（`magpie-transcribe`）。
3. 在智能处理设置里，把智能模型选为 **Magpie · DeepSeek V4.1 Flash**（`magpie-ds-v4.1-flash`），或者当默认大模型供应商是 Magpie 时把智能模型留为默认。
4. 打开智能处理并选择润色模板。插件本身不带润色模板，模板在说吧里管理。

需要打包成 `.sayit` 文件时，把 `manifest.json`、`sayit-package.json` 和 `connector/` 放在压缩包根目录一起压缩即可。

## 配置

插件没有用户配置项，接口和模型名固定如下：

| 项目 | 值 |
| --- | --- |
| Magpie 接口地址 | `http://127.0.0.1:3425/v1` |
| 语音识别模型 | `workbuddy/workbuddy-transcribe` |
| 对话模型 | `workbuddy/deepseek-v4.1-flash` |
| 对话回退模型 | `workbuddy-ai/deepseek-v4.1-flash-sg` |
| 对话思考档位 | `none` |
| 增量识别间隔 | 600 ms |
| 最终尾部静音 | 0.3 秒 |

如果 Magpie 监听别的端口，改 `connector/index.js` 顶部的 `BASE_URL`，并同步调整 `runtime.permissions`。

## 从源码安装

克隆仓库后，把运行时文件复制到说吧的插件目录：

```console
git clone https://github.com/VZqwq/sayit-magpie-provider.git
```

再把 `manifest.json`、`sayit-package.json` 和 `connector/` 复制到 `<SayItData>/plugins/magpie-local/`，重启说吧。本地未签名插件会按 unsigned 级别加载，可以在插件列表里启用。

## 开发测试

运行单元测试（使用模拟宿主，不需要启动 Magpie）：

```console
npm test
```

测试覆盖对话请求映射、`reasoning_effort: none`、实时识别 partial 与 final 事件，以及 WAV 多部分请求体生成。

## 许可证

采用 MITNC-1.0 许可证，见 [LICENSE](LICENSE)。版权归 VZqwq 所有（2026）。
