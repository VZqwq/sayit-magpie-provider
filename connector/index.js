// Magpie local gateway provider for SayIt: realtime dictation via WorkBuddy
// transcription and chat via DeepSeek V4.1 Flash with reasoning disabled.
export default function createProvider(host) {
  const BASE_URL = "http://127.0.0.1:3425/v1";
  const STT_MODEL = "workbuddy/workbuddy-transcribe";
  const LLM_MODEL = "workbuddy/deepseek-v4.1-flash";
  const LLM_FALLBACK_MODEL = "workbuddy-ai/deepseek-v4.1-flash-sg";
  const STREAM_INTERVAL_MS = 600;
  const MIN_STREAM_BYTES = 6400;
  const MIN_FLUSH_BYTES = 16000;
  const SILENCE_RUN_BYTES = 9600;
  const MAX_SEGMENT_BYTES = 256000;
  const FINAL_PADDING_BYTES = 9600;

  let session = null;

  function asciiBytes(text) {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
    return out;
  }

  function writeU32(bytes, at, value) {
    bytes[at] = value & 0xff;
    bytes[at + 1] = (value >>> 8) & 0xff;
    bytes[at + 2] = (value >>> 16) & 0xff;
    bytes[at + 3] = (value >>> 24) & 0xff;
  }

  function buildWav(chunks, totalBytes, paddingBytes) {
    const pad = paddingBytes || 0;
    const dataBytes = totalBytes + pad;
    const wav = new Uint8Array(44 + dataBytes);
    wav.set(asciiBytes("RIFF"), 0);
    writeU32(wav, 4, 36 + dataBytes);
    wav.set(asciiBytes("WAVE"), 8);
    wav.set(asciiBytes("fmt "), 12);
    writeU32(wav, 16, 16);
    wav[20] = 1;
    wav[22] = 1;
    writeU32(wav, 24, 16000);
    writeU32(wav, 28, 32000);
    wav[32] = 2;
    wav[34] = 16;
    wav.set(asciiBytes("data"), 36);
    writeU32(wav, 40, dataBytes);
    let offset = 44;
    for (const chunk of chunks) {
      wav.set(chunk, offset);
      offset += chunk.length;
    }
    return wav;
  }

  function buildMultipart(model, wav) {
    const boundary = "----sayitmagpie" + host.time.now();
    const head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n" + model +
      "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"recording.wav\"\r\nContent-Type: audio/wav\r\n\r\n";
    const tail = "\r\n--" + boundary + "--\r\n";
    const headBytes = asciiBytes(head);
    const tailBytes = asciiBytes(tail);
    const body = new Uint8Array(headBytes.length + wav.length + tailBytes.length);
    body.set(headBytes, 0);
    body.set(wav, headBytes.length);
    body.set(tailBytes, headBytes.length + wav.length);
    return { boundary, body };
  }

  function magpieError(prefix, response) {
    let detail = "";
    try {
      const parsed = JSON.parse(response.bodyText);
      if (parsed && parsed.error) {
        detail = typeof parsed.error === "string" ? parsed.error : (parsed.error.message || "");
      } else if (parsed && typeof parsed.message === "string") {
        detail = parsed.message;
      }
    } catch (_error) {
      detail = response.bodyText || "";
    }
    const text = String(detail);
    const lowered = text.toLowerCase();
    if (
      response.status === 401
      || lowered.includes("unauthorized")
      || lowered.includes("refused this account")
      || lowered.includes("sign-in")
      || lowered.includes("revoked")
      || lowered.includes("refresh token")
    ) {
      return new Error("Magpie 的 WorkBuddy 账号未登录或登录已过期，请打开 Magpie → Providers → WorkBuddy 重新登录后再试");
    }
    if (response.status === 429) {
      return new Error("Magpie 请求过于频繁（HTTP 429），请稍后再试");
    }
    if (response.status >= 500) {
      return new Error("Magpie 服务暂时不可用（HTTP " + response.status + "），请检查 Magpie 是否在运行");
    }
    return new Error(prefix + "（HTTP " + response.status + "）" + (text ? "：" + text.slice(0, 120) : ""));
  }

  function transcribe(chunks, totalBytes, paddingBytes) {
    const wav = buildWav(chunks, totalBytes, paddingBytes);
    const { boundary, body } = buildMultipart(STT_MODEL, wav);
    const response = host.http.request({
      method: "POST",
      url: BASE_URL + "/audio/transcriptions",
      headers: { "Content-Type": "multipart/form-data; boundary=" + boundary },
      bodyBase64: host.base64.encode(body),
    });
    if (response.status < 200 || response.status >= 300) {
      throw magpieError("Magpie 转写失败", response);
    }
    const parsed = JSON.parse(response.bodyText);
    return parsed && typeof parsed.text === "string" ? parsed.text : "";
  }

  function schedulePartial(current) {
    if (!current || current.cancelled || current.finishing) return;
    current.timer = setTimeout(() => {
      current.timer = null;
      if (current.cancelled || current.finishing) return;
      if (current.authFailed) return;
      try {
        if (current.needFlush && current.totalBytes > 0) {
          const text = transcribe(current.chunks, current.totalBytes, 0);
          if (text.length > 0) current.committedText = joinText(current.committedText, text);
          current.chunks = [];
          current.totalBytes = 0;
          current.segmentPeak = 0;
          current.silenceRun = 0;
          current.needFlush = false;
          current.lastText = current.committedText;
          if (!current.cancelled && !current.finishing && current.lastText.length > 0) {
            host.emit({ type: "partial", text: current.lastText });
          }
        } else if (current.totalBytes >= MIN_STREAM_BYTES) {
          const text = transcribe(current.chunks, current.totalBytes, 0);
          const combined = joinText(current.committedText, text);
          if (combined.length > 0) {
            current.lastText = combined;
            if (!current.cancelled && !current.finishing) {
              host.emit({ type: "partial", text: combined });
            }
          }
        }
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        host.log("warn", "Magpie 增量转写失败：" + message);
        if (message.includes("未登录或登录已过期")) {
          // Keep the session alive and keep the last good transcript so the
          // final step can still return it (and SayIt can polish it).
          current.authFailed = true;
          if (current.timer !== null) {
            clearTimeout(current.timer);
            current.timer = null;
          }
          return;
        }
      }
      schedulePartial(current);
    }, STREAM_INTERVAL_MS);
  }

  function resetSession() {
    if (session && session.timer !== null) clearTimeout(session.timer);
    session = null;
  }

  function joinText(left, right) {
    if (!left) return right;
    if (!right) return left;
    const last = left.slice(-1);
    const first = right.slice(0, 1);
    const isWord = ch => /[A-Za-z0-9]/.test(ch);
    return isWord(last) && isWord(first) ? left + " " + right : left + right;
  }

  function rmsOf(bytes) {
    const count = Math.floor(bytes.length / 2);
    if (count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < count; i += 1) {
      const value = ((bytes[i * 2] | (bytes[i * 2 + 1] << 8)) << 16) >> 16;
      const normalized = value / 32768;
      sum += normalized * normalized;
    }
    return Math.sqrt(sum / count);
  }

  function contentText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      let out = "";
      for (const part of content) {
        if (typeof part === "string") out += part;
        else if (part && typeof part.text === "string") out += part.text;
        else if (part && typeof part.value === "string") out += part.value;
      }
      return out;
    }
    return "";
  }

  function buildMessages(payload) {
    const messages = [];
    if (payload && typeof payload.system === "string" && payload.system.length > 0) {
      messages.push({ role: "system", content: payload.system });
    }
    const source = payload && Array.isArray(payload.messages) ? payload.messages : [];
    for (const message of source) {
      if (!message) continue;
      const role = typeof message.role === "string" ? message.role : "user";
      const content = contentText(message.content);
      if (content.length > 0 || role === "system") messages.push({ role, content });
    }
    if (messages.length === 0 && payload) {
      const fallback = typeof payload.prompt === "string" ? payload.prompt : (typeof payload.input === "string" ? payload.input : "");
      if (fallback.length > 0) messages.push({ role: "user", content: fallback });
    }
    return messages;
  }

  function requestChat(model, payload) {
    const messages = buildMessages(payload);
    const body = { model, messages, stream: false, reasoning_effort: "none" };
    if (payload && typeof payload.temperature === "number") body.temperature = payload.temperature;
    if (payload && typeof payload.maxOutputTokens === "number") body.max_tokens = payload.maxOutputTokens;
    return host.http.request({
      method: "POST",
      url: BASE_URL + "/chat/completions",
      headers: { "Content-Type": "application/json" },
      bodyText: JSON.stringify(body),
    });
  }

  function shouldFallbackChat(response) {
    if ([401, 402, 403, 429].includes(response.status) || response.status >= 500) return true;
    const text = String(response.bodyText || "").toLowerCase();
    return text.includes("insufficient_quota")
      || text.includes("quota")
      || text.includes("allowance")
      || text.includes("insufficient")
      || text.includes("credit")
      || text.includes("余额")
      || text.includes("积分")
      || text.includes("额度");
  }

  function parseChatResponse(response) {
    if (response.status < 200 || response.status >= 300) {
      throw magpieError("Magpie 对话失败", response);
    }
    const parsed = JSON.parse(response.bodyText);
    const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null;
    const message = choice && choice.message ? choice.message : {};
    const usage = parsed && parsed.usage ? parsed.usage : null;
    return {
      output: typeof message.content === "string" ? message.content : "",
      reasoningOutput: typeof message.reasoning_content === "string" ? message.reasoning_content : "",
      usage: usage ? {
        inputTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null,
        outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null,
        reasoningTokens: usage.completion_tokens_details && typeof usage.completion_tokens_details.reasoning_tokens === "number" ? usage.completion_tokens_details.reasoning_tokens : null,
        totalTokens: typeof usage.total_tokens === "number" ? usage.total_tokens : null,
      } : null,
      finishReason: choice && typeof choice.finish_reason === "string" ? choice.finish_reason : "stop",
    };
  }

  function chat(payload) {
    const primary = requestChat(LLM_MODEL, payload);
    if (primary.status >= 200 && primary.status < 300) return parseChatResponse(primary);
    if (shouldFallbackChat(primary)) {
      host.log("warn", "主模型 " + LLM_MODEL + " 不可用，回退到 " + LLM_FALLBACK_MODEL);
      const fallback = requestChat(LLM_FALLBACK_MODEL, payload);
      if (fallback.status >= 200 && fallback.status < 300) return parseChatResponse(fallback);
      throw magpieError("Magpie 对话失败（主模型与 SG 回退均失败）", fallback);
    }
    throw magpieError("Magpie 对话失败", primary);
  }

  return {
    initialize() {},

    realtimeStart() {
      resetSession();
      const current = {
        chunks: [], totalBytes: 0, committedText: "", lastText: "",
        segmentPeak: 0, silenceRun: 0, needFlush: false,
        timer: null, finishing: false, cancelled: false, authFailed: false,
      };
      session = current;
      host.emit({ type: "ready" });
      schedulePartial(current);
    },

    realtimeAudio(pcm16) {
      if (!session || session.finishing || session.cancelled) return;
      if (!pcm16 || pcm16.length === 0) return;
      const copy = new Uint8Array(pcm16.length);
      copy.set(pcm16);
      session.chunks.push(copy);
      session.totalBytes += copy.length;
      const rms = rmsOf(copy);
      if (rms > session.segmentPeak) session.segmentPeak = rms;
      const threshold = Math.min(0.03, Math.max(0.006, session.segmentPeak * 0.12));
      if (rms < threshold) session.silenceRun += copy.length;
      else session.silenceRun = 0;
      if (
        session.totalBytes >= MAX_SEGMENT_BYTES
        || (session.silenceRun >= SILENCE_RUN_BYTES && session.totalBytes >= MIN_FLUSH_BYTES)
      ) {
        session.needFlush = true;
      }
    },

    realtimeFinish() {
      const current = session;
      if (!current) {
        host.emit({ type: "finished" });
        return;
      }
      current.finishing = true;
      if (current.timer !== null) {
        clearTimeout(current.timer);
        current.timer = null;
      }
      if (current.totalBytes === 0) {
        host.emit({ type: "final", text: current.lastText || "" });
        host.emit({ type: "finished" });
        return;
      }
      try {
        const text = transcribe(current.chunks, current.totalBytes, FINAL_PADDING_BYTES);
        const finalText = joinText(current.committedText, text);
        host.emit({ type: "final", text: finalText || current.lastText || "" });
        host.emit({ type: "finished" });
      } catch (error) {
        if (current.lastText.length > 0) {
          host.emit({ type: "final", text: current.lastText });
          host.emit({ type: "finished" });
        } else {
          host.emit({ type: "error", code: "upstream_error", message: error && error.message ? error.message : String(error) });
        }
      }
    },

    realtimeStop() {
      if (session) {
        session.cancelled = true;
        if (session.timer !== null) clearTimeout(session.timer);
      }
      session = null;
    },

    invoke(request) {
      if (request.operation === "discoverModels") {
        return [{ modelId: "magpie-ds-v4.1-flash", displayName: "Magpie · DeepSeek V4.1 Flash", contextWindow: 128000, maxOutputTokens: 8192 }];
      }
      if (request.operation === "chat") return chat(request.payload || {});
      throw new Error("未实现操作：" + request.operation);
    },

    onHostEvent() {},
  };
}
