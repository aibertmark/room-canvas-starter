# 多算力可插拔渲染配置指南

## 漫游光照队列

网页「渲染 → 漫游光照」或 MCP rc_blender_and_render 使用已保存的方案。云端计算每间地面间接光和 HDR 探针。Three.js 继续实时绘制，其他表面仍使用实时光照。任务完成后刷新页面。

- cloud_check 只检查 Blender 和本机配置。colab-cli 还会查询会话，不创建实例。Modal 和 RunPod 的检查不验证远端部署。
- cloud_bake 先用 dryRun=true、rate=60、budget=500 估算（示例价格，每小时美分与累计美分）。room 省略为全屋。提交需要 confirmCloud=true 且关闭 dryRun，单间也上传完整场景。默认 samples=16、parallel=1、seconds=600、retries=1。每次尝试按秒数向上取整至美分预留，达到预算即停止派发。准备、排队、传输、取消延迟与供应商计费差异可能使实际账单超出预估。
- cloud_jobs 可传 job 查询详情。cloud_cancel 尝试取消，需核对供应商后台。cloud_resume 指定 job 续跑未完成部分，沿用已预留金额，可提高 budget，支持 dryRun，执行同样需 confirmCloud。保持启动任务的进程运行。场景改变后重新估算。相同签名和采样且文件存在时复用云贴图，force=true 强制重算。
- 本地 POST /api/render/walk，JSON action 分别为 check、start、list、status、cancel、resume。返回 result 或 error。
- Colab CLI 需登录并配置 GPU。Modal 和 RunPod 需重新部署本目录 Worker，配置端点与令牌。本机安装 AWS CLI，双方设置 RC_BAKE_BUCKET，私有 S3 桶 rc-walk/ 前缀本机可写与删除、Worker 可读。配置短期过期清理以处理异常退出。请先确认素材允许上传。


Room Canvas 在软件层面内置了 **5 种可自由切换的渲染算力后端**，统一复用同一份跨平台渲染脚本 [blender/render_scene.py](../blender/render_scene.py)，且所有密钥与路径均保存在仅本机可见的 `private/cloud-config.json`（权限 `0600`，已在 `.gitignore` 中排除，不会进入 Git）。

| 后端 ID | 适用场景 | 特点 |
| :--- | :--- | :--- |
| `local-metal` | 日常草图、选材与快速确认 | 调用本机 Apple Silicon **Metal GPU**（Blender 5.2+ Cycles + OpenImageDenoise），零上传、约 10–30 秒出图 |
| `modal` | 4K 终稿、多机位批量全自动云渲染 | Serverless GPU（L4 / A10G / A100），空闲 0 费用、按秒计费，网页一键全自动提交与回传 |
| `runpod` | 4K 终稿、自定义 NVIDIA 显卡型号 | RunPod Serverless REST API 异步队列，支持网页取消与自动拉回成图 |
| `colab-cli` | 复用 Colab 算力或交由 AI Agent 自动调度 | 基于官方 **`google-colab-cli`**（`colab`），支持软件一键执行或复制指令交由 Antigravity / Codex / Claude 自主调度与容错 |
| `colab-drive` | 浏览器 Colab Notebook 批量队列 | 将 `.blend` 与任务清单写入本地 Google Drive 同步目录，Colab 端自动监听出图并同步回画廊 |

---

## 1. Modal Serverless GPU 一键部署（推荐主力云渲染）

```sh
pip install modal
modal setup
modal secret create room-canvas-render RC_RENDER_TOKEN="替换为你生成的随机密钥"
modal deploy cloud/modal_blender.py
```

部署完成后，将控制台输出的 `https://...modal.run` 地址与 `RC_RENDER_TOKEN` 填入网页「渲染 → Modal Serverless GPU API」保存即可全自动调用（也支持通过环境变量 `MODAL_RENDER_URL`、`MODAL_API_TOKEN` 注入）。

---

## 2. RunPod Serverless GPU 部署

1. 使用仓库内置的 [cloud/Dockerfile.runpod](../cloud/Dockerfile.runpod) 构建并推送镜像到 Docker Hub / GHCR：
   ```sh
   docker build -f cloud/Dockerfile.runpod -t <your-namespace>/room-canvas-blender:5.2.1 .
   docker push <your-namespace>/room-canvas-blender:5.2.1
   ```
2. 在 RunPod 控制台新建 Serverless Endpoint（选择 RTX 4090 / L4 / A40 等 GPU），获取 **Endpoint ID** 与 **API Key**。
3. 填入网页「渲染 → RunPod Serverless GPU API」保存即可使用（也支持环境变量 `RUNPOD_ENDPOINT_ID`、`RUNPOD_API_KEY`）。

---

## 3. Google Colab 官方 CLI（`colab-cli`）与大模型自动调度

本方案基于 Google 官方 `google-colab-cli`（`colab` 命令）：

```sh
# 如尚未安装：
uv tool install google-colab-cli
# 验证登录（oauth2 浏览器授权，或无头 Agent 推荐使用 --auth=adc）：
colab sessions
```

- **软件一键直连**：在网页「渲染」面板选择 `Colab (google-colab-cli / 大模型调度)`，配置目标 GPU（`T4` / `L4` / `A100` / `H100`）后点「开始渲染效果图」。软件会自动执行：
  1. `colab new -s rc_<id> --gpu <GPU>`（高配 GPU 配额不足时自动降级 `T4`）
  2. `colab upload` 上传 `private/scene.blend` 与 `blender/render_scene.py`
  3. `colab exec -f cloud/colab_render_worker.py` 在 Colab VM 缓存安装 Blender 5.2 并执行 GPU 渲染
  4. `colab download` 拉回成品 PNG 到 `private/renders/`
  5. `finally` 阶段强制 `colab stop`，杜绝空闲 VM 消耗 Compute Units
- **大模型自主调度**：点击面板中的 **「复制大模型 Colab CLI 调度指令」**，直接粘贴给 **Antigravity / Codex / Claude**，由大模型调用 `colab` CLI 完成渲染、查看日志、自动降级与画廊回传。

---

## 4. Colab + Google Drive 队列（`colab-drive`）

适合已有 Google Drive 桌面客户端同步的场景：
1. 在本地 Google Drive 同步盘中创建一个目录（例如 `RoomCanvas`），将本地路径填入「渲染 → Colab + Google Drive 队列」。
2. 在网页点击「开始渲染效果图」，任务与打包好的 `.blend` 会自动写入 `<目录>/queue/`。
3. 在浏览器打开 Google Colab（选择 GPU 运行时），运行 [cloud/colab_drive_runner.py](../cloud/colab_drive_runner.py) 即可自动批量渲染并将结果 PNG 写回 `done/`，本地网页自动检测并展示到画廊。
