# 图像生成

> **读者**：集成者 · Agent 作者

文生图 / 图生图缝：`@xrkseek/exec-image-gen`。模型工具 `image_generate`（Hermes 单工具风格：有参考图即 edit）；Provider 可换；工具 schema 按 `capabilities()` 动态重建。

## 工具

| 工具 | 作用 |
|------|------|
| `image_generate` | 文生图；若 Provider 支持 edit，可传 `image_url` / `reference_image_urls` / `reference_attachment_ids` 做图生图编辑。有 `AttachmentStore` 时：聊天展开预览图，文本给 `attachmentId=sha256:…`（可再 `read_image`）；无 store 时诚实说明不可持久化 |

### 参数

| 参数 | 说明 |
|------|------|
| `prompt` | 必填；文生描述或编辑指令 |
| `size` / `n` / `model` | 可选 |
| `image_url` | 主参考图：`https` · `attachment:<id>` · **本地工作区/OS 图片路径**（Host FS 白名单，与 `read_image` 同缝）；勿贴 `data:image/…;base64,…`（会截断） |
| `reference_image_urls` | 额外参考（同上） |
| `reference_attachment_ids` | Host 附件 id（优先；亦可在此传本地路径）。**不要**用 bash 把文件拷进 `{XRK_HOME}/attachments/v1/objects` — 直接传路径或真实 `attachmentId` |

无参考图 → `POST /images/generations`；有参考图 → `POST /images/edits`（OpenAI；memory 记 `modality=image`）。本地路径经 `importImageFile` / `saveImage` 正规入库后再送给 Provider，与 Hermes「local path as ref」同口径。

## 启用

优先序：**Settings（产品真源）** → **Credentials（密钥）** → **env（仅 CI / 无头旁路）**。

| 通道 | 内容 |
|------|------|
| **Settings** | Face ns `image-gen`：`mode` = 关 / openai / fal / xai / openrouter / deepinfra / krea / meta-ai · 可选 `baseUrl` · `model`（Settings → Plugins → **图像生成**） |
| **Credentials** | openai：`XRK_IMAGE_GEN_OPENAI_KEY` · fal：`XRK_IMAGE_GEN_FAL_KEY` · xai：`XRK_IMAGE_GEN_XAI_KEY` · openrouter：`XRK_IMAGE_GEN_OPENROUTER_KEY` · deepinfra：`XRK_IMAGE_GEN_DEEPINFRA_KEY` · krea：`XRK_IMAGE_GEN_KREA_KEY` · meta-ai：`XRK_IMAGE_GEN_META_KEY`（各有公开 env 回落） |
| **仅 env** | `XRK_IMAGE_GEN=memory` · `=1` / `openai` / `fal` / `xai` / `openrouter` / `deepinfra` / `krea` / `meta-ai`（旁路 Settings）· 可选 `XRK_IMAGE_GEN_BASE_URL` / `XRK_IMAGE_GEN_MODEL` |

**热挂载**：Settings → Plugins → **图像生成** 选 mode，并在 Credentials 填对应密钥后，Face 发 `settings/document-updated`（`image-gen`）或 `credentials/updated` → Host `invalidateAgents` 重建 composition，**下一轮**起 `image_generate` 进 catalog（忙会话等回合结束）。关掉 mode / 清密钥同理卸下。非空 `XRK_IMAGE_GEN` 为 CI 旁路。

| Settings / env | 行为 |
|----------------|------|
| （未设 / 关 / 无密钥） | **不登记** `image_generate`（省 catalog + 引导句） |
| `memory`（仅 env） | 内存 Provider（1×1 PNG；支持 edit 路径测例） |
| `1` / openai | OpenAI Images；需钥；默认最多 16 张参考图 |
| `fal` | FAL queue（Hermes 满编 catalog；默认 `fal-ai/flux-2/klein/9b`） |
| `xai` | xAI Grok Imagine |
| `openrouter` | OpenRouter Dedicated Image API（默认 Gemini Flash Image） |
| `deepinfra` | DeepInfra OpenAI 兼容（**仅文生图**；诚实拒参考图） |
| `krea` | Krea 2 异步作业（medium / large / turbo） |
| `meta-ai` | Meta Muse（**仅文生图**） |

也可注入自定义 `ImageGenService`（实现 `capabilities()` + `generate`）。

---

# Image generation

> **Audience**: Integrators · Agent authors

Text-to-image / image-to-image seam: `@xrkseek/exec-image-gen`. Model tool `image_generate` (Hermes one-tool style: refs select edit). Schema rebuilds from Provider `capabilities()`.

## Tools

| Tool | Role |
|------|------|
| `image_generate` | Text-to-image; with edit-capable Provider also accepts `image_url` / `reference_image_urls` / `reference_attachment_ids` (`attachment:<id>` · https · **local workspace/OS image path** via the same FS allowlist as `read_image`). With `AttachmentStore`: chat gallery + `attachmentId=sha256:…` (re-inspect via `read_image`); without store, fails open that bytes are not durable. Do not bash-copy into `{XRK_HOME}/attachments`. |

No refs → OpenAI `images/generations`; with refs → `images/edits`. FAL/xAI follow the same tool surface via their Providers.

## Enable

Precedence: **Settings (product SoT)** → **Credentials (secrets)** → **env (CI / headless bypass only)**.

| Channel | Fields |
|---------|--------|
| **Settings** | Face ns `image-gen`: `mode` off/openai/fal/xai/openrouter/deepinfra/krea/meta-ai · optional `baseUrl` · `model` |
| **Credentials** | openai · fal · xai · openrouter · deepinfra · krea · meta-ai slots (with public env fallbacks) |
| **Env-only** | `XRK_IMAGE_GEN=memory` · `=1` / `openai` / `fal` / `xai` / `openrouter` / `deepinfra` / `krea` / `meta-ai` |

**Hot remount**: Settings → Plugins → **Image gen** + Credentials → Face `settings/document-updated` (`image-gen`) or `credentials/updated` → Host `invalidateAgents` rebuilds composition; `image_generate` appears on the **next turn** (busy sessions wait for drain). Clearing mode/key unmounts the same way. Non-empty `XRK_IMAGE_GEN` is the CI bypass. Custom Providers inject via `ImageGenService`.

| Settings / env | Behavior |
|----------------|----------|
| (unset / off / no key) | **Does not register** `image_generate` |
| `memory` (env only) | In-memory Provider |
| `1` / openai · fal · xai · openrouter · deepinfra · krea · meta-ai | Needs matching key; see Chinese table above |
