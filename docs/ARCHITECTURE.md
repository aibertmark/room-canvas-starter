# 查看器架构

```mermaid
flowchart LR
  A[虚构示例] --> C[本机只读服务]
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
| `server.mjs` | 选定单一数据源，读取已声明的文件，提供页面、依赖与只读 API |
| `src/validate.js` | 校验数据结构、尺寸、引用、文件名和路径顶点，拒绝未知字段 |
| `src/main.js` | 管理视角、房间、工具、昼夜、A/B 方案、键盘与本地下载 |
| `src/plan.js` | 从房间坐标绘制 SVG、尺寸和可操作的房名 |
| `src/scene.js` | 构造墙体与地面，驱动投影、相机、照明、线路和快照 |
| `src/furnish.js` | 根据用途生成可缩放的家具组合，木饰面来自所属房间 |
| `src/surfaces.js` | 管理材质缓存、程序化纹理、本地图像和换色过渡 |
| `index.html`、`src/style.css` | 视角栏、操作栏、工具面板、移动设备布局及减少动态效果 |

`GET /api/project` 返回 `{ source, project }`。`source` 为 `example` 或 `private`。只有当前清单中引用的文件可通过 `GET /assets/<文件名>` 加载。服务不接收写入、不列目录、不提供源码文件夹的任意路径。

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

用户进入房间时，镜头从全屋正交视角过渡到透视视角。平面单独用 SVG 绘制。选中线路后回到全屋灰模。试配方案共用相机，独立保存每个房间的材质选择。图片异步加载完成后核对当前选项，避免迟到的结果覆盖后一次选择。

## 继续扩展

- 非矩形空间可新增轮廓、开口与墙段协议。同步更新平面、三维建模、拾取和相机边界，再用凹多边形等虚构样本测试。
- 精确家具可将本地模型清单加入协议，用房间局部坐标与米制单位替换程序化家具。对接时把变换矩阵、材质槽和测量依据分开记录。
- 增加离线渲染时，应显式导出相机、当前方案、光照和几何快照，取消过期任务，结果留在个人数据目录。
- 设备或管线图可通过独立 ID 关联端点、控制关系与资料。展示层不负责下发控制指令。
