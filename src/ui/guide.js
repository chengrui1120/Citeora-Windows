import {esc, icon, modal} from './common.js'

export const repositoryLink = `<a class="repositoryLink" href="https://github.com/chengrui1120/Citeora-Windows" title="在系统浏览器中打开">GitHub 仓库${icon('external-link')}</a>`

// The in-app guide describes actions available in the desktop UI. Project
// setup, implementation notes and test reports belong in the source tree.
const topics = [
  ['library', [
    '导入和整理文献',
    '将 PDF 拖进文库，或按 Ctrl+O 选择文件。只有 DOI、标题或网址时，点击“添加文献”，查找并核对文献信息。',
    '如果只导入了 PDF，选中文献后点击右侧的“补全信息”。把文献拖到左侧分类中，按住 Ctrl 或 Shift 可多选。',
    '按 Ctrl+K 搜索文献。选中一篇或多篇文献后按 Ctrl+E，选择引用格式，再复制或保存。',
    '在“设置 → 外观与显示”中勾选要显示的侧栏分组，拖动或用箭头调整顺序。',
    '在“设置 → 外观与显示 → 启动与后台运行”开启开机自动启动。关闭窗口后默认继续刷新订阅。单击托盘图标恢复窗口，右键单击可退出 Citeora。',
    '在“设置 → 文献与存储”添加 RSS 或 Atom 订阅，统一设置刷新间隔和更新提醒。默认在启动时刷新，随后每小时检查一次。选择“仅手动刷新”可关闭自动刷新。',
    '在“设置 → 帮助与关于”检查软件更新。下载后，保存工作并确认退出，再跟随安装向导完成更新。',
    '每个订阅源保留最近 500 篇文章，优先缓存新文章的摘要。过长的内容可能会截短，点击“阅读原文”可访问原网站。',
    '网页默认用 WebView2 在应用内打开。如果网站限制访问（418），可查看网站提示或切换内置浏览器。要记住选择，请在“设置 → 文献与存储 → 链接打开方式”中设置。两种内置浏览器的登录状态相互独立。'
  ], [
    'Add and organize papers',
    'Drop a PDF into your library or press Ctrl+O to choose files. To look up a DOI, title or URL, click Add item and review the results.',
    'For a PDF without citation details, select the item and click Look up. Drag items into a collection. Hold Ctrl or Shift to select several items.',
    'Press Ctrl+K to search. To export citations, select items, press Ctrl+E, choose a style and copy or save the result.',
    'Under Settings → Appearance, choose which sidebar groups to show. Drag the handles or use the arrows to rearrange them.',
    'Under Settings → Appearance → Startup & background, choose whether to start at sign-in. By default, feeds keep refreshing after you close the window. Click the tray icon to reopen Citeora or right-click it to quit.',
    'Under Settings → Library & storage, add RSS or Atom feeds and set a refresh interval and alerts for all feeds. By default, feeds refresh at startup and every hour. Choose Manual only to turn off automatic refresh.',
    'Check for software updates under Settings → Help & about. After downloading an update, save your work and confirm that you want to exit, then follow the installer.',
    'Each feed keeps the latest 500 articles, giving newer summaries priority. Long summaries may be shortened. Open the original article to read the full text.',
    'Web links open in WebView2 by default. If a site restricts access (418), view its message or try the other built-in browser. Choose your preferred browser in Settings → Library & storage → Open links in. The two built-in browsers have separate sign-in sessions.'
  ]],
  ['book-open', [
    '阅读 PDF 和添加批注',
    '选中文献，点击“阅读 PDF”。选中文字可高亮、加下划线或删除线。按 Ctrl+F 查找文字，按 Ctrl+Z 撤销批注。',
    '阅读双栏论文时，在同一栏内拖动选择多行文字。批注、复制和翻译使用同一选区。遇到跨栏图表或文字错位，请先核对选区，必要时分段选择。',
    '阅读进度和批注自动保存在文库中。“另存 PDF”只复制原始文件。要保留批注和进度，请导出文库备份。'
  ], [
    'Read and annotate PDFs',
    'Select an item and click Read PDF. Select text to highlight, underline or strike it out. Press Ctrl+F to find text or Ctrl+Z to undo an annotation.',
    'In a two-column paper, drag within a column to select several lines. Annotations, copying and translation use the same selection. Around wide figures or misaligned text, check the selection and work in shorter sections if needed.',
    'Your library saves your place and annotations automatically. Save PDF as copies only the original file. Export a library backup to keep your annotations and reading positions.'
  ]],
  ['languages', [
    '翻译和使用 AI 助手',
    '在“设置 → 翻译服务 → 翻译设置”选择默认服务和语言。密钥按服务分别加密保存在本机。“测试翻译”只发送示例文字。',
    '可在文献详情中翻译标题或摘要，也可以在 PDF 中选中文字再点“翻译”。最多可设置两个备选服务，使用时在翻译窗口手动切换。',
    '“自动翻译 PDF 选中文字”默认关闭。开启后，符合条件的选中文字会在等待时间结束后自动发给默认服务。阅读不宜外传的材料前，请先关闭此项。',
    '在“设置 → AI 助手”填写服务信息。选中文献后打开 AI 助手，选择要提供的材料，核对预览后再发送。',
    '翻译或提问会把所选内容发给相应的服务商，可能产生费用。请先确认可以分享这些内容。'
  ], [
    'Translate text and use the AI assistant',
    'In Settings → Translation service → Translation settings, choose the default service and languages. Keys are encrypted separately for each service on this computer. Test translation sends only sample text.',
    'Translate a title or abstract in item details, or select text in a PDF and click Translate. You can set up to two alternatives and switch to them manually in the translation window.',
    '“Automatically translate selected PDF text” is off by default. When enabled, Citeora sends matching selections to the default service after the delay. Turn it off before reading sensitive material.',
    'Set up a provider in Settings → AI assistant. Open the assistant for your selected items, choose the source material and review it before sending.',
    'Translating or asking a question sends the chosen content to your provider. Check that you can share it and review any fees first.'
  ]],
  ['archive', [
    '备份、恢复和保存副本',
    '在“设置 → 导入与导出”点击“导出文库备份”，将 .citeora 文件保存在安全的位置。备份文件须小于 4 GiB，包含文献、主 PDF、其他 PDF、笔记、批注和阅读进度。',
    '导入后，在文献详情的“其他 PDF”下点击文件名即可阅读，也可另存原始文件。WebDAV 只同步每篇文献的主 PDF。',
    '换电脑后，在同一页点击“导入文库备份”。如果新电脑已有文献，导入时会合并重复记录，优先保留本机已有的信息和附件。',
    '想在文件夹中按分类查看 PDF，可用“设置 → 文献与存储 → 保存文库副本”。修改副本不会改变文库。'
  ], [
    'Back up, restore and save copies',
    'Under Settings → Import & export, choose Export library backup. Save the .citeora file somewhere safe. The backup must be under 4 GiB and includes items, primary and additional PDFs, notes, annotations and reading positions.',
    'After import, choose a filename under Additional PDFs in item details to open it, or save a copy of the original file. WebDAV syncs only the primary PDF for each item.',
    'On a new computer choose Import library backup on the same page. Duplicate items are merged, giving priority to existing details and attachments.',
    'To browse PDFs by collection outside Citeora, use Settings → Library & storage → Save a library copy. Editing a copy leaves the original library unchanged.'
  ]],
  ['cloud', [
    '在 Windows 电脑之间同步',
    '打开“设置 → 云同步 → 云同步设置”。在两台电脑上选择 WebDAV 和“仅 Windows 设备”，填写相同的地址和文件夹。也可选择同一个已同步到本机的云盘文件夹。',
    '先备份两台电脑的文库。保存设置，在第一台电脑点击“同步 Windows 文库”。等云盘完成上传后，再在另一台电脑同步。',
    '自动同步仅在 Citeora 运行时每 10 分钟执行一次。Citeora 不会加密上传的资料，请使用私人文件夹。'
  ], [
    'Sync between Windows computers',
    'Open Settings → Cloud sync → Cloud sync settings. Choose WebDAV and Windows devices only on both computers. Use the same server and folder. You can also choose the same synced cloud drive folder.',
    'Back up both libraries. Save your settings and click Sync Windows library on the first computer. Wait for uploads to finish before syncing the other computer.',
    'Automatic sync runs every 10 minutes while Citeora is open. Use a private folder. Citeora does not encrypt uploaded material.'
  ]],
  ['refresh-cw', [
    '通过 WebDAV 与鸿蒙版双向同步',
    '先分别导出两端文库备份。选择支持条件写入的 WebDAV 服务，使用私人文件夹。在鸿蒙版开启 WebDAV 自动同步，等文库和 PDF 上传完成。',
    '在 Windows 打开“设置 → 云同步 → 云同步设置”，选择 WebDAV 和“与鸿蒙版双向同步”，填写与鸿蒙版相同的服务器、账号和云端文件夹。',
    '勾选“自动同步鸿蒙文库”，点“保存设置”，核对位置后选择“保存并立即同步”。应用运行时每 3 分钟及本机修改后同步。若未开启自动同步，保存后可点“同步鸿蒙文库”。',
    '两端共享文献、主 PDF、分类、标签、笔记、批注和阅读进度。换设备前先关闭 PDF，等待同步完成。有冲突的内容会保留。永久删除不会同步到另一端。',
    '若只想下载，保持自动同步关闭，点击“导入鸿蒙文库”。两端都有同一份 PDF 后，还可点“预览批注和进度”，核对更改，再点“确认同步阅读记录”。'
  ], [
    'Two-way sync with HarmonyOS over WebDAV',
    'Export a backup on both devices first. Choose a private WebDAV folder on a service that supports conditional writes. Turn on WebDAV auto-sync in HarmonyOS and wait for your library and PDFs to finish uploading.',
    'On Windows open Settings → Cloud sync → Cloud sync settings. Choose WebDAV and Two-way sync with HarmonyOS. Enter the same server, account and folder used on HarmonyOS.',
    'Check Auto-sync HarmonyOS library, click Save settings, review the location and choose Save and sync now. Sync runs every 3 minutes while Citeora is open and after local edits. For manual sync, save with auto-sync off and click Sync HarmonyOS library.',
    'Both devices share items, primary PDFs, collections, tags, notes, annotations and reading positions. Close the PDF and wait for sync to finish before switching devices. Conflicting changes are kept. Permanent deletions stay on one device.',
    'For a one-time download, leave auto-sync off and click Import library. For identical PDFs on both devices, choose Preview reading changes, review the changes and click Sync reading records.'
  ]],
  ['folder-down', [
    '从华为云盘或鸿蒙文库文件夹导入',
    '如果华为云盘中存放的是 .citeora 备份，先将文件下载到本机，再打开“设置 → 导入与导出 → 导入文库备份”，直接选择该文件。',
    '先把鸿蒙文库完整下载到电脑，在“设置 → 云同步”选择“从鸿蒙文库文件夹导入”。选择包含所有分类的文件夹，核对扫描结果后再导入。',
    '文件夹可导入文献、笔记和主 PDF，不含 PDF 批注和阅读进度。在 Windows 上的修改不会传回原文件夹。',
    '如果应用提供方已提供华为连接信息，也可选“从华为云空间导入”。授权后只能查找和导入当前账号允许访问的文库，可能找不到鸿蒙版单独保存的数据。'
  ], [
    'Import from HUAWEI Drive or a HarmonyOS folder',
    'For a .citeora backup in HUAWEI Drive, download it to this computer first. Go to Settings → Import & export → Import library backup and select the file.',
    'Download the entire HarmonyOS library to this computer. In Settings → Cloud sync, choose Import a HarmonyOS library folder, select the folder containing all collections and review the scan before importing.',
    'Folder import includes items, notes and primary PDFs. It omits PDF annotations and reading positions. Windows edits stay out of the original folder.',
    'If your app provider has supplied connection details, you can also choose Import from HUAWEI Cloud. Authorization allows import only from accessible libraries. Private HarmonyOS data may be unavailable.'
  ]]
]

export function openGuide() {
  const language = document.documentElement.lang === 'en' ? 2 : 1
  const content = topics.map((topic,i)=>{
    const [title,...steps] = topic[language]
    return `<details ${i===0?'open':''}>
      <summary>${icon(topic[0])}<span class="grow">${esc(title)}</span>${icon('chevron-down')}</summary>
      <div>${steps.map(step=>`<p>${esc(step)}</p>`).join('')}</div>
    </details>`
  }).join('')
  modal('使用说明',`<section class="userGuide" translate="no">${content}</section>`,null,null,{wide:true,cancel:'关闭',extra:repositoryLink})
}
