# 模型查看器（手机版）

在 Android 手机上查看 3D 模型：出差没带电脑时，也能打开 STEP 等文件，看装配结构、隐藏零件、看尺寸。模型由 OpenCascade（WebAssembly）在手机上解析，**文件不会上传到任何地方**。

目前支持 **STEP / IGES / BREP**。FBX、STL / OBJ / PLY / DAE / glTF 和 URDF（机器人）会在后续版本加入；测量、剖切、截图分享也在计划中。

> 电脑上请继续用 [STEP 查看器](https://tony1213.github.io/step-viewer/)、[FBX 查看器](https://tony1213.github.io/fbx-viewer/) 和 [URDF 查看器](https://tony1213.github.io/urdf-viewer/)，功能更全。

## 在手机上使用

**在线使用：<https://tony1213.github.io/cad-viewer/>**

- **网页版**：用手机 Chrome 打开上面的网址，点「打开文件」选模型。访问过一次后，没有网络也能打开；在 Chrome 菜单里选「添加到主屏幕」，就像 App 一样使用。
- **安卓 App**：安装后，在微信、QQ 或文件管理器里点模型文件，选「用其他应用打开」→「模型查看器」即可；也可以用「分享」发给它。文件先复制到 App 自己的缓存里再解析，同样不会上传。
  - 安装包在 [Releases](https://github.com/tony1213/cad-viewer/releases) 页面下载（.apk 文件），由 GitHub Actions 构建。第一次安装时，手机会提示「允许安装未知应用」。
  - 按返回键依次关闭对话框、面板、选择；最后一下返回桌面，模型仍保留在 App 里，回来时不用重新加载。
  - 打开大文件时屏幕保持常亮。系统浏览器组件（Android System WebView）太旧时，App 会提示先更新它。

操作方式：

| 手势 | 作用 |
|---|---|
| 单指拖动 | 绕手指按下的位置旋转 |
| 双指 | 捏合缩放，同时拖动平移 |
| 双击 | 把点到的位置移到屏幕中央 |
| 点一下零件 | 选中；顶部出现「缩放至、隐藏、仅显示、透明、详细信息」 |
| 长按零件 | 选中并打开它的详细信息（尺寸、三角面数、所在位置） |
| 返回手势 | 依次关闭对话框、面板、选择 |

底部标签：

- **零件**：装配树，可搜索、显示 / 隐藏、全部显示。
- **视图**：前后左右上下、等轴测；着色 / 边线；朝上的轴（±X/±Y/±Z）；正交投影、X 光、按零件着色。
- **信息**：选中零件和整个模型的尺寸、零件数、三角面数、加载耗时。
- **更多**：打开文件、打开网络链接、使用说明。

**打开网络链接**：可以粘贴模型文件的直链（https://…）。网盘、飞书的分享页不是文件本身，打不开，请先下载到手机。打开后地址栏里的 `?model=` 网址可以发给别人。

## 大文件

手机内存比电脑少得多，所以在手机上大文件会自动调整读法（电脑上与 STEP 查看器相同）：

- 超过 10 MB 的 STEP 按零件拆开逐个解析，重复使用的零件只解析一次。
- 超过 60 MB 时网格精度放宽 2 倍，超过 200 MB 时放宽 3 倍，以节省内存。只放宽弦高，圆和孔的识别不受影响。
- 预计内存不够时，打开前会先提示。打开大文件前请关掉其他应用；加载期间屏幕保持常亮。

这些阈值是初始值，会根据真机实测调整：

| 手机 | 内存 | 文件 | 大小 | 用时 | 结果 |
|---|---|---|---|---|---|
| （待测） | | | | | |

## 开发

```bash
cd ~/work/cad_viewer
npm install        # 只需第一次
npm run dev        # 开发服务器 http://127.0.0.1:5300
npm test           # 单元测试
STEP_SAMPLE=/path/to/model.STEP npm test   # 额外用真实文件做验收
npm run build      # 类型检查 + 构建到 dist/
```

在真机上调试：USB 连接手机后运行 `adb reverse tcp:5300 tcp:5300`，手机 Chrome 打开 `http://localhost:5300/`。在电脑上模拟手机的内存预算：地址加 `?mobile=1&mem=4`。

安卓 App：`npm run build && npx cap sync android` 把网页复制进 `android/`；安装包在 GitHub Actions 里构建（`.github/workflows/android.yml`，本机不需要装 JDK 和 Android SDK）。App 里的网页可以在电脑 Chrome 的 `chrome://inspect` 里调试。

主要目录：
- `src/core`：纯逻辑，可在 Node 中测试：内存预算（`budget.ts`）、统一的场景格式（`scene.ts`）、STEP 解析（`step/`，来自 STEP 查看器）。
- `src/worker`：在 Web Worker 中运行 OpenCascade。
- `src/viewer`：three.js 场景、触控旋转、拾取。
- `src/ui`：底部面板、零件树、信息面板、对话框。
- `src/formats.ts`：按扩展名和文件头识别格式。
- `src/platform`：设备信息；`native.ts` 是安卓 App 里接收文件、返回键等功能（原生部分在 `android/app/src/main/java/…/IncomingFilePlugin.java`）。

依赖的开源库：
- [occt-import-js](https://github.com/kovacsv/occt-import-js)（LGPL-2.1，OpenCascade）
- [three.js](https://threejs.org)
- [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)
- [vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa)
- [Capacitor](https://capacitorjs.com)（安卓 App 外壳）
