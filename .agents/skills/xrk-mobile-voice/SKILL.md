---
name: xrk-mobile-voice
description: >-
  手机本机 ASR（SenseVoice）：录音走原生 WavRecorder、模型进 guest XRK_HOME、
  sherpa 硬装进 rootfs。改语音录制 / 「试一句」/ SenseVoice 准备 / 缺 sherpa
  报错 / 打含语音的 APK 时使用。Desktop·浏览器勿注入原生桥。
---

# 手机本机语音（SenseVoice）

教科书：[docs/voice.md](../../../docs/voice.md)。打包总控：`xrk-mobile-apk` · `xrk-dev-surfaces` 面 C。

## 三层分清（禁止混）

| 层 | 谁做 | 落点 |
|----|------|------|
| **录音** | 手机壳 | Android `WavRecorder`（`xrk/voice`）→ 16 kHz mono WAV |
| **转写** | guest Host | Face `voice.transcribe`（或兼容 `speech/transcribe`）+ `sherpa-onnx-node` |
| **模型** | guest Host 下载 | `{XRK_HOME}/voice/sensevoice/`（机内常为 `/root/.xrk/voice/sensevoice`） |

**不是**「只能原生 STT」：识别仍在 guest Linux；原生只负责麦克风。

## 各端录音（勿互相污染）

| 表面 | 录音 API | 改哪里 |
|------|----------|--------|
| **手机 LocalHostShell**（产品 Face WebView） | 注入 `XrkVoiceCapture`：把 `getUserMedia`/`MediaRecorder` 接到 `WavRecorder` | 手机仓 `app/lib/shell/host_webview_mic.dart` · `local_host_shell.dart` |
| **Desktop / 浏览器** | 真 `getUserMedia` + `MediaRecorder`（`@xrkseek/exec-voice/capture`） | **禁止**注入 `XrkVoiceCapture`；Electron / 普通浏览器保持 DOM 路径 |
| **Flutter 原生 Composer**（非 LocalHostShell 主路径） | 同 `xrk/voice` `startRecorder` | `VoicePlugin` / `voice_controller.dart` |

WebView Chromium 在多数国产 ROM 上会报 `Could not start audio source`——**不要**再靠「多一层 permission grant」硬扛；产品路径就是原生桥。

## 模型与 sherpa（必须对得上）

| 资产 | 正确位置 | 谁装 |
|------|----------|------|
| `model.int8.onnx` · `tokens.txt` · `silero_vad.onnx` | guest `{XRK_HOME}/voice/sensevoice/` | Host `voice.prepare`（Settings「下载并准备」/ 设置球 / 首授麦） |
| `sherpa-onnx-node` + `sherpa-onnx-linux-arm64` | guest `/opt/xrk/node_modules/` | **runtime 构建硬门禁**（`build-runtime.sh` `install_sherpa_native`） |

- 卡片绿点「已就绪」= 模型目录齐 **且** `sherpa` 可加载。只下模型、rootfs 缺 binding → 「模型已就位，但 Host 缺 sherpa」。
- **禁止**二次 `npm install` 装 sherpa（会撞 ENGINE_TGZ 残留 `workspace:*` → EUNSUPPORTEDPROTOCOL → 软 WARN 出烂包）。用 `npm pack` 解包，或 `SHERPA_PACK_DIR` 预打包。
- AGT 常拉不到 registry：本机 `npm pack` → `.release/sherpa-packs/` → `agt-rebuild-runtime.py` 上传；验收须 **`SHERPA_OK`**（日志含 `ready for local ASR` + `sherpa-onnx.node present in rootfs`）。

## 标准改动顺序

1. 只动壳录音桥 → `build-install-mumu.ps1`（runtime 已齐即可）。
2. 动 Host / Face / `exec-voice` / 模型逻辑 → `pack-local-engine.ps1` → `agt-rebuild-runtime.py`（须 `SHERPA_OK`）→ `agt-pull-runtime.py` → 再打 APK。
3. 宣称修好「试一句」/ 本机识别 → 真机：开麦或 Settings「试一句」出字；不要只测 Face RPC。

## 禁止

- 手机 WebView 继续主路径走 Chromium `getUserMedia` 当产品录音
- Desktop / 浏览器代码里依赖 `window.XrkVoiceCapture`
- runtime 缺 sherpa 仍出 APK（软 WARN）
- 把模型下到工作区或宿主机家目录冒充 guest `{XRK_HOME}`
- 把本条日记腔 / 「对齐某某」写进 `docs/voice.md`（教科书只写契约）

## 相关

- `xrk-mobile-apk`（ENGINE_TGZ · 出包门禁）
- `xrk-github-npm-net`（sherpa pack 官方源 + Clash）
- rule `xrk-mobile-voice` · `xrk-mobile-apk`
