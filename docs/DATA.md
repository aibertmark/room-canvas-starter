# 数据协议 v1

一个项目对应一个目录。把个人版本放到下列路径，启动时只读取当前项目。没有个人版时，查看器使用仓库中的虚构数据。示例可单独通过 `npm run example` 打开。

```text
private/
  project.json
  assets/
    grain.jpg
    section.pdf
  notes.md
```

`assets` 在没有引用图片或图纸时可以省略。`notes.md` 是可选的本地记录，应用不会读取。文件名和字段都区分大小写，JSON 使用 UTF-8。

## 最小可运行项目

将以下内容保存为 `private/project.json`。这是一个没有图纸、没有家具的虚构单间。改动尺寸后，重启服务并刷新页面。

```json
{
  "version": 1,
  "title": "单间练习",
  "rooms": [
    {
      "id": "space",
      "name": "试验间",
      "kind": "empty",
      "x": 0, "z": 0,
      "width": 4, "depth": 3, "height": 2.7,
      "finishes": { "floor": "light", "wall": "chalk", "wood": "brown" }
    }
  ],
  "materials": [
    { "id": "light", "name": "浅砂", "surface": "floor", "color": "#dfd6bf", "pattern": "stone" },
    { "id": "chalk", "name": "白垩", "surface": "wall", "color": "#f8f6f1" },
    { "id": "brown", "name": "棕木", "surface": "wood", "color": "#947158", "pattern": "oak" }
  ],
  "routes": []
}
```

## 坐标与字段

全部长度使用米。平面左上角为约定原点，X 轴向右，Z 轴向下，Y 轴从地面向上。坐标允许负值。房间的位置是其左上角，宽度沿 X，进深沿 Z。家具使用房间局部坐标。线路顶点使用全屋坐标。

| 对象 | 必填 | 可选 |
| --- | --- | --- |
| 项目 | `version` 固定为数字 1，`title`、`rooms`、`materials`、`routes` | 无 |
| 房间 | `id`、`name`、`kind`、`x`、`z`、`width`、`depth`、`height`、`finishes` | `drawing` |
| 材质 | `id`、`name`、`surface`、`color` | `texture`、`pattern` |
| 线路 | `id`、`name`、`kind`、`room`、`detail`、`points` | 无 |

- 各类 ID 在对应列表内唯一，由英文字母开头，后接英数字、短横线或下划线，最多 48 个字符。避免使用对象原型中的名称。项目标题、显示名称和线路说明分别最多 100、80、300 个字符。未知字段会被拒绝。
- 允许 1 至 128 个互不重叠、可贴边的矩形。平面边界在 ±1000 米内，宽深 0.5 至 100 米，高 1 至 20 米。`kind` 可选 `lounge`、`sleep`、`work`、`dining`、`empty`。这些值仅决定示意家具组合。
- 允许 3 至 256 个材质。`finishes` 需要完整的 `floor`、`wall`、`wood` 三个引用，引用的材质 `surface` 必须一致。`color` 为六位十六进制颜色，`pattern` 可用 `oak`、`stone`、`plain`。指定 `texture` 时优先显示本地图片。
- 允许 0 至 512 条线路。`kind` 可选 `water`、`power`、`light`、`network`。`room` 为所属房间 ID。`points` 含 2 至 256 个 `[x,y,z]` 顶点，相邻点不得重复。每个顶点都要位于某个房间内或边界上，至少一个在所属房间。检查顶点不代表两点间一定连通。
- `texture` 和 `drawing` 只写 `assets` 内的单个文件名。主文件名用 1 至 96 个英数字、短横线或下划线，以英数字开头，避开系统保留名。支持 PNG、JPG、JPEG、WebP，图纸也支持 PDF。不使用远程 URL、子目录或符号链接。单个素材最大 32 MiB，项目 JSON 最大 4 MiB。

## 从图纸开始

先确定一个已知长度和坐标基准。将毫米尺寸除以 1000 转为米；若原图纵轴向上，转换时反转纵向坐标。选择一个房间，先用 `empty` 核对尺寸。材料与线路应来自当前项目的记录。未知线路保持空数组。需要查看某个房间的原图时，在房间对象中加入 `"drawing": "section.pdf"`。若需要表面纹理，在对应材质里加入 `"texture": "grain.jpg"`。两份文件都须实际存在。

启动前执行 `npm run check`。如果本地项目格式有误，服务会停止并提示检查字段。修复后重新启动。导出的方案是一个完整的项目 JSON，可在备份后替换原来的个人版本。
