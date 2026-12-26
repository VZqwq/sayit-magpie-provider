*English* | [简体中文](README_zhcn.md) | [繁體中文](README_zhtw.md)

# SayIt Magpie Provider

A local provider plugin for [SayIt](https://github.com/henjicc/say-it) (说吧!) that connects dictation and text polishing to the local Magpie gateway. It provides realtime speech transcription through WorkBuddy and chat completions through DeepSeek V4.1 Flash with reasoning disabled.

## Features

- **Realtime speech recognition** (`magpie-transcribe`): receives 16 kHz mono PCM16 audio from SayIt and splits it into bounded segments at pauses or at most 8 seconds, sends each segment to Magpie `/v1/audio/transcriptions` (model `workbuddy/workbuddy-transcribe`) every 600 ms for incremental results, accumulates committed text and emits `partial` events while speaking, and flushes the remaining segment with 0.3 s of trailing silence when dictation stops. Memory and request size stay bounded for long dictation.
- **Chat completion** (`magpie-ds-v4.1-flash`): forwards SayIt LLM requests to Magpie `/v1/chat/completions` with model `workbuddy/deepseek-v4.1-flash` and `reasoning_effort: none`, returning the output text, reasoning text, usage, and finish reason.
- **Quota fallback**: if `workbuddy/deepseek-v4.1-flash` reports no quota, balance, rate limit, or server error, the plugin retries once with `workbuddy-ai/deepseek-v4.1-flash-sg`.
- **No API key required** (`authKind: none`): the plugin only uses the `localNetwork` permission to reach `http://127.0.0.1:3425`; all audio and text stay on the local machine.
- **Clear login errors**: when Magpie reports HTTP 401 or an expired WorkBuddy session, the plugin reports that the WorkBuddy account is signed out or expired and tells the user to sign in again from Magpie Providers → WorkBuddy.
- **Mid-session expiry keeps recognized text**: if login expires while recording, partial transcription stops retrying, the last successful partial is kept, and stopping emits that text as the final transcript so SayIt can still polish it (words spoken after expiry are lost because the SG fallback is chat-only).
- **Zero runtime dependencies**: a single `connector/index.js` module using only the SayIt Plugin API v5 host bridge (`host.http`, `host.base64`, `host.emit`, `setTimeout`).

## Requirements

- SayIt (说吧!) with Plugin API v5 support, installed on Windows, macOS, or Linux.
- Magpie running locally at `http://127.0.0.1:3425`, with a WorkBuddy account that can serve `workbuddy/workbuddy-transcribe` and `workbuddy/deepseek-v4.1-flash`.

## Usage

1. Copy `manifest.json`, `sayit-package.json`, and `connector/` into `<SayItData>/plugins/magpie-local/` (for example `D:\say-it\SayItData\plugins\magpie-local\`), then restart SayIt. The provider appears as **Magpie 本机网关**.
2. In SayIt dictation settings, select the model **Magpie · WorkBuddy 语音转写** (`magpie-transcribe`) for speech recognition.
3. In smart processing settings, select **Magpie · DeepSeek V4.1 Flash** (`magpie-ds-v4.1-flash`), or leave the smart model on the default provider when the default LLM provider is Magpie.
4. Enable smart processing and choose a polish template. The plugin itself does not ship a template; templates are managed inside SayIt.

To package the plugin as a `.sayit` file, zip `manifest.json`, `sayit-package.json`, and `connector/` together with those files at the archive root.

## Configuration

The plugin has no user configuration fields. Endpoints and model names are fixed:

| Item | Value |
| --- | --- |
| Magpie base URL | `http://127.0.0.1:3425/v1` |
| Speech recognition model | `workbuddy/workbuddy-transcribe` |
| Chat model | `workbuddy/deepseek-v4.1-flash` |
| Chat fallback model | `workbuddy-ai/deepseek-v4.1-flash-sg` |
| Chat reasoning effort | `none` |
| Streaming interval | 600 ms |
| Final trailing silence | 0.3 s |

If Magpie listens on another port, edit `BASE_URL` at the top of `connector/index.js` and update `runtime.permissions` accordingly.

## Install from source

Clone the repository and copy the runtime files into SayIt's plugin directory:

```console
git clone https://github.com/VZqwq/sayit-magpie-provider.git
```

Then copy `manifest.json`, `sayit-package.json`, and `connector/` into `<SayItData>/plugins/magpie-local/` and restart SayIt. Unsigned local plugins are loaded as unsigned and can be enabled in the plugin list.

## Development

Run the unit tests (they use a mocked host and do not need Magpie):

```console
npm test
```

The tests cover chat request mapping, `reasoning_effort: none`, realtime partial and final events, and WAV multipart body generation.

## License

Licensed under MITNC-1.0. See [LICENSE](LICENSE). Copyright (c) 2026 VZqwq.
