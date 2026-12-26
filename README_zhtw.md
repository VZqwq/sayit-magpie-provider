[English](README.md) | [简体中文](README_zhcn.md) | *繁体中文*

# 說吧! Magpie 供應商外掛

一個給 [說吧!](https://github.com/henjicc/say-it)（SayIt）用的本機供應商外掛，把聽寫辨識和文字潤色接到本機 Magpie 閘道。語音辨識走 WorkBuddy 轉寫，對話潤色走 DeepSeek V4.1 Flash 並關閉思考。

## 功能

- **即時語音辨識**（`magpie-transcribe`）：接收說吧傳入的 16 kHz 單聲道 PCM16 音訊，在停頓處或最多 8 秒切成有界片段，每 600 ms 把目前片段送給 Magpie `/v1/audio/transcriptions`（模型 `workbuddy/workbuddy-transcribe`）做增量辨識，已確認文字累積起來並持續發出 `partial` 事件，停止聽寫時補 0.3 秒尾部靜音刷新剩餘片段。長篇聽寫時記憶體與請求體積保持有界，不會越說越大。
- **對話補全**（`magpie-ds-v4.1-flash`）：把說吧的大型語言模型請求轉發給 Magpie `/v1/chat/completions`，模型用 `workbuddy/deepseek-v4.1-flash`，請求帶 `reasoning_effort: none` 關閉思考，回傳正文、推理文字、用量與結束原因。
- **沒額度自動回退**：主模型 `workbuddy/deepseek-v4.1-flash` 回報沒額度、餘額不足、限流或伺服器錯誤時，自動改用 `workbuddy-ai/deepseek-v4.1-flash-sg` 重試一次。
- **不需要 API Key**（`authKind: none`）：外掛只申請 `localNetwork` 權限存取 `http://127.0.0.1:3425`，音訊和文字只留在本機。
- **登入過期有明確提示**：Magpie 回傳 HTTP 401 或 WorkBuddy 工作階段失效時，外掛會提示「Magpie 的 WorkBuddy 帳號未登入或登入已過期，請開啟 Magpie → Providers → WorkBuddy 重新登入後再試」，而不是只回一個 HTTP 狀態碼。
- **中途掉線保留已辨識文字**：錄音途中登入過期時停止增量重試並保留最後一次成功的 partial，停止時把這段文字作為最終結果交給說吧，仍可走 SG 回退潤色（掉線之後說的話會遺失，因為 SG 只是對話模型）。
- **零執行期依賴**：只有 `connector/index.js` 一個模組，只用說吧 Plugin API v5 宿主橋（`host.http`、`host.base64`、`host.emit`、`setTimeout`）。

## 前置條件

- 支援 Plugin API v5 的說吧（SayIt），Windows、macOS、Linux 均可。
- 本機 Magpie 執行在 `http://127.0.0.1:3425`，且有可用的 WorkBuddy 帳號能呼叫 `workbuddy/workbuddy-transcribe` 和 `workbuddy/deepseek-v4.1-flash`。

## 用法

1. 把 `manifest.json`、`sayit-package.json` 和 `connector/` 複製到說吧資料目錄的 `plugins/magpie-local/`（例如 `D:\say-it\SayItData\plugins\magpie-local\`），重新啟動說吧。供應商會顯示為 **Magpie 本機閘道**。
2. 在說吧聽寫設定裡，把語音辨識模型選為 **Magpie · WorkBuddy 語音轉寫**（`magpie-transcribe`）。
3. 在智慧處理設定裡，把智慧模型選為 **Magpie · DeepSeek V4.1 Flash**（`magpie-ds-v4.1-flash`），或者當預設大型語言模型供應商是 Magpie 時把智慧模型留為預設。
4. 開啟智慧處理並選擇潤色範本。外掛本身不帶潤色範本，範本在說吧裡管理。

需要打包成 `.sayit` 檔案時，把 `manifest.json`、`sayit-package.json` 和 `connector/` 放在壓縮檔根目錄一起壓縮即可。

## 設定

外掛沒有使用者設定項目，介面與模型名稱固定如下：

| 項目 | 值 |
| --- | --- |
| Magpie 介面位址 | `http://127.0.0.1:3425/v1` |
| 語音辨識模型 | `workbuddy/workbuddy-transcribe` |
| 對話模型 | `workbuddy/deepseek-v4.1-flash` |
| 對話回退模型 | `workbuddy-ai/deepseek-v4.1-flash-sg` |
| 對話思考檔位 | `none` |
| 增量辨識間隔 | 600 ms |
| 最終尾部靜音 | 0.3 秒 |

如果 Magpie 監聽別的連接埠，改 `connector/index.js` 頂部的 `BASE_URL`，並同步調整 `runtime.permissions`。

## 從原始碼安裝

複製倉庫後，把執行期檔案複製到說吧的外掛目錄：

```console
git clone https://github.com/VZqwq/sayit-magpie-provider.git
```

再把 `manifest.json`、`sayit-package.json` 和 `connector/` 複製到 `<SayItData>/plugins/magpie-local/`，重新啟動說吧。本機未簽章外掛會按 unsigned 等級載入，可以在外掛列表裡啟用。

## 開發測試

執行單元測試（使用模擬宿主，不需要啟動 Magpie）：

```console
npm test
```

測試涵蓋對話請求對應、`reasoning_effort: none`、即時辨識 partial 與 final 事件，以及 WAV 多部分請求體產生。

## 授權

採用 MITNC-1.0 授權，見 [LICENSE](LICENSE)。版權歸 VZqwq 所有（2026）。
