# Citeora for Windows

**2.5.6 · Windows x64**

Citeora 是一款以本地文库为中心的学术文献管理器。你可以把 PDF 和书目文件拖入文库，按分类和标签整理，在阅读时做批注、记笔记，再按需要导出引用或备份整库。文献、附件和阅读记录保存在本机，跨设备同步可按需开启。

[使用指南](docs/使用指南.md) · [工程说明](docs/工程说明.md) · [开发环境](#开发环境) · [构建安装包](#构建安装包) · [测试与验收](#测试与验收) · [Citeora 项目](https://github.com/chengrui1120/Citeora)

![Citeora 的三栏文库界面，左侧管理分类和订阅，中间添加文献，右侧提供快捷操作](docs/screenshots/home.png)

## 主要功能

| 场景 | 支持的操作 |
| --- | --- |
| 建立文库 | 导入 PDF、BibTeX、RIS、CSL JSON、EndNote XML 和 Zotero RDF。按 DOI、arXiv 编号或标题补全文献信息 |
| 阅读与写作 | 多标签阅读、文本检索、高亮、手写批注、笔记和阅读进度。支持在双栏 PDF 中按栏选取文字。导出 GB/T 7714、APA、BibTeX 等格式的引用 |
| 跟踪新文章 | 添加 RSS 或 Atom 订阅。默认启动时刷新，之后每 60 分钟刷新一次。可自定义间隔或仅手动刷新，支持 Windows 通知和应用内提醒 |
| 后台运行 | 默认关闭窗口后继续按设置刷新订阅。可选择登录 Windows 时自动启动，并只显示托盘图标 |
| 调整侧栏 | 拖动或上下移动文库、分类、标签、订阅和网站五个分组，勾选要显示的分组，也可恢复默认布局 |
| 翻译与 AI | 提供 22 个翻译选项、33 种语言及地区变体。可翻译标题、摘要和 PDF 选区，使用 AI 提问、总结或比较多篇文献 |
| 备份与同步 | 导入和导出 `.citeora` 备份。Windows 设备间支持 WebDAV 和本机同步文件夹，与鸿蒙版双向同步使用 WebDAV |

**2.5.6 改进了原文阅读。** 订阅原文、文献链接和常用网站默认通过 WebView2 在 Citeora 内打开。IEEE Xplore 的旧版 HTTP 文献链接会自动使用 HTTPS。可在「设置 → 文献与存储 → 链接打开方式」中切换浏览器。如果网站仍提示访问受限（418），请查看网站提示或稍后再试。

**翻译含公式的段落**　选中 PDF 正文后点击「翻译」，原文和译文都会显示排版后的公式。自动翻译浮层也会显示公式。点击「复制译文」可以得到带 LaTeX 的纯文本。

**PDF 选区和复制**　 双栏拖选经过空白和公式时，选区会跟随鼠标所在的栏。从行首左侧空白上下拖动可按整行选择。高亮会尽量覆盖行内和段间公式，工具栏会避开选区。已有批注保持原样。

**复制含公式的正文**　选中公式前后的文字，点击选区工具栏的「复制」或按 Ctrl+C。阅读器会合并排版换行，把识别出的公式以 LaTeX 形式插入复制的正文，如 `$f_{s}=\frac{1}{T_{s}}$`。公式识别只在本机进行。扫描件和复杂公式可能有遗漏或误识别，请核对原文。

**PDF 选区自动翻译默认关闭。** 在本机开启后，符合条件的选中文字会自动发送给默认服务。密钥按服务分别加密保存在本机，备选服务需手动切换。详见[翻译设置](docs/使用指南.md#翻译设置)。

跨平台 WebDAV 可同步文献、主 PDF、分类、标签、笔记、批注和阅读进度。附加 PDF 请用整库备份迁移。华为云空间入口用于导入，不能保证能读取鸿蒙应用的专用云目录。首次双向同步前请分别备份两端文库，详见[同步方式与限制](docs/使用指南.md#选择导入或同步方式)。

## 安装与卸载

从 [GitHub Releases](https://github.com/chengrui1120/Citeora-Windows/releases/latest) 下载 Windows x64 安装包。安装 2.5.6 时，双击 `Citeora-Setup-2.5.6-x64.exe`，按向导选择目录。日常使用无需安装 Node.js。默认内置浏览器使用 Microsoft Edge WebView2 运行时。如电脑未安装该运行时，可以切换到 Citeora 自带的浏览器。未签名的安装包可能显示“未知发布者”。

已安装 2.5.5 的用户可在「设置 → 帮助与关于」中直接检查并下载 2.5.6。

**从 2.5.1 升级需要手动安装一次。** 从 2.5.2 起，安装版默认在启动时及运行期间每 6 小时检查 GitHub 最新正式版。可在「设置 → 帮助与关于」关闭自动检查，或点击「检查更新」。发现新版后，点击「下载更新」，待校验通过再确认退出，按安装向导完成升级。应用不会静默安装。

在「设置 → 帮助与关于」还可查看版本、打开使用说明或访问 GitHub 仓库。[查看帮助页截图](docs/screenshots/about.png)

**打开窗口与退出**　单击 Windows 通知区域的 Citeora 图标可显示窗口。要完全退出，请右键单击图标并选择「退出」。在「设置 → 外观与显示 → 启动与后台运行」可关闭后台运行，改为点击 × 直接退出。开机自动启动默认关闭。[了解启动与托盘设置](docs/使用指南.md#启动与后台运行)

默认文库位于 `%APPDATA%\Citeora\Library`。从 Windows「设置 → 应用 → 已安装的应用」卸载会保留文库。换电脑前，建议在「设置 → 导入与导出」导出完整备份。

## 工程结构

这是独立的 Windows 桌面工程。应用使用 Electron，主进程以 CommonJS 编写，界面使用原生 JavaScript 模块、HTML 和 CSS。SQLite 通过 `node:sqlite` 访问，PDF.js 资源随应用一起打包。常规开发和构建不依赖鸿蒙工程。

| 路径 | 职责 |
| --- | --- |
| [src/main.cjs](src/main.cjs) | 启动桌面窗口，管理文库、文件选择、网页视图和进程间调用 |
| [src/preload.cjs](src/preload.cjs) | 向本地界面提供调用入口以及导入进度、订阅和同步事件 |
| [src/core/](src/core/) | SQLite 文库、元数据、引用格式、备份、翻译、订阅、阅读记录与云同步 |
| [src/ui/](src/ui/) | 三栏文库、PDF 阅读器、标签页、设置、中英文界面与使用说明 |
| [build/](build/) | 应用图标、安装提示和生成第三方声明的脚本 |
| [test/](test/) | 单元测试、桌面测试、模拟服务、兼容性样例和安装包校验脚本 |
| [package.json](package.json) | 程序入口、版本、npm 命令、electron-builder 与 NSIS 配置 |
| [docs/](docs/) | 使用指南、工程说明与界面截图 |

参阅[工程说明](docs/工程说明.md)了解文库读写、备份任务、云同步和阅读记录的实现，以及各模块对应的测试。

## 开发环境

推荐在 Windows x64 上使用 Node.js 24 或 26、npm 和 PowerShell 7。本版使用 Windows 11 x64、Node.js 26.13.1、npm 11.20.0 验证。依赖版本由 [package-lock.json](package-lock.json) 固定。首次安装及打包需要下载 npm 依赖、Electron 运行文件和 NSIS 工具。

下载或解压 Windows 源码，在包含 `package.json` 的目录打开 PowerShell，检查环境并安装依赖。

```powershell
node --version
npm --version
npm ci
npm run build:webview
```

### 启动开发版

建议开发时使用独立文库。以下命令将数据放在工程的 `.scratch/dev` 下，方便与日常文库分开。

```powershell
npm start -- --user-data-dir=.scratch/dev
```

直接运行 `npm start` 会使用默认文库。结束调试时请从托盘菜单退出 Citeora，等待进程结束后再继续构建。若只想生成安装包，可以跳过启动步骤。

## 构建安装包

内置 WebView2 需要 Windows 的 Microsoft Edge WebView2 Runtime。首次执行 `npm run build:webview` 会从 NuGet 下载并校验固定版本的 Microsoft.Web.WebView2 SDK，通过 .NET Framework 4.x 自带的 x64 C# 编译器编译 `build/WebViewHost.cs`。打包命令自动执行该步骤。程序只随包提供宿主、SDK 加载库和许可文件，浏览器运行时由 Windows 维护。

依赖安装完成后，在工程根目录执行以下命令。它会生成 Windows x64 安装包和解包版，并关闭自动发布。

```powershell
npm run dist -- --publish never
```

| 输出 | 用法 |
| --- | --- |
| `release/Citeora-Setup-2.5.6-x64.exe` | 可分发的 NSIS 安装程序，文件名随版本号变化 |
| `release/win-unpacked/Citeora.exe` | 直接启动解包版，运行时须保留整个 `win-unpacked` 目录 |
| `release/*.exe.blockmap` | 构建工具生成的分块信息，手动安装时只需 EXE |

如果只想检查解包版，可以单独执行 `npm run pack`。两种构建方式都会检查 Electron 运行文件，并运行 [build/notices.cjs](build/notices.cjs) 更新第三方许可声明。

## 测试与验收

```powershell
npm test
npm run smoke
```

`npm test` 运行 Node.js 测试。桌面测试通过 Playwright 启动 Electron，使用临时文库、合成样例和本机服务。运行时会打开测试窗口，请保持 Windows 桌面会话可用。

| 命令 | 验证范围 |
| --- | --- |
| `npm run smoke` | 文献、PDF、引用、导入导出和重启恢复 |
| `npm run test:copy` | 中英文界面、使用说明和 GitHub 仓库链接 |
| `npm run test:alerts` | 订阅启动刷新、定时与手动刷新、提醒去重和点击定位，系统通知使用模拟对象 |
| `npm run test:web` | 网页受限提示、链接打开方式、内置导航和原始地址 |
| `npm run test:webview2` | 内置 WebView2 嵌入和缩放、正文选区、导航及内核切换，需要先编译宿主 |
| `npm run test:layout` | 侧栏分组顺序、显示与隐藏、恢复默认和订阅刷新设置 |
| `npm run test:tray` | 系统托盘、窗口隐藏和恢复、模拟登录启动及完全退出，不修改系统启动项 |
| `npm run test:updates` | 检查新版、下载更新和安装确认流程 |
| `npm run test:services` | 翻译、AI、本地副本及 Windows 文库同步 |
| `npm run test:translation` | 翻译选项、分服务保存密钥、本机模拟翻译、手动切换备选和 PDF 自动翻译设置 |
| `npm run test:selection` | 双栏 PDF 正反向拖选、页边距、连续复制、跨栏、行内和段间公式的标注、LaTeX 复制与译文显示、工具栏位置、缩放、批注保存与重新打开 |
| `npm run test:reader-sync` | 阅读进度和批注合并 |
| `npm run test:dav` | 本机 WebDAV 服务上的跨平台自动同步和冲突处理 |
| `npm run test:huawei` | 模拟华为授权、云端文件预览和只读导入 |
| `npm run test:stability`、`npm run test:pdf-load` | 文库导入、导出、订阅读取和多标签 PDF 的资源占用 |

完成 `npm run dist` 后，可在 PowerShell 7 中验证安装包。脚本提取安装内容，对比程序、源码、资源与版本号，运行桌面测试，并在 EXE 旁生成 `.sha256` 文件。它不会执行安装向导。

```powershell
./test/verify-payload.ps1
```

测试覆盖范围、可选鸿蒙兼容性检查及常见构建问题见[工程说明](docs/工程说明.md#构建排查)。

## 许可证

Windows 版沿用 Citeora 项目的 **GNU Affero General Public License v3.0 only**（`AGPL-3.0-only`）。详见 [LICENSE](LICENSE)。第三方组件保留各自的许可条款，参见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。
