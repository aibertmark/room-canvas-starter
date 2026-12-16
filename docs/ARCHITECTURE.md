# 查看器架构

```mermaid
flowchart LR
  A[虚构示例] --> C[本机项目服务]
  B[个人数据与素材] --> C
  C --> D[校验字段和引用]
  D --> E[页面状态]
  E --> F[SVG 平面]
  E --> G[Three.js 三维场景]
  E --> H[本地方案导出]
  G --> I[浏览器快照]
```

## 模块边界

| 模块 | 职责 |
| --- | --- |
| `server.mjs` | 选定单一数据源，读取已声明的文件，提供页面、依赖与项目读写 API |
| `src/validate.js` | 校验数据结构、尺寸、引用、文件名和路径顶点，拒绝未知字段 |
| `src/main.js` | 管理视角、房间、工具、昼夜、A/B 方案、键盘与本地下载 |
| `src/plan.js` | 从房间坐标绘制 SVG、尺寸和可操作的房名 |
| `src/scene.js` | 构造墙体与地面，驱动投影、相机、照明、线路和快照 |
| `src/furnish.js` | 根据用途生成可缩放的家具组合，木饰面来自所属房间 |
| `src/surfaces.js` | 管理材质缓存、程序化纹理、本地图像和换色过渡 |
| `index.html`、`src/style.css` | 视角栏、操作栏、工具面板、移动设备布局及减少动态效果 |

`GET /api/project` 返回 `{ source, project }`。`source` 为 `example` 或 `private`。只有当前清单中引用的文件可通过 `GET /assets/<文件名>` 加载。普通模式通过 PUT /api/project 校验、备份并原子替换个人项目。示例专用模式禁用项目写入。服务不列目录、不提供源码文件夹的任意路径。

## 场景状态

`createScene(host, project, { onRoom, onError })` 返回 `update`、`snapshot`、`dispose`。首帧先调用 `update`，随后传入变化的状态。房间和线路均用稳定 ID，空值表示全屋或没有线路选择。

```js
scene.update({
  mode: 'real',
  room: null,
  lighting: 'day',
  finishes: Object.fromEntries(project.rooms.map(r => [r.id, r.finishes])),
  route: null,
  reduced: false
})
```

用户进入房间时，镜头从全屋正交视角过渡到透视视角。平面单独用 SVG 绘制。选中线路后回到全屋灰模。A/B 由两份独立的项目快照组成，保存时将另一份挂在 comparison.other 下。图片异步加载完成后核对当前选项，避免迟到的结果覆盖后一次选择。

## 几何与出图

- 编辑和保存保留原始坐标。校准需要显式操作。保存请求失败时保留未保存状态，用户可检查后重试。
- `src/design.js` 在同层同标高的共线墙段之间推导完整落在共享段内的开口。两侧各按半墙厚表达。跨墙段的洞口与复杂节点需人工核查。
- 平面、三维、图纸与本机 Blender 构建使用派生数据，避免将镜像开口写回项目。Blender 读取临时场景快照，浏览器与离线模型细节仍有差异。
- `src/mep.js` 处理线路建议与路径检查。`src/cad.js` 生成分张图纸、毫米制 DXF 和清单。全图拼版用于浏览。
