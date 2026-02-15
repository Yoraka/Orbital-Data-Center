# Orbital Data Center (ODC)

[English](README.md)

ODC 是一个基于 `Three.js` 的轻量单页可视化项目，用于展示大规模卫星轨道点在地球周围的实时渲染，并支持动态 LOD 与地球大气视觉效果。

## 功能

- GPU 驱动的大规模轨道点渲染
- 动态 LOD（`FULL` / `COARSE`），支持 `Force Full` 强制全量
- 地球昼夜贴图、云层、雾层与大气效果
- 轨道视角与地面视角切换
- 晨昏面对齐视角
- 内置性能面板（FPS、帧耗时、活动点数）
- HUD 中英文切换
- 内置 Lo-fi 音乐服务（Web Audio 实时合成，无需后端）

## 项目结构

```text
.
|- index.html
|- README.md
|- README.zh-CN.md
`- assets/
   `- js/
      `- lofi-music-service.js
   `- textures/earth/
      |- sss_earth_day_8k.jpg
      |- sss_earth_night_8k.jpg
      |- sss_earth_clouds_8k.jpg
      |- sss_earth_spec_8k.png
      `- sss_earth_normal_8k.png
```

## 快速开始

建议使用本地 HTTP 服务运行（不要直接用 `file://` 打开）。

```powershell
python -m http.server 8080
```

然后访问 `http://localhost:8080`。

可选方式：

```powershell
npx serve .
```

## 操作

- 轨道视角：
  - 鼠标拖拽旋转
  - 滚轮缩放
- `Earth View`：返回轨道视角
- `Ground View`：先点击地球选点，再拖拽环顾
- `Dawn-Dusk View`：切到晨昏面对齐视角
- `Pause/Play`：暂停或继续仿真时间

## HUD 参数

- `Speed`：仿真速度（`1x` 到 `5000x`）
- `FOV`：视场角（`20` 到 `95`）
- `Sat Glow`：卫星发光强度
- `Music`：切换 Lo-fi 播放与调整音量
- `Force Full`：任意高度强制 `FULL` LOD
- `Clouds` / `Haze` / `Night Map`：地球效果开关
- `Performance`：显示或隐藏性能信息

## 性能建议

- 保持动态 LOD，可获得更稳定帧率。
- 卡顿时优先关闭 `Force Full`。
- 低性能设备可关闭 `Clouds`、`Haze`、`Night Map`。
- 确保浏览器启用硬件加速和 WebGL。

## 说明

- 项目是纯静态前端页面（无构建流程、无后端）。
- 主要实现位于 `index.html`。

## Lo-fi 音乐服务

- 音乐服务实现位于 `assets/js/lofi-music-service.js`。
- 使用浏览器 `Web Audio API` 实时合成 Lo-fi 音色，不依赖外部流媒体服务。
- 音量和“是否播放”偏好保存在 `localStorage`，刷新后会保留设置。
- 受浏览器自动播放策略影响，首次需要用户交互（点击页面或按钮）后才能出声。
